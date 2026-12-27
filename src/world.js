import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  HALF_WIDTH, BARRIER_VISUAL, TERRAIN, baseMountainHeight, terrainHeightFor, fbm,
} from './track.js';
import {
  makeSkyTexture, makeDetailTexture, makeGravelTexture, makeBalloonTexture, rng,
  makePitSignTexture, makeRibbonBoardTexture, makeSoftShadowTexture,
} from './textures.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();

// ---------------------------------------------------------------------------
// Water
// ---------------------------------------------------------------------------
function createWater(renderer) {
  const geo = new THREE.PlaneGeometry(9000, 9000, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-0.62, 0.19, 0.76).normalize() },
      uDeep: { value: new THREE.Color('#0d2d3c') },
      uShallow: { value: new THREE.Color('#1d5360') },
      uHorizon: { value: new THREE.Color('#f2a06f') },
      uZenith: { value: new THREE.Color('#33416f') },
      uSunColor: { value: new THREE.Color('#ffb066') },
    },
    vertexShader: /* glsl */`
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      precision highp float;
      uniform float uTime;
      uniform vec3 uSunDir, uDeep, uShallow, uHorizon, uZenith, uSunColor;
      varying vec3 vWorld;

      void main() {
        vec3 toCam = cameraPosition - vWorld;
        float dist = length(toCam);
        vec3 V = toCam / dist;
        vec2 p = vWorld.xz;
        float t = uTime;
        // Layered directional swell + fine ripples
        float w1 = sin(p.x * 0.071 + p.y * 0.033 + t * 0.62);
        float w2 = sin(p.x * -0.043 + p.y * 0.056 + t * 0.47);
        float w3 = sin(p.x * 0.21 + p.y * 0.16 + t * 1.35);
        float w4 = sin(p.x * -0.31 + p.y * 0.075 + t * 1.02);
        float w5 = sin(p.x * 0.55 - p.y * 0.37 + t * 1.9);
        vec3 n = vec3(
          w1 * 0.060 + w3 * 0.030 + w4 * 0.038 + w5 * 0.016,
          1.0,
          w2 * 0.070 + w3 * 0.026 - w4 * 0.028 - w5 * 0.014
        );
        float fade = 1.0 - smoothstep(120.0, 1100.0, dist);
        vec3 N = normalize(mix(vec3(0.0, 1.0, 0.0), normalize(n), 0.34 + 0.66 * fade));
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fres = 0.035 + 0.965 * pow(1.0 - ndv, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y);
        vec3 sky = mix(uHorizon, uZenith, smoothstep(0.0, 0.55, R.y));
        sky = mix(sky, uSunColor * 1.1, pow(1.0 - smoothstep(0.0, 0.16, R.y), 2.0) * 0.35);

        float sd = max(dot(R, uSunDir), 0.0);
        vec3 spec = uSunColor * (pow(sd, 620.0) * 14.0 + pow(sd, 64.0) * 0.85 + pow(sd, 10.0) * 0.16);
        // glinting path toward the sun
        float glint = pow(sd, 46.0) * pow(max(0.0, sin(p.x * 1.31 + t * 2.1) * sin(p.y * 1.57 - t * 1.7)), 6.0);
        spec += uSunColor * glint * 2.6;

        vec3 body = mix(uShallow, uDeep, smoothstep(0.0, 320.0, dist) * 0.7 + 0.2);
        float bands = 0.5 + 0.5 * sin(p.y * 0.16 + p.x * 0.045 + t * 0.25 + sin(p.x * 0.02 + t * 0.14) * 2.2);
        body += vec3(0.016, 0.045, 0.052) * bands;

        vec3 col = mix(body, sky, clamp(fres, 0.0, 0.94));
        col += spec;

        // warm azimuth wash
        vec3 flatDir = normalize(vec3(-V.x, 0.0001, -V.z));
        vec3 sunFlat = normalize(vec3(uSunDir.x, 0.0, uSunDir.z));
        float az = pow(max(dot(flatDir, sunFlat), 0.0), 5.0);
        col += uSunColor * az * 0.13;

        // atmospheric haze toward horizon
        float hz = 1.0 - exp(-dist * 0.0011);
        vec3 hazeCol = mix(vec3(0.92, 0.56, 0.38), vec3(0.78, 0.47, 0.42), smoothstep(200.0, 1800.0, dist));
        col = mix(col, hazeCol, hz);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = 0;
  mesh.renderOrder = -5;
  mesh.frustumCulled = false;
  mesh.name = 'ocean';
  return { mesh, mat };
}

// ---------------------------------------------------------------------------
// Terrain ribbon + mountain cap
// ---------------------------------------------------------------------------
function createTerrain(track, detailMap) {
  const N = track.N;
  const cols = [
    ...TERRAIN.inner.slice().reverse().map((v) => -v),
    ...TERRAIN.outer,
  ];
  const C = cols.length;
  const positions = new Float32Array(N * C * 3);
  const uvs = new Float32Array(N * C * 2);
  const lats = new Float32Array(N * C);
  const heights = new Float32Array(N * C);
  const indices = [];

  const sampleLat = (s, lat, jitter = 0) => {
    const wx = s.x + s.rx * lat;
    const wz = s.z + s.rz * lat;
    const base = baseMountainHeight(wx, wz);
    const j = jitter || (fbm(wx * 0.043 + 9.3, wz * 0.043 - 3.7, 2) - 0.5) * 2;
    return terrainHeightFor(s.y, base, lat, j * (lat >= 0 ? 0.95 : 0.6));
  };

  for (let i = 0; i < N; i++) {
    const s = track.samples[i];
    for (let j = 0; j < C; j++) {
      const lat = cols[j];
      const v = i * C + j;
      const wx = s.x + s.rx * lat;
      const wz = s.z + s.rz * lat;
      const h = sampleLat(s, lat);
      positions[v * 3] = wx;
      positions[v * 3 + 1] = h;
      positions[v * 3 + 2] = wz;
      uvs[v * 2] = wx / 19;
      uvs[v * 2 + 1] = wz / 19;
      lats[v] = lat;
      heights[v] = h;
    }
  }
  for (let i = 0; i < N; i++) {
    const ni = (i + 1) % N;
    for (let j = 0; j < C - 1; j++) {
      const a = i * C + j, b = a + 1, c = ni * C + j, d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // ---- Height query used by props ------------------------------------------
  const heightAtSample = (sampleIndex, lat) => {
    const s = track.samples[track.wrap(Math.round(sampleIndex))];
    return sampleLat(s, lat);
  };
  const heightAtWorld = (x, z) => {
    const near = track.nearest(x, z, -1);
    const base = baseMountainHeight(x, z);
    const j = (fbm(x * 0.043 + 9.3, z * 0.043 - 3.7, 2) - 0.5) * 2;
    return terrainHeightFor(near.sample.y, base, near.lat, j * (near.lat >= 0 ? 0.95 : 0.6));
  };

  // ---- Colours ---------------------------------------------------------------
  const palette = {
    greenDark: new THREE.Color('#3d4c2b'),
    greenMid: new THREE.Color('#5b6938'),
    dryGrass: new THREE.Color('#8b8050'),
    greenLight: new THREE.Color('#75814a'),
    rock: new THREE.Color('#756a5f'),
    rockLight: new THREE.Color('#9a8875'),
    rockDark: new THREE.Color('#544b45'),
    sand: new THREE.Color('#c6ad84'),
    seaBed: new THREE.Color('#2f3a39'),
  };
  const colors = new Float32Array(N * C * 3);
  const nrm = geo.attributes.normal;
  for (let v = 0; v < N * C; v++) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
    const lat = lats[v];
    const slope = 1 - nrm.getY(v);
    const n1 = fbm(x * 0.017 + 1.7, z * 0.017 - 2.2, 3);
    const fine = fbm(x * 0.085 + 4.1, z * 0.085 - 7.3, 2);
    const c = _c;
    if (lat < 0) {
      const dry = smoothstep(0.42, 0.68, n1);
      c.copy(palette.greenDark).lerp(palette.greenMid, 0.25 + dry * 0.65);
      c.lerp(palette.dryGrass, smoothstep(0.54, 0.82, n1) * 0.62);
      c.lerp(palette.greenLight, fine * 0.28);
      const high = smoothstep(92, 150, y + (n1 - 0.5) * 30);
      c.lerp(palette.rockLight, high * 0.82);
      const steep = smoothstep(0.26, 0.6, slope);
      c.lerp(palette.rock, steep * 0.88);
      if (y > 128) c.lerp(palette.rockLight, smoothstep(128, 172, y) * 0.55);
    } else {
      const base = palette.dryGrass.clone().lerp(palette.greenMid, smoothstep(0.35, 0.7, n1) * 0.55);
      base.lerp(palette.rockLight, smoothstep(0.06, 0.34, slope) * 0.8);
      base.lerp(palette.rockDark, smoothstep(0.32, 0.62, slope) * 0.5 * (0.4 + fine));
      const sandy = (1 - smoothstep(0.45, 3.4, y + (fine - 0.5) * 1.6)) * (1 - smoothstep(0.25, 0.55, slope) * 0.7);
      base.lerp(palette.sand, sandy);
      if (y < -0.25) base.lerp(palette.seaBed, smoothstep(-0.25, -3.4, y));
      c.copy(base);
    }
    const shade = 0.86 + fine * 0.3 + (n1 - 0.5) * 0.16;
    colors[v * 3] = c.r * shade;
    colors[v * 3 + 1] = c.g * shade;
    colors[v * 3 + 2] = c.b * shade;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  // ---- Mountain cap: close the interior of the loop --------------------------
  const capRing = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const v = i * C;
    capRing[i * 3] = positions[v * 3];
    capRing[i * 3 + 1] = positions[v * 3 + 1];
    capRing[i * 3 + 2] = positions[v * 3 + 2];
  }
  const RINGS = 9;
  const capPos = new Float32Array((RINGS + 1) * N * 3);
  const capUv = new Float32Array((RINGS + 1) * N * 2);
  const capCol = new Float32Array((RINGS + 1) * N * 3);
  const capIdx = [];
  const centerY = baseMountainHeight(0, 0);
  for (let r = 0; r <= RINGS; r++) {
    const t = r / RINGS;
    for (let i = 0; i < N; i++) {
      const v = r * N + i;
      let x, y, z;
      if (r === 0) {
        x = 0; z = 0; y = centerY;
      } else {
        x = capRing[i * 3] * t;
        z = capRing[i * 3 + 2] * t;
        y = r === RINGS ? capRing[i * 3 + 1] : baseMountainHeight(x, z);
      }
      capPos[v * 3] = x; capPos[v * 3 + 1] = y; capPos[v * 3 + 2] = z;
      capUv[v * 2] = x / 19; capUv[v * 2 + 1] = z / 19;
    }
  }
  for (let r = 0; r < RINGS; r++) {
    for (let i = 0; i < N; i++) {
      const ni = (i + 1) % N;
      const a = r * N + i, b = r * N + ni, c2 = (r + 1) * N + i, d = (r + 1) * N + ni;
      capIdx.push(a, c2, b, b, c2, d);
    }
  }
  const capGeo = new THREE.BufferGeometry();
  capGeo.setAttribute('position', new THREE.BufferAttribute(capPos, 3));
  capGeo.setAttribute('uv', new THREE.BufferAttribute(capUv, 2));
  capGeo.setIndex(capIdx);
  capGeo.computeVertexNormals();
  const capNrm = capGeo.attributes.normal;
  for (let v = 0; v < (RINGS + 1) * N; v++) {
    const x = capPos[v * 3], y = capPos[v * 3 + 1], z = capPos[v * 3 + 2];
    const slope = 1 - capNrm.getY(v);
    const n1 = fbm(x * 0.017 + 1.7, z * 0.017 - 2.2, 3);
    const fine = fbm(x * 0.085 + 4.1, z * 0.085 - 7.3, 2);
    const c = palette.greenDark.clone().lerp(palette.greenMid, 0.25 + smoothstep(0.4, 0.7, n1) * 0.65);
    c.lerp(palette.rock, smoothstep(0.22, 0.56, slope) * 0.9);
    c.lerp(palette.dryGrass, smoothstep(0.55, 0.82, n1) * 0.42 * (1 - smoothstep(100, 150, y)));
    c.lerp(palette.rockLight, smoothstep(118, 170, y + (n1 - 0.5) * 20) * 0.7);
    const shade = 0.86 + fine * 0.3;
    capCol[v * 3] = c.r * shade; capCol[v * 3 + 1] = c.g * shade; capCol[v * 3 + 2] = c.b * shade;
  }
  capGeo.setAttribute('color', new THREE.BufferAttribute(capCol, 3));

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, map: detailMap, roughness: 0.97, metalness: 0.0, color: new THREE.Color(1.14, 1.14, 1.14),
  });
  const group = new THREE.Group();
  group.name = 'terrain';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  const cap = new THREE.Mesh(capGeo, mat);
  cap.receiveShadow = true;
  group.add(mesh, cap);
  return { group, heightAtSample, heightAtWorld, material: mat };
}

// ---------------------------------------------------------------------------
// Instanced vegetation & rocks
// ---------------------------------------------------------------------------
function colorizeGeometry(geo, hex) {
  const g = geo.clone();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function makePineGeometry() {
  const trunk = colorizeGeometry(new THREE.CylinderGeometry(0.15, 0.27, 2.0, 6).translate(0, 1.0, 0), '#5a4330');
  const c1 = colorizeGeometry(new THREE.ConeGeometry(1.65, 3.0, 7).translate(0, 2.75, 0), '#2a452c');
  const c2 = colorizeGeometry(new THREE.ConeGeometry(1.28, 2.6, 7).translate(0, 4.25, 0), '#32522f');
  const c3 = colorizeGeometry(new THREE.ConeGeometry(0.88, 2.3, 7).translate(0, 5.55, 0), '#3d6136');
  return mergeGeometries([trunk, c1, c2, c3], false);
}
function makeCypressGeometry() {
  const trunk = colorizeGeometry(new THREE.CylinderGeometry(0.12, 0.18, 1.1, 6).translate(0, 0.55, 0), '#4d3a2b');
  const c1 = colorizeGeometry(new THREE.ConeGeometry(0.62, 4.6, 7).translate(0, 2.9, 0), '#243e2c');
  const c2 = colorizeGeometry(new THREE.ConeGeometry(0.46, 3.6, 7).translate(0, 4.4, 0), '#2d4b32');
  return mergeGeometries([trunk, c1, c2], false);
}

function createVegetation(scene, track, terrain, blockers) {
  const rand = rng(98721);
  const group = new THREE.Group();
  group.name = 'vegetation';

  const isBlocked = (x, z, pad = 0) => {
    for (const b of blockers) {
      const dx = x - b.x, dz = z - b.z;
      if (dx * dx + dz * dz < (b.r + pad) * (b.r + pad)) return true;
    }
    return false;
  };
  const startInside = (s, lat) => {
    if (lat > -52) return true;
    return false;
  };
  const nearStart = (i, lat) => {
    const d = Math.min(i, track.N - i);
    return d < 23 && lat > -56;
  };

  const makeInstances = (geo, mat, items, castShadow = false) => {
    if (!items.length) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    const color = new THREE.Color();
    items.forEach((it, idx) => {
      _e.set(it.tiltX || 0, it.rotY || 0, it.tiltZ || 0);
      _q.setFromEuler(_e);
      _v.set(it.x, it.y, it.z);
      _s.set(it.sx, it.sy, it.sz);
      _m.compose(_v, _q, _s);
      mesh.setMatrixAt(idx, _m);
      if (it.tint) { color.setRGB(it.tint[0], it.tint[1], it.tint[2]); mesh.setColorAt(idx, color); }
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    return mesh;
  };

  // ---- Pines on the mountain slopes -----------------------------------------
  const pines = [];
  let guard = 0;
  while (pines.length < 360 && guard++ < 3000) {
    const i = Math.floor(rand() * track.N);
    const lat = -(14.5 + Math.pow(rand(), 1.45) * 112);
    const s = track.samples[i];
    if (nearStart(i, lat)) continue;
    const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
    if (isBlocked(x, z, 5)) continue;
    const y = terrain.heightAtSample(i, lat);
    if (y > 132) continue;
    const scale = 0.75 + rand() * 1.05;
    const warm = 0.84 + rand() * 0.3;
    pines.push({
      x, y: y - 0.25, z, rotY: rand() * Math.PI * 2, sx: scale * (0.9 + rand() * 0.2), sy: scale, sz: scale * (0.9 + rand() * 0.2),
      tint: [warm * (0.94 + rand() * 0.1), warm, warm * 0.92],
    });
  }
  // small clusters at the cliff edge outside
  guard = 0;
  let cliffPines = 0;
  while (cliffPines < 34 && guard++ < 500) {
    const i = Math.floor(rand() * track.N);
    const lat = 12.0 + rand() * 3.2;
    const s = track.samples[i];
    const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
    if (isBlocked(x, z, 6)) continue;
    const y = terrain.heightAtSample(i, lat);
    if (y < 1.2) continue;
    const scale = 0.55 + rand() * 0.55;
    pines.push({ x, y: y - 0.2, z, rotY: rand() * 6.28, sx: scale, sy: scale, sz: scale, tint: [0.95, 0.98, 0.88] });
    cliffPines++;
  }
  const treeMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.92, metalness: 0.0, flatShading: false,
  });
  const pineMesh = makeInstances(makePineGeometry(), treeMat, pines, true);
  if (pineMesh) group.add(pineMesh);

  // ---- Cypress trees near villas and roadsides ------------------------------
  const cypresses = [];
  for (let k = 0; k < 120; k++) {
    const i = Math.floor(rand() * track.N);
    const lat = -(13.2 + rand() * 22);
    if (nearStart(i, lat)) continue;
    const s = track.samples[i];
    const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
    if (isBlocked(x, z, 2)) continue;
    const y = terrain.heightAtSample(i, lat);
    const scale = 0.8 + rand() * 0.7;
    cypresses.push({ x, y: y - 0.15, z, rotY: rand() * 6.28, sx: scale, sy: scale * (0.9 + rand() * 0.35), sz: scale, tint: [0.9 + rand() * 0.15, 0.95 + rand() * 0.08, 0.9] });
  }
  const cypMesh = makeInstances(makeCypressGeometry(), treeMat, cypresses, false);
  if (cypMesh) group.add(cypMesh);

  // ---- Low scrub bushes ------------------------------------------------------
  const bushGeo = colorizeGeometry(new THREE.IcosahedronGeometry(0.72, 1).translate(0, 0.42, 0), '#ffffff');
  bushGeo.scale(1.25, 0.72, 1.25);
  const bushes = [];
  for (let k = 0; k < 340; k++) {
    const i = Math.floor(rand() * track.N);
    const inner = rand() > 0.28;
    const lat = inner ? -(11.0 + rand() * 26) : 10.8 + rand() * 4.2;
    if (nearStart(i, lat) && lat < 0 && lat > -40) continue;
    const s = track.samples[i];
    const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
    if (isBlocked(x, z, 1.5)) continue;
    const y = terrain.heightAtSample(i, lat);
    const sc = 0.5 + rand() * 1.15;
    const g = 0.72 + rand() * 0.42;
    bushes.push({ x, y: y - 0.05, z, rotY: rand() * 6.28, sx: sc, sy: sc * (0.7 + rand() * 0.45), sz: sc, tint: [g * (1 + rand() * 0.25), g, g * 0.62] });
  }
  const bushMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  // Bushes are tinted white -> greens, so we need the mesh's instance colours to do the work
  bushGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bushGeo.attributes.position.count * 3).fill(1), 3));
  const bushMesh = makeInstances(bushGeo, bushMat, bushes, false);
  if (bushMesh) group.add(bushMesh);

  // ---- Rocks on cliffs and scree ---------------------------------------------
  const rockGeo = new THREE.DodecahedronGeometry(1, 0);
  const rockMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, flatShading: true });
  const rocks = [];
  for (let k = 0; k < 150; k++) {
    const i = Math.floor(rand() * track.N);
    const inner = rand() > 0.8;
    const lat = inner ? -(14 + rand() * 70) : 13 + rand() * 52;
    const s = track.samples[i];
    const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
    const y = terrain.heightAtSample(i, lat);
    const sc = 0.45 + rand() * 1.8;
    const g = 0.7 + rand() * 0.38;
    rocks.push({
      x, y: y + sc * 0.18, z, rotY: rand() * 6.28, tiltX: rand() * 0.7, tiltZ: rand() * 0.7,
      sx: sc * (0.8 + rand() * 0.7), sy: sc * (0.55 + rand() * 0.5), sz: sc * (0.8 + rand() * 0.7),
      tint: [g * 1.02, g * 0.95, g * 0.88],
    });
  }
  const rocksMesh = makeInstances(rockGeo, rockMat, rocks, false);
  if (rocksMesh) group.add(rocksMesh);

  scene.add(group);
  return group;
}

// ---------------------------------------------------------------------------
// Pit building, grandstand and villas
// ---------------------------------------------------------------------------
function addBox(parent, w, h, d, mat, x, y, z, { cast = true, receive = true, rx = 0, ry = 0, rz = 0 } = {}) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  return mesh;
}

function createPitBuilding(track) {
  const g = new THREE.Group();
  g.name = 'pit-building';
  const s = track.samples[9];
  const lat = -18.2;
  g.position.set(s.x + s.rx * lat, s.y, s.z + s.rz * lat);
  g.rotation.y = s.heading; // local -Z forward, +X toward the track (right)

  const concrete = new THREE.MeshStandardMaterial({ color: 0x8d8f8f, roughness: 0.88 });
  const stucco = new THREE.MeshStandardMaterial({ color: 0xd7d1c4, roughness: 0.82 });
  const white = new THREE.MeshStandardMaterial({ color: 0xece8de, roughness: 0.6, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x15191f, roughness: 0.4, metalness: 0.35 });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x163343, roughness: 0.08, metalness: 0.85, emissive: 0x2c6a84, emissiveIntensity: 0.45, envMapIntensity: 1.8,
  });
  const trimRed = new THREE.MeshStandardMaterial({ color: 0xe04a22, roughness: 0.5, metalness: 0.2 });
  const warm = new THREE.MeshStandardMaterial({ color: 0xffe2b0, emissive: 0xffbe72, emissiveIntensity: 2.2, roughness: 0.4 });

  addBox(g, 11, 9, 108, concrete, 0, -4.1, 0);
  addBox(g, 8.8, 6.3, 102, stucco, -0.4, 3.55, 0);
  // roof overhang
  addBox(g, 11.2, 0.38, 106, white, 0.4, 6.95, 0);
  addBox(g, 9.4, 0.5, 6, concrete, -2.6, 7.4, 28);
  addBox(g, 7.0, 0.5, 5, concrete, -2.6, 7.4, -24);

  // garage bays along the track-facing facade (+X)
  const bayMats = [dark, new THREE.MeshStandardMaterial({ color: 0x1d2530, roughness: 0.35, metalness: 0.4 })];
  for (let k = 0; k < 11; k++) {
    const z = -46 + k * 9.2;
    addBox(g, 0.25, 3.15, 6.4, bayMats[k % 2], 4.06, 2.35, z, { cast: false });
    // team accent above each garage
    const accentCols = [0xff5a1f, 0x2d8cff, 0xf2c230, 0x47c46a, 0xe8e8e8, 0xb14bd8];
    const accentMat = new THREE.MeshStandardMaterial({ color: accentCols[k % accentCols.length], roughness: 0.45, emissive: accentCols[k % accentCols.length], emissiveIntensity: 0.3 });
    addBox(g, 0.3, 0.16, 6.6, accentMat, 4.1, 4.02, z, { cast: false });
    addBox(g, 0.3, 0.12, 6.6, warm, 4.09, 4.2, z, { cast: false });
    // side pilasters
    addBox(g, 0.34, 6.0, 0.55, white, 4.16, 3.35, z + 4.6, { cast: false });
  }
  // upper hospitality glazing band
  addBox(g, 0.22, 1.35, 96, glass, 4.05, 5.45, -1, { cast: false });
  for (let k = 0; k < 17; k++) {
    addBox(g, 0.28, 1.42, 0.12, white, 4.13, 5.45, -48 + k * 6, { cast: false });
  }
  // balcony rail
  addBox(g, 0.12, 0.1, 98, white, 5.0, 5.86, -1, { cast: false });
  addBox(g, 0.1, 0.9, 98, glass, 5.0, 5.36, -1, { cast: false });
  // rooftop sign
  const signMap = makePitSignTexture();
  const signMat = new THREE.MeshStandardMaterial({
    map: signMap, roughness: 0.45, metalness: 0.1, emissive: 0xffffff, emissiveMap: signMap, emissiveIntensity: 0.55,
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(31, 2.9), signMat);
  sign.rotation.y = Math.PI / 2;
  sign.position.set(4.75, 6.95 + 1.45 + 0.1, -12);
  g.add(sign);
  addBox(g, 0.3, 2.9, 31.4, dark, 4.58, 8.5, -12, { cast: false });
  // roof sign back supports
  for (const z of [-25, -12, 2]) {
    addBox(g, 0.14, 2.6, 0.14, dark, 4.9, 8.0, z, { cast: false });
  }

  // timing tower at the front (south) end
  const towerZ = 43;
  addBox(g, 6.2, 15.4, 7.4, concrete, -0.9, 9.0, towerZ);
  addBox(g, 6.6, 0.45, 7.9, white, -0.9, 16.9, towerZ);
  addBox(g, 0.25, 5.2, 5.8, glass, 2.25, 12.5, towerZ, { cast: false });
  addBox(g, 0.28, 4.4, 5.4, glass, 2.3, 8.3, towerZ, { cast: false });
  for (let r = 0; r < 3; r++) addBox(g, 0.3, 0.14, 6.1, white, 2.34, 10.7 + r * 1.8, towerZ, { cast: false });
  addBox(g, 6.4, 0.55, 7.7, trimRed, -0.9, 17.4, towerZ);
  addBox(g, 0.5, 9, 0.5, dark, 2.0, 22.1, towerZ);
  // roof solar arrays / vents
  for (let k = 0; k < 4; k++) addBox(g, 3.0, 0.22, 5.0, dark, -2.6, 7.35, -36 + k * 13);
  return g;
}

function createGrandstand(track) {
  const g = new THREE.Group();
  g.name = 'grandstand';
  const s = track.samples[15];
  const lat = 21.5;
  g.position.set(s.x + s.rx * lat, s.y, s.z + s.rz * lat);
  g.rotation.y = s.heading; // local -Z forward, +X away from track (outside)

  const concrete = new THREE.MeshStandardMaterial({ color: 0x9a9b9b, roughness: 0.9 });
  const seating = new THREE.MeshStandardMaterial({ color: 0xbfc0be, roughness: 0.85 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x8b949d, roughness: 0.42, metalness: 0.75 });
  const roof = new THREE.MeshStandardMaterial({ color: 0xe8e4da, roughness: 0.55, metalness: 0.2 });
  const fascia = new THREE.MeshStandardMaterial({ color: 0x14181e, roughness: 0.5, metalness: 0.4 });
  const redSeat = new THREE.MeshStandardMaterial({ color: 0xd64a26, roughness: 0.75 });

  const L = 88;
  addBox(g, 12.5, 8.5, L + 2, concrete, 0.6, -4.15, 0);
  // stepped terraces
  const rows = 7;
  for (let r = 0; r < rows; r++) {
    const x = -4.4 + r * 1.36;
    const y = 0.45 + r * 0.72;
    addBox(g, 1.45, 0.75, L, r % 2 === 0 ? seating : concrete, x, y, 0);
    addBox(g, 1.25, 0.11, L - 1.6, r % 3 === 0 ? redSeat : seating, x, y + 0.42, 0, { cast: false });
  }
  // back wall
  addBox(g, 0.5, 10.5, L, concrete, 5.9, 4.2, 0);
  // roof
  addBox(g, 13.8, 0.32, L + 4, roof, -0.2, 10.9, 0, { rz: -0.045 });
  addBox(g, 13.4, 0.56, 0.4, fascia, -0.2, 10.1, L / 2 + 1.8, { cast: false });
  addBox(g, 13.4, 0.56, 0.4, fascia, -0.2, 10.1, -L / 2 - 1.8, { cast: false });
  const ribbonMap = makeRibbonBoardTexture('APEX VELOCITY  ·  RIVIERA GRAND PRIX  ·  APEX VELOCITY  ·  RIVIERA GRAND PRIX');
  const ribbonMat = new THREE.MeshStandardMaterial({
    map: ribbonMap, roughness: 0.45, metalness: 0.1, emissive: 0xffffff, emissiveMap: ribbonMap, emissiveIntensity: 0.7,
  });
  const ribbon = new THREE.Mesh(new THREE.PlaneGeometry(L + 1, 1.15), ribbonMat);
  ribbon.rotation.y = -Math.PI / 2;
  ribbon.position.set(-6.45, 9.55, 0);
  g.add(ribbon);
  // roof support columns
  for (let k = -3; k <= 3; k++) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 10.4, 10), steel);
    col.position.set(-6.2, 5.2, k * (L / 6.6));
    col.rotation.z = 0.07;
    col.castShadow = true;
    g.add(col);
  }
  // press box / VIP cab at the back
  addBox(g, 4.0, 3.3, 18, new THREE.MeshStandardMaterial({ color: 0x1b2c39, roughness: 0.12, metalness: 0.8, envMapIntensity: 1.8 }), 5.5, 11.0, 14);
  addBox(g, 4.6, 0.28, 19, fascia, 5.5, 12.8, 14);
  addBox(g, 4.4, 0.3, 19, roof, 5.5, 9.2, 14);

  // crowd: small coloured capsule people
  const rand = rng(31337);
  const palette = ['#e8573f', '#f2c14e', '#3f77c9', '#f1ede2', '#3e9b78', '#1c2733', '#d58bb5', '#e38b32', '#79a7d8', '#cf4a4a', '#f5f0da', '#413e7a'];
  const crowdGeo = new THREE.CapsuleGeometry(0.2, 0.34, 3, 6);
  const crowdMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  const items = [];
  for (let r = 0; r < rows; r++) {
    const x = -4.4 + r * 1.36;
    const baseY = 0.45 + r * 0.72 + 0.62;
    for (let z = -L / 2 + 1.2; z < L / 2 - 1.2; z += 1.22) {
      if (rand() < 0.22) continue;
      const zz = z + (rand() - 0.5) * 0.35;
      const sc = 0.85 + rand() * 0.35;
      _e.set(0, s.heading + (rand() - 0.5) * 0.7, 0);
      _q.setFromEuler(_e);
      _v.set(x + (rand() - 0.5) * 0.25, baseY + (sc - 1) * 0.25, zz);
      _s.set(sc, sc, sc);
      _m.compose(_v, _q, _s);
      items.push({ m: _m.clone(), c: new THREE.Color(palette[(rand() * palette.length) | 0]) });
    }
  }
  const crowd = new THREE.InstancedMesh(crowdGeo, crowdMat, items.length);
  items.forEach((it, idx) => { crowd.setMatrixAt(idx, it.m); crowd.setColorAt(idx, it.c); });
  crowd.instanceMatrix.needsUpdate = true;
  crowd.instanceColor.needsUpdate = true;
  crowd.castShadow = false;
  g.add(crowd);
  return g;
}

function createVilla(w, d, h, variant = 0) {
  const g = new THREE.Group();
  const walls = [0xe7d7b8, 0xf0d9b5, 0xdcbfa0, 0xe9dcc7, 0xd8b790];
  const roofs = [0xa94d31, 0xb55e3d, 0x984632, 0xb56743, 0x8f4130];
  const wallMat = new THREE.MeshStandardMaterial({ color: walls[variant % walls.length], roughness: 0.88 });
  const roofMat = new THREE.MeshStandardMaterial({ color: roofs[variant % roofs.length], roughness: 0.85, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2b2d31, roughness: 0.6 });
  const warmGlass = new THREE.MeshStandardMaterial({
    color: 0x17222c, roughness: 0.1, metalness: 0.6, emissive: 0xffb25c, emissiveIntensity: 0.9, envMapIntensity: 1.5,
  });
  const shutter = new THREE.MeshStandardMaterial({ color: 0x40594e, roughness: 0.7 });

  // foundation reaches well into the mountain slope
  addBox(g, w + 0.8, 11, d + 0.8, new THREE.MeshStandardMaterial({ color: 0x81766a, roughness: 0.95 }), 0, -5.2, 0);
  addBox(g, w, h, d, wallMat, 0, h / 2, 0);
  // hip roof: 4-sided pyramid rotated 45 deg, scaled to footprint
  const roofR = Math.SQRT1_2 * Math.max(w, d) * 0.5 + 0.35;
  const roofMesh = new THREE.Mesh(new THREE.ConeGeometry(roofR * 1.66, h * 0.46, 4), roofMat);
  roofMesh.rotation.y = Math.PI / 4;
  roofMesh.scale.set((w + 1.6) / (roofR * 1.66 * 1.4142), 1, (d + 1.6) / (roofR * 1.66 * 1.4142));
  roofMesh.position.y = h + h * 0.23;
  roofMesh.castShadow = true;
  g.add(roofMesh);
  // chimney
  addBox(g, 0.55, 1.7, 0.55, wallMat, w * 0.24, h + h * 0.35, -d * 0.16);
  addBox(g, 0.75, 0.18, 0.75, roofMat, w * 0.24, h + h * 0.35 + 0.9, -d * 0.16);
  // arcade / terrace
  addBox(g, w + 2.2, 0.22, 2.2, wallMat, 0, 0.1, d / 2 + 1.0, { cast: false });
  for (let k = -1; k <= 1; k++) {
    addBox(g, 0.24, 2.3, 0.24, wallMat, k * (w / 3), 1.15, d / 2 + 1.85);
  }
  // windows front (+Z) & sides
  const floors = h > 6.5 ? 2 : 1;
  for (let f = 0; f < floors; f++) {
    const wy = 2.0 + f * 2.9;
    for (let k = -1; k <= 1; k++) {
      if (k === 0 && f === 0 && variant % 2 === 0) {
        addBox(g, 1.0, 1.9, 0.12, dark, 0, 1.05, d / 2 + 0.04, { cast: false });
        continue;
      }
      addBox(g, 0.78, 1.25, 0.1, warmGlass, k * (w * 0.28), wy, d / 2 + 0.04, { cast: false });
      addBox(g, 0.2, 1.32, 0.08, shutter, k * (w * 0.28) - 0.52, wy, d / 2 + 0.06, { cast: false });
      addBox(g, 0.2, 1.32, 0.08, shutter, k * (w * 0.28) + 0.52, wy, d / 2 + 0.06, { cast: false });
    }
    for (const side of [-1, 1]) {
      for (let k = -1; k <= 1; k++) {
        addBox(g, 0.1, 1.2, 0.75, warmGlass, side * (w / 2 + 0.04), wy, k * (d * 0.27), { cast: false });
      }
    }
  }
  // small upper tower on some variants
  if (variant % 2 === 1) {
    addBox(g, 2.6, 2.4, 2.6, wallMat, -w * 0.25, h + 0.8, -d * 0.15);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(2.15, 1.6, 4), roofMat);
    cap.rotation.y = Math.PI / 4;
    cap.position.set(-w * 0.25, h + 2.8, -d * 0.15);
    g.add(cap);
  }
  return g;
}

function createLighthouse(track) {
  const g = new THREE.Group();
  g.name = 'lighthouse';
  const s = track.samples[548];
  const lat = 92;
  const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
  g.position.set(x, 0, z);

  const rockMat = new THREE.MeshStandardMaterial({ color: 0x75685f, roughness: 0.98, flatShading: true });
  for (let k = 0; k < 4; k++) {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 1), rockMat);
    const a = k * 1.6 + 0.4;
    rock.position.set(Math.cos(a) * 5.4, 1.4 + (k % 2) * 0.8, Math.sin(a) * 5.4);
    rock.scale.set(5.2 - k * 0.4, 4.4 + k * 0.5, 4.8);
    rock.rotation.set(k * 0.4, k * 1.2, k * 0.2);
    g.add(rock);
  }
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 5.6, 5.2, 12), rockMat);
  plinth.position.y = 2.4;
  g.add(plinth);

  const white = new THREE.MeshStandardMaterial({ color: 0xf0ede3, roughness: 0.66 });
  const red = new THREE.MeshStandardMaterial({ color: 0xc3372d, roughness: 0.6 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c222b, roughness: 0.4, metalness: 0.6 });
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0xffe9b4, emissive: 0xffc468, emissiveIntensity: 6.0, roughness: 0.15,
  });
  addBox(g, 5.4, 1.6, 5.4, white, 0, 5.8, 0);
  addBox(g, 2.2, 2.2, 2.2, white, 0, 7.6, 0);
  const towerBands = [
    [2.1, 1.8, 6.6, 11.2, white], [1.8, 1.55, 2.0, 11.2, red],
    [1.55, 1.35, 3.8, 13.2, white], [1.35, 1.15, 2.0, 15.4, red],
    [1.15, 0.98, 2.6, 16.5, white],
  ];
  for (const [rTop, rBot, h, y, mat] of towerBands) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 18), mat);
    m.position.y = y + h / 2;
    m.castShadow = true;
    g.add(m);
  }
  const gallery = new THREE.Mesh(new THREE.CylinderGeometry(2.05, 2.05, 0.35, 20), dark);
  gallery.position.y = 19.45; g.add(gallery);
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 1.9, 14), lampMat);
  glass.position.y = 20.55; g.add(glass);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.0, 0.1), dark);
    post.position.set(Math.cos(a) * 1.1, 20.55, Math.sin(a) * 1.1);
    g.add(post);
  }
  const roof = new THREE.Mesh(new THREE.ConeGeometry(1.55, 1.8, 16), red);
  roof.position.y = 22.4; roof.castShadow = true; g.add(roof);
  const finial = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), dark);
  finial.position.y = 23.45; g.add(finial);

  // Rotating beam
  const beamGeo = new THREE.ConeGeometry(5.5, 110, 18, 1, true);
  beamGeo.translate(0, -55, 0);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xffdf9e, transparent: true, opacity: 0.075, blending: THREE.AdditiveBlending,
    depthWrite: false, side: THREE.DoubleSide, fog: false,
  });
  const beamPivot = new THREE.Group();
  beamPivot.position.y = 20.55;
  for (const rz of [Math.PI / 2, -Math.PI / 2]) {
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.rotation.z = rz;
    beamPivot.add(beam);
  }
  g.add(beamPivot);

  return { group: g, beamPivot };
}

function createBalloons(scene) {
  const palettes = [
    ['#f2c14e', '#d9482b', '#f4ead6', '#223e5c'],
    ['#2d8fb0', '#f5e9d2', '#e7a33a', '#8a2f3c'],
    ['#d64b5a', '#f6d7a8', '#4d7c6b', '#f8f1e2'],
    ['#e7a33a', '#1c2c47', '#ede0c5', '#b53c3c'],
  ];
  const defs = [
    { pos: [-260, 105, 150], scale: 1.25, phase: 0.3 },
    { pos: [330, 82, 470], scale: 1.05, phase: 1.7 },
    { pos: [110, 138, -260], scale: 1.45, phase: 3.1 },
    { pos: [720, 72, 790], scale: 1.2, phase: 4.4 },
  ];
  const group = new THREE.Group();
  scene.add(group);
  const balloons = [];
  defs.forEach((d, idx) => {
    const g = new THREE.Group();
    const map = makeBalloonTexture(palettes[idx % palettes.length]);
    const envMat = new THREE.MeshStandardMaterial({ map, roughness: 0.72, metalness: 0.0 });
    const envelope = new THREE.Mesh(new THREE.SphereGeometry(5.2, 28, 18), envMat);
    envelope.scale.set(1, 1.24, 1);
    envelope.position.y = 4.2;
    g.add(envelope);
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 1.25, 2.1, 20, 1, true), new THREE.MeshStandardMaterial({ color: palettes[idx][1], roughness: 0.7, side: THREE.DoubleSide }));
    skirt.position.y = -1.65;
    g.add(skirt);
    const basket = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.1, 1.4), new THREE.MeshStandardMaterial({ color: 0x7b5738, roughness: 0.9 }));
    basket.position.y = -3.6;
    g.add(basket);
    // Ropes
    const lineMat = new THREE.LineBasicMaterial({ color: 0x2a2119, transparent: true, opacity: 0.7 });
    for (const [rx, rz] of [[-0.65, -0.65], [0.65, -0.65], [0.65, 0.65], [-0.65, 0.65]]) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(rx, -3.05, rz), new THREE.Vector3(rx * 1.45, -1.9, rz * 1.45),
      ]);
      g.add(new THREE.Line(geo, lineMat));
    }
    g.position.set(...d.pos);
    g.scale.setScalar(d.scale);
    group.add(g);
    balloons.push({ group: g, base: new THREE.Vector3(...d.pos), phase: d.phase, scale: d.scale });
  });
  return balloons;
}

function createSailboats(scene) {
  const defs = [
    [-380, 940, 0.5, 1.25], [-760, 610, 2.0, 1.05], [360, 1090, 3.3, 1.2],
    [950, 260, 1.2, 1.0], [-980, -260, 4.1, 1.1], [250, 1250, 5.0, 0.9],
  ];
  const hullMat = new THREE.MeshStandardMaterial({ color: 0xf3f0e8, roughness: 0.5 });
  const hullMatDark = new THREE.MeshStandardMaterial({ color: 0x1e2b3d, roughness: 0.45 });
  const sailMat = new THREE.MeshStandardMaterial({ color: 0xfbf5e8, roughness: 0.85, side: THREE.DoubleSide });
  const sailWarm = new THREE.MeshStandardMaterial({ color: 0xe7b27a, roughness: 0.85, side: THREE.DoubleSide });
  const group = new THREE.Group();
  scene.add(group);
  const boats = [];

  const makeSailGeo = (h, w) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.9, 0, 0, h, 0, w, 1.1, 0,
    ], 3));
    geo.setIndex([0, 1, 2]);
    geo.computeVertexNormals();
    return geo;
  };

  defs.forEach(([x, z, rot, sc], idx) => {
    const g = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.0, 7.2), idx % 2 ? hullMatDark : hullMat);
    hull.position.y = 0.3; g.add(hull);
    const bow = new THREE.Mesh(new THREE.ConeGeometry(1.2, 3.4, 4), idx % 2 ? hullMatDark : hullMat);
    bow.rotation.x = -Math.PI / 2; bow.rotation.y = Math.PI / 4; bow.scale.set(1, 1, 0.8); bow.position.set(0, 0.3, -5.2); g.add(bow);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.2, 5.8), new THREE.MeshStandardMaterial({ color: 0xb18b5e, roughness: 0.8 }));
    deck.position.y = 0.88; g.add(deck);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 10.5, 6), hullMat);
    mast.position.set(0, 6.0, -0.7); g.add(mast);
    const sail1 = new THREE.Mesh(makeSailGeo(9.0, 3.4), idx % 3 === 0 ? sailWarm : sailMat);
    sail1.position.set(0.05, 1.2, -0.55); g.add(sail1);
    const sail2 = new THREE.Mesh(makeSailGeo(7.0, -2.6), sailMat);
    sail2.position.set(-0.05, 1.2, -0.9); g.add(sail2);
    g.position.set(x, 0, z);
    g.scale.setScalar(sc);
    g.rotation.y = rot;
    group.add(g);
    boats.push({ group: g, base: new THREE.Vector3(x, 0, z), phase: idx * 1.7, rot, drift: 0.25 + (idx % 3) * 0.12 });
  });
  return boats;
}

function createIslands(scene) {
  const group = new THREE.Group();
  group.name = 'islands';
  const matA = new THREE.MeshStandardMaterial({ color: 0x5d536f, roughness: 1.0, flatShading: true });
  const matB = new THREE.MeshStandardMaterial({ color: 0x70607a, roughness: 1.0, flatShading: true });
  const defs = [
    [-1900, 1300, 430, 260, 2.3, 0.3, matA],
    [-1300, 1500, 290, 150, 1.8, 1.2, matB],
    [-400, 2150, 470, 235, 2.4, 2.2, matA],
    [520, 2050, 280, 145, 1.8, 0.8, matB],
    [1500, 1750, 420, 200, 2.1, 1.9, matB],
    [2350, 900, 300, 155, 2.0, 2.8, matA],
    [900, 1200, 190, 85, 1.7, 0.4, matB],
  ];
  for (const [x, z, r, h, sx, rot, mat] of defs) {
    const geo = new THREE.ConeGeometry(r, h, 9, 5);
    const mesh = new THREE.Mesh(geo, mat);
    // perturb vertices a little for a natural ridgeline
    const rand = rng(Math.abs(Math.round(x * 3 + z)));
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const py = pos.getY(i);
      if (py > h * 0.49) continue;
      const k = 0.84 + rand() * 0.32;
      pos.setX(i, pos.getX(i) * k);
      pos.setZ(i, pos.getZ(i) * k);
      pos.setY(i, py + (rand() - 0.5) * h * 0.12);
    }
    geo.computeVertexNormals();
    mesh.scale.set(sx, 1, 1);
    mesh.position.set(x, h / 2 - 6, z);
    mesh.rotation.y = rot;
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  scene.add(group);
  return group;
}

function createBlockerList(track) {
  const list = [];
  // Pit building footprint
  {
    const s = track.samples[9];
    const lat = -18.2;
    list.push({ x: s.x + s.rx * lat, z: s.z + s.rz * lat, r: 26 });
  }
  // Grandstand footprint
  {
    const s = track.samples[15];
    const lat = 21.5;
    list.push({ x: s.x + s.rx * lat, z: s.z + s.rz * lat, r: 22 });
  }
  return list;
}

export function createWorld(scene, renderer, track, quality = 'cinematic', software = false) {
  const SUN_DIR = new THREE.Vector3(-0.62, 0.19, 0.76).normalize();

  // ---- Sky & environment -----------------------------------------------------
  const sky = makeSkyTexture(SUN_DIR);
  scene.background = sky.texture;
  scene.backgroundIntensity = 1.0;
  // Software rasterizers (SwiftShader / llvmpipe) take tens of seconds to
  // compile the PMREM blur shader — and llvmpipe sometimes fails to link it,
  // leaving the scene with a black environment. On those renderers we skip the
  // IBL pass entirely and lean on extra fill lighting instead (see below).
  if (!software) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envRT = pmrem.fromEquirectangular(sky.texture);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.92;
    pmrem.dispose();
  }
  scene.fog = new THREE.FogExp2(0xd5906e, 0.00052);

  // ---- Lighting --------------------------------------------------------------
  const hemi = new THREE.HemisphereLight(0x9db7ff, 0x4a3528, software ? 1.35 : 0.72);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffb27a, 3.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality === 'performance' ? 1024 : 2048, quality === 'performance' ? 1024 : 2048);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 320;
  const sc = 56;
  sun.shadow.camera.left = -sc; sun.shadow.camera.right = sc;
  sun.shadow.camera.top = sc; sun.shadow.camera.bottom = -sc;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.045;
  scene.add(sun);
  scene.add(sun.target);
  const fill = new THREE.DirectionalLight(0x7f9eff, software ? 0.95 : 0.55);
  fill.position.set(0.45, 0.4, -0.7);
  scene.add(fill);
  if (software) {
    // Stand-in for sky IBL: a warm bounce from the sunset side and a cool
    // ambient lift so paint, chrome and glass keep readable highlights.
    const bounce = new THREE.DirectionalLight(0xffd9b0, 1.15);
    bounce.position.set(-0.5, 0.35, 0.8);
    scene.add(bounce);
    scene.add(new THREE.AmbientLight(0xffe4cf, 0.28));
  }

  // ---- Ocean -----------------------------------------------------------------
  const water = createWater(renderer);
  water.mat.uniforms.uSunDir.value.copy(SUN_DIR);
  scene.add(water.mesh);

  // ---- Blocker footprints (for vegetation) ----------------------------------
  const blockers = createBlockerList(track);
  const villas = [];
  const villaDefs = [
    { i: 120, lat: -50, w: 10.5, d: 8.2, h: 6.4, rot: 0.15, variant: 0 },
    { i: 292, lat: -61, w: 9.2, d: 7.6, h: 5.8, rot: -0.25, variant: 1 },
    { i: 470, lat: -47, w: 11.2, d: 8.6, h: 6.8, rot: 0.35, variant: 2 },
    { i: 648, lat: -55, w: 9.8, d: 8.0, h: 7.2, rot: 0.05, variant: 3 },
    { i: 818, lat: -40, w: 9.4, d: 7.2, h: 5.6, rot: -0.2, variant: 4 },
    { i: 205, lat: -76, w: 8.6, d: 7.0, h: 5.6, rot: 0.6, variant: 2 },
  ];
  for (const d of villaDefs) {
    const s = track.samples[d.i];
    const x = s.x + s.rx * d.lat, z = s.z + s.rz * d.lat;
    villas.push({ ...d, x, z });
    blockers.push({ x, z, r: Math.max(d.w, d.d) * 0.62 + 1.5 });
  }

  // ---- Terrain ---------------------------------------------------------------
  const detail = makeDetailTexture();
  const terrain = createTerrain(track, detail);
  scene.add(terrain.group);

  // ---- Scenery ---------------------------------------------------------------
  createVegetation(scene, track, terrain, blockers);
  const pit = createPitBuilding(track);
  scene.add(pit);
  const grandstand = createGrandstand(track);
  scene.add(grandstand);

  // Villas sit on the mountain terrace, facing downhill toward the track
  for (const d of villas) {
    const s = track.samples[d.i];
    const y = (() => {
      const base = baseMountainHeight(d.x, d.z);
      const j = (fbm(d.x * 0.043 + 9.3, d.z * 0.043 - 3.7, 2) - 0.5) * 2;
      return terrainHeightFor(s.y, base, d.lat, j * 0.6);
    })();
    const v = createVilla(d.w, d.d, d.h, d.variant);
    v.position.set(d.x, y, d.z);
    // facade (+Z local) faces across the slope toward the circuit
    v.rotation.y = Math.atan2(s.rx, s.rz) + d.rot;
    scene.add(v);
    // a pair of cypress sentinels beside each villa
    // (these are part of the static scenery, just meshes)
  }

  const lighthouse = createLighthouse(track);
  scene.add(lighthouse.group);
  const balloons = createBalloons(scene);
  const boats = createSailboats(scene);
  const islands = createIslands(scene);

  // Manually add a few striking cypress trees around the villas
  {
    const cypGeo = makeCypressGeometry();
    const cypMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
    for (const d of villas) {
      for (const [ox, oz, sc] of [[-d.w * 0.62, d.d * 0.28, 1.05], [d.w * 0.6, d.d * 0.2, 0.9]]) {
        const m = new THREE.Mesh(cypGeo, cypMat);
        const wx = d.x + ox, wz = d.z + oz;
        const wy = terrainHeightAtWorld(wx, wz, terrain);
        m.position.set(wx, wy - 0.25, wz);
        m.scale.set(sc, sc * (0.95 + Math.random() * 0.2), sc);
        m.rotation.y = Math.random() * 6.28;
        m.castShadow = false;
        scene.add(m);
      }
    }
  }

  function terrainHeightAtWorld(wx, wz, terrainObj) {
    return terrainObj.heightAtWorld ? terrainObj.heightAtWorld(wx, wz) : 0;
  }

  // Soft contact shadow texture used by cars is exported in case scenes need it
  const softShadowTex = makeSoftShadowTexture();

  let shadowFocus = new THREE.Vector3(0, 0, 0);
  const update = (dt, time, camera, focus) => {
    water.mat.uniforms.uTime.value = time;
    if (focus) shadowFocus.copy(focus);
    sun.target.position.copy(shadowFocus);
    sun.position.copy(shadowFocus).addScaledVector(SUN_DIR, 150);
    sun.target.updateMatrixWorld();
    fill.position.set(shadowFocus.x + 80, shadowFocus.y + 70, shadowFocus.z - 110);
    fill.target.position.copy(shadowFocus);
    fill.target.updateMatrixWorld();

    for (const b of balloons) {
      b.group.position.x = b.base.x + Math.sin(time * 0.035 + b.phase) * 22;
      b.group.position.z = b.base.z + Math.cos(time * 0.028 + b.phase * 1.3) * 18;
      b.group.position.y = b.base.y + Math.sin(time * 0.32 + b.phase) * 2.2;
      b.group.rotation.y = Math.sin(time * 0.05 + b.phase) * 0.5;
    }
    for (const b of boats) {
      b.group.position.y = Math.sin(time * 0.65 + b.phase) * 0.16;
      b.group.rotation.z = Math.sin(time * 0.5 + b.phase * 0.8) * 0.035;
      b.group.rotation.y = b.rot + Math.sin(time * 0.06 + b.phase) * 0.25;
    }
    lighthouse.beamPivot.rotation.y = time * 0.35;
  };

  return {
    sunDir: SUN_DIR, sun, hemi, fill, water, terrain, sky, update,
    pit, grandstand, lighthouse, islands, balloons, boats, villas,
    softShadowTex, blockers,
  };
}
