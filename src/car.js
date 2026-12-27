import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HALF_WIDTH, BARRIER_LIMIT } from './track.js';

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------
const WHEELBASE = 2.68;
const MAX_SPEED = 79.5;      // m/s (~286 km/h)
const ACCEL = 14.2;          // m/s^2 at low speed
const BRAKE = 29.0;          // m/s^2
const REVERSE_MAX = 12.5;
const STEER_LOW = 0.50;      // rad at standstill
const STEER_HIGH = 0.105;    // rad at top speed
const MAX_LAT_GRIP = 16.8;   // m/s^2
const REDLINE = 9000;
const IDLE_RPM = 950;
const GEAR_TOPS = [0, 58, 97, 140, 187, 238, 290]; // km/h
const CAR_LENGTH = 4.62;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrapAngle = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

// ---------------------------------------------------------------------------
// Liveries
// ---------------------------------------------------------------------------
export const LIVERIES = {
  rosso: { label: 'Rosso Corsa', css: '#e23a2e', hue: null },
  blu: { label: 'Blu Elettrico', css: '#3474f2', hue: 0.605, sat: 0.95, light: 1.06 },
  giallo: { label: 'Giallo Modena', css: '#f0b42a', hue: 0.125, sat: 1.08, light: 1.07 },
  verde: { label: 'Verde Silverstone', css: '#2fa86a', hue: 0.36, sat: 0.9, light: 0.98 },
  argento: { label: 'Argento Titanio', css: '#c9ced6', hue: 0.58, sat: 0.045, light: 1.3 },
  viola: { label: 'Viola Notte', css: '#8d50e2', hue: 0.76, sat: 1.0, light: 1.02 },
};

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4;
    }
    h /= 6;
  }
  return [h, s, l];
}
function hue2rgb(p, q, t) {
  if (t < 0) t += 1; if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}
function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

function makeLiveryTexture(sourceTex, livery) {
  if (!sourceTex || !livery || livery.hue === null) return sourceTex;
  const img = sourceTex.image;
  if (!img) return sourceTex;
  const w = img.width || 1024, h = img.height || img.videoHeight || 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const d = data.data;
  const targetLight = livery.light ?? 1;
  const targetSat = livery.sat ?? 1;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max < 0.06) continue;
    const l = (max + min) / 2;
    const sat = max === min ? 0 : (max - min) / (l > 0.5 ? 2 - max - min : max + min);
    if (sat < 0.16 || max !== r) continue; // only saturated red paint, whites stay white
    let [hh, ss, ll] = rgbToHsl(r, g, b);
    // Treat reds at both ends of the hue wheel as hue 0
    if (hh > 0.8) hh -= 1;
    if (hh < -0.12 || hh > 0.14) continue;
    const [nr, ng, nb] = hslToRgb(livery.hue, clamp(ss * targetSat, 0, 1), clamp(ll * targetLight * (0.92 + 0.08 * ll / 0.5), 0, 1));
    d[i] = nr * 255; d[i + 1] = ng * 255; d[i + 2] = nb * 255;
  }
  ctx.putImageData(data, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = sourceTex.flipY;
  tex.colorSpace = sourceTex.colorSpace;
  tex.wrapS = sourceTex.wrapS; tex.wrapT = sourceTex.wrapT;
  tex.anisotropy = sourceTex.anisotropy || 8;
  tex.minFilter = sourceTex.minFilter; tex.magFilter = sourceTex.magFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Model loading
// ---------------------------------------------------------------------------
function analyseModelOrientation(root) {
  // The Sketchfab scene bakes a diagonal yaw (and a mirrored Y) into the root
  // transforms, so "forward" is not any single local axis. Derive the car's
  // true forward direction from its four wheel clusters instead: the principal
  // axis in XZ is the wheelbase, and the axle with the wider tyres is the rear.
  root.updateMatrixWorld(true);
  const clusters = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const n = (o.material?.name || '').toLowerCase();
    if (n !== 'llanta' && n !== 'gt_rin' && n !== 'disk') return;
    const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
    let cl = clusters.find((k) => k.center.distanceToSquared(c) < 9);
    if (!cl) { cl = { center: c.clone(), parts: [] }; clusters.push(cl); }
    cl.parts.push({ mesh: o, mat: n });
  });
  const rawSize = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  if (clusters.length < 2) {
    // Fallback for unexpected models: assume Z is the long axis.
    return { orientYaw: 0, scale: CAR_LENGTH / Math.max(rawSize.x, rawSize.z), length: Math.max(rawSize.x, rawSize.z) };
  }
  const mean = clusters.reduce((a, c) => a.add(c.center), new THREE.Vector3()).multiplyScalar(1 / clusters.length);
  let sxx = 0, sxz = 0, szz = 0;
  for (const c of clusters) {
    const dx = c.center.x - mean.x, dz = c.center.z - mean.z;
    sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
  }
  const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const dirX = Math.cos(ang), dirZ = Math.sin(ang);
  const info = clusters.map((cl) => {
    let vol = 0;
    for (const p of cl.parts) {
      if (p.mat !== 'llanta') continue;
      const s = new THREE.Box3().setFromObject(p.mesh).getSize(new THREE.Vector3());
      vol = Math.max(vol, s.x * s.y * s.z);
    }
    return { d: cl.center.x * dirX + cl.center.z * dirZ, vol };
  });
  const maxVol = Math.max(...info.map((i) => i.vol));
  const front = info.filter((i) => i.vol < maxVol - 1e-6);
  const rear = info.filter((i) => !front.includes(i));
  let sign = 1;
  if (front.length && rear.length) {
    const dF = front.reduce((a, i) => a + i.d, 0) / front.length;
    const dR = rear.reduce((a, i) => a + i.d, 0) / rear.length;
    sign = dF >= dR ? 1 : -1; // front clusters sit toward +forward
  }
  const vx = dirX * sign, vz = dirZ * sign;
  const orientYaw = Math.atan2(vx, -vz); // maps forward -> -Z, keeps +Y up
  const probe = new THREE.Group();
  probe.rotation.y = orientYaw;
  probe.add(root.clone(true));
  probe.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(probe).getSize(new THREE.Vector3());
  const length = Math.max(size.z, 0.001);
  return { orientYaw, scale: CAR_LENGTH / length, length };
}

export async function loadCarAssets(url, onProgress) {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(url, (ev) => {
    if (onProgress) onProgress(ev.loaded, ev.total || 0);
  });
  const root = gltf.scene;
  const { orientYaw, scale } = analyseModelOrientation(root);
  let bodyMaterial = null;
  root.traverse((o) => {
    if (o.isMesh && o.material && o.material.name === 'material') bodyMaterial = o.material;
    if (o.isMesh && o.material) {
      for (const key of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap']) {
        if (o.material[key]) o.material[key].anisotropy = 8;
      }
    }
  });
  const liveryTextures = {};
  if (bodyMaterial && bodyMaterial.map) {
    for (const [key, liv] of Object.entries(LIVERIES)) {
      liveryTextures[key] = makeLiveryTexture(bodyMaterial.map, liv);
    }
  }
  return { gltf, scale, orientYaw, liveryTextures };
}

function cloneMaterialForCar(orig, liveryKey, textures, cache, noEnv = false) {
  if (cache.has(orig.uuid)) return cache.get(orig.uuid);
  const mat = orig.clone();
  const name = (orig.name || '').toLowerCase();
  const isBody = orig.name === 'material';
  if (isBody) {
    const tex = textures[liveryKey];
    if (tex) mat.map = tex;
    mat.color.setRGB(1, 1, 1);
    mat.metalness = liveryKey === 'argento' ? 0.82 : 0.66;
    mat.roughness = 0.2;
    if ('clearcoat' in mat) {
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.06;
    }
    mat.envMapIntensity = 1.45;
  } else if (name === 'vidrios') {
    mat.color.setHex(0x102232);
    mat.opacity = 0.34;
    mat.transparent = true;
    mat.depthWrite = false;
    mat.roughness = 0.05;
    mat.metalness = 0.35;
    mat.envMapIntensity = 2.2;
    mat.side = THREE.DoubleSide;
  } else if (name === 'cromo') {
    mat.color.setHex(0xf4f6f8);
    mat.metalness = 0.95;
    mat.roughness = 0.14;
    mat.envMapIntensity = 2.1;
  } else if (name === 'gt_rin') {
    mat.metalness = 0.86;
    mat.roughness = 0.24;
    mat.envMapIntensity = 1.5;
  } else if (name === 'llanta') {
    mat.color.setRGB(1, 1, 1);
    mat.roughness = 0.84;
    mat.metalness = 0.0;
  } else if (name === 'disk') {
    mat.metalness = 0.88;
    mat.roughness = 0.28;
    mat.color.setHex(0xc8c9ca);
    mat.envMapIntensity = 1.4;
  } else if (name === 'gt_luz' || name === 'gt_luz2') {
    // Lamp clusters: use the baked lamp texture as an emissive map for a subtle glow
    mat.emissive = new THREE.Color(0xffffff);
    mat.emissiveMap = orig.map;
    mat.emissiveIntensity = name === 'gt_luz' ? 1.8 : 1.1;
    mat.roughness = 0.25;
    mat.metalness = 0.25;
    mat.envMapIntensity = 1.2;
  } else if (name === 'bajo') {
    mat.roughness = 0.72;
    mat.metalness = 0.25;
  } else if (name === 'gt_int') {
    mat.roughness = 0.7;
    mat.envMapIntensity = 0.8;
  } else if (name === 'gt_plast') {
    mat.roughness = 0.55;
    mat.metalness = 0.15;
    mat.envMapIntensity = 1.1;
  }
  if (noEnv) {
    // No IBL on software renderers: metals without an environment map render
    // nearly black, so trade metalness for diffuse response to the fill lights.
    mat.envMapIntensity = 0;
    if (typeof mat.metalness === 'number') mat.metalness *= 0.42;
    if (mat.isMeshStandardMaterial && mat.metalness < 0.3 && mat.roughness < 0.3) mat.roughness = 0.3;
  }
  cache.set(orig.uuid, mat);
  return mat;
}

/**
 * Build a complete visual car model from the shared GLTF, including wheel
 * pivots for steering/spin, livery, glass & lamp tuning and a contact shadow.
 */
export function createCarVisual(assets, liveryKey, blobTexture) {
  const { gltf, scale, orientYaw = 0, liveryTextures } = assets;
  const model = gltf.scene.clone(true);

  // Clone & customise materials
  const cache = new Map();
  const noEnv = !!assets.noEnv;
  model.traverse((o) => {
    if (o.isMesh) {
      o.material = cloneMaterialForCar(o.material, liveryKey, liveryTextures, cache, noEnv);
      o.castShadow = true;
      o.receiveShadow = false;
      o.frustumCulled = false;
    }
  });

  // ---- Orient: yaw the diagonal source model until it faces -Z, then scale --
  const yawFix = new THREE.Group();
  yawFix.rotation.y = orientYaw;   // raw source yaw -> +X right, -Z front
  yawFix.scale.setScalar(scale);
  yawFix.add(model);
  const recenter = new THREE.Group(); // oriented, scaled, then centred on the ground
  recenter.add(yawFix);
  const modelRoot = new THREE.Group();
  modelRoot.add(recenter);
  modelRoot.updateMatrixWorld(true);

  // ---- Re-parent wheel parts into steering / spin pivots ---------------------
  // Pivots live directly in `recenter` space, where axes are clean:
  // +X = right (axle / spin), +Y = up (steering), -Z = front.
  const wheelParts = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    const matName = (o.material?.name || '').toLowerCase();
    if (matName === 'llanta' || matName === 'gt_rin' || matName === 'disk') wheelParts.push(o);
  });
  const clusters = [];
  const UP = new THREE.Vector3(0, 1, 0);
  for (const part of wheelParts) {
    // Stage-local (unscaled, source-oriented) centre for grouping.
    const c = new THREE.Box3().setFromObject(part).getCenter(new THREE.Vector3())
      .applyMatrix4(new THREE.Matrix4().copy(yawFix.matrixWorld).invert());
    let cl = clusters.find((k) => k.center.distanceToSquared(c) < 9);
    if (!cl) { cl = { center: c.clone(), parts: [] }; clusters.push(cl); }
    cl.parts.push(part);
  }
  const wheels = [];
  for (const cluster of clusters) {
    const aligned = cluster.center.clone().applyAxisAngle(UP, orientYaw); // raw -> aligned (pre-scale)
    const steerPivot = new THREE.Group();
    steerPivot.position.copy(aligned.multiplyScalar(scale));
    recenter.add(steerPivot);
    const spinPivot = new THREE.Group();
    steerPivot.add(spinPivot);
    recenter.updateMatrixWorld(true);
    for (const part of cluster.parts) spinPivot.attach(part);
    const key = `${aligned.x > 0 ? 'R' : 'L'}${aligned.z > 0 ? 'Rear' : 'Front'}`;
    wheels.push({ key, isFront: aligned.z < 0, steerPivot, spinPivot });
  }

  // Sit the car on the ground and centre it over its footprint.
  const box = new THREE.Box3().setFromObject(recenter);
  const center = box.getCenter(new THREE.Vector3());
  recenter.position.set(-center.x, -box.min.y, -center.z);
  modelRoot.updateMatrixWorld(true);

  // ---- Car hierarchy ---------------------------------------------------------
  const root = new THREE.Group();          // world position + yaw
  const tilt = new THREE.Group();          // body roll / pitch
  root.add(tilt);
  tilt.add(modelRoot);

  // Soft contact shadow under the car (keeps it grounded even in low quality)
  let blob = null;
  if (blobTexture) {
    const blobGeo = new THREE.PlaneGeometry(3.3, 5.8);
    blobGeo.rotateX(-Math.PI / 2);
    const blobMat = new THREE.MeshBasicMaterial({
      map: blobTexture, transparent: true, opacity: 0.62, depthWrite: false,
      color: 0x000000, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    blob = new THREE.Mesh(blobGeo, blobMat);
    blob.position.y = 0.03;
    blob.renderOrder = 1;
    root.add(blob);
  }

  // ---- Tail lamp glow sprites (adds life in the twilight scene) ---------------
  const lampMaterials = [];
  cache.forEach((mat) => {
    const n = (mat.name || '').toLowerCase();
    if (n === 'gt_luz' || n === 'gt_luz2') lampMaterials.push(mat);
  });

  return {
    root, tilt, modelRoot, wheels, lampMaterials, blob,
    setLampGlow(k) { /* kept for future brake glow tuning */ },
  };
}

// ---------------------------------------------------------------------------
// Particles: smoke / dust + additive sparks
// ---------------------------------------------------------------------------
class ParticlePool {
  constructor(scene, max, additive) {
    this.max = max;
    this.cursor = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.parts = [];
    for (let i = 0; i < max; i++) {
      this.parts.push({ life: 0, maxLife: 0, vx: 0, vy: 0, vz: 0, gravity: 0, drag: 0, size0: 0, growth: 0, alpha0: 0 });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100000);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 800 } },
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */`
        attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
        varying vec3 vColor; varying float vAlpha;
        uniform float uScale;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aSize * uScale / max(0.4, -mv.z), 1.0, 900.0);
          vColor = aColor; vAlpha = aAlpha;
        }
      `,
      fragmentShader: /* glsl */`
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float r = length(p);
          float a = smoothstep(0.5, ${additive ? '0.04' : '0.12'}, r) * vAlpha;
          if (a < 0.006) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 4 : 3;
    scene.add(this.points);
  }

  spawn(x, y, z, vx, vy, vz, life, size, color, alpha, { gravity = 0, drag = 0.5, growth = 0.9 } = {}) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const p = this.parts[i];
    p.life = life; p.maxLife = life; p.vx = vx; p.vy = vy; p.vz = vz;
    p.gravity = gravity; p.drag = drag; p.size0 = size; p.growth = growth; p.alpha0 = alpha;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.col[i * 3] = color[0]; this.col[i * 3 + 1] = color[1]; this.col[i * 3 + 2] = color[2];
    this.size[i] = size; this.alpha[i] = alpha;
  }

  update(dt, projScale) {
    this.material.uniforms.uScale.value = projScale;
    for (let i = 0; i < this.max; i++) {
      const p = this.parts[i];
      if (p.life <= 0) { if (this.alpha[i] !== 0) this.alpha[i] = 0; continue; }
      p.life -= dt;
      if (p.life <= 0) { this.alpha[i] = 0; this.size[i] = 0; continue; }
      const t = 1 - p.life / p.maxLife;
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp; p.vz *= damp; p.vy = p.vy * Math.exp(-p.drag * 0.45 * dt) + p.gravity * dt;
      this.pos[i * 3] += p.vx * dt;
      this.pos[i * 3 + 1] += p.vy * dt;
      this.pos[i * 3 + 2] += p.vz * dt;
      this.size[i] = p.size0 + p.growth * t;
      this.alpha[i] = p.alpha0 * Math.pow(1 - t, 1.3) * Math.min(1, t * 9 + 0.25);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aColor.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
  }
}

export class Effects {
  constructor(scene) {
    this.smoke = new ParticlePool(scene, 140, false);
    this.sparks = new ParticlePool(scene, 90, true);
    this._acc = 0;
  }

  update(dt, projScale) {
    this.smoke.update(dt, projScale);
    this.sparks.update(dt, projScale);
  }

  tireSmoke(car, intensity, dt, offtrack = false) {
    const c = Math.cos(car.yaw), s = Math.sin(car.yaw);
    // rear axle in local space: behind = +Z local, i.e. -forward
    const fx = -s, fz = -c, rx = c, rz = -s;
    const bx = car.pos.x - fx * 1.45, bz = car.pos.z - fz * 1.45;
    const count = intensity > 0.55 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      if (Math.random() > Math.min(1, 0.35 + intensity * 1.1)) continue;
      const side = Math.random() > 0.5 ? 1 : -1;
      const x = bx + rx * side * 0.82 + (Math.random() - 0.5) * 0.3;
      const z = bz + rz * side * 0.82 + (Math.random() - 0.5) * 0.3;
      const spread = 0.6 + intensity * 2.2;
      if (offtrack) {
        this.smoke.spawn(
          x, car.pos.y + 0.2, z,
          -car.fx * car.vLong * 0.12 + (Math.random() - 0.5) * spread, 0.5 + Math.random() * 1.1, -car.fz * car.vLong * 0.12 + (Math.random() - 0.5) * spread,
          0.65 + Math.random() * 0.6, 0.7 + Math.random() * 0.5, [0.52, 0.43, 0.3], 0.28 + intensity * 0.16, { drag: 0.9, growth: 1.8 },
        );
      } else {
        this.smoke.spawn(
          x, car.pos.y + 0.16, z,
          -car.fx * car.vLong * 0.15 + rx * side * 0.5 + (Math.random() - 0.5) * spread, 0.7 + Math.random() * 1.4, -car.fz * car.vLong * 0.15 + rz * side * 0.5 + (Math.random() - 0.5) * spread,
          0.85 + Math.random() * 0.9, 0.65 + Math.random() * 0.45 + intensity * 0.35, [0.74, 0.74, 0.76], 0.22 + intensity * 0.2, { drag: 0.8, growth: 2.3 },
        );
      }
    }
  }

  backfire(car) {
    const c = Math.cos(car.yaw), s = Math.sin(car.yaw);
    const fx = -s, fz = -c, rx = c, rz = -s;
    for (let k = 0; k < 6; k++) {
      const side = k % 2 ? 1 : -1;
      this.sparks.spawn(
        car.pos.x - fx * 2.25 + rx * side * 0.32, car.pos.y + 0.42, car.pos.z - fz * 2.25 + rz * side * 0.32,
        -fx * (2 + Math.random() * 3) + rx * side * 0.4, (Math.random() - 0.2) * 1.2, -fz * (2 + Math.random() * 3) + rz * side * 0.4,
        0.18 + Math.random() * 0.2, 0.25 + Math.random() * 0.2, [1.0, 0.42, 0.08], 0.9, { gravity: -1.2, drag: 1.5, growth: 0.6 },
      );
    }
  }

  wallSparks(x, y, z, nx, nz, strength) {
    const n = Math.min(22, 5 + Math.floor(strength * 1.2));
    for (let k = 0; k < n; k++) {
      this.sparks.spawn(
        x + (Math.random() - 0.5) * 0.4, y + 0.25 + Math.random() * 0.5, z + (Math.random() - 0.5) * 0.4,
        nx * (1 + Math.random() * 4) + (Math.random() - 0.5) * 5, 0.8 + Math.random() * 3.5, nz * (1 + Math.random() * 4) + (Math.random() - 0.5) * 5,
        0.28 + Math.random() * 0.55, 0.1 + Math.random() * 0.13, [1.0, 0.62, 0.2], 1.0, { gravity: -9.5, drag: 0.4, growth: -0.05 },
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Car physics
// ---------------------------------------------------------------------------
export class Car {
  constructor({ id, name, code, number, livery, isPlayer = false, scene, assets, blobTexture, track, grid, stats = {} }) {
    this.id = id; this.name = name; this.code = code; this.number = number;
    this.livery = livery; this.isPlayer = isPlayer;
    this.visual = createCarVisual(assets, livery, blobTexture);
    this.root = this.visual.root;
    scene.add(this.root);

    this.pos = this.root.position;
    this.yaw = 0; this.vLong = 0; this.vLat = 0; this.yawRate = 0; this.steer = 0;
    this.speed = 0; this.fx = 0; this.fz = -1; this.rx = 1; this.rz = 0;
    this.offTrack = false; this.onCurb = false; this.lateral = 0;
    this.wheelAngle = 0; this.roll = 0; this.pitch = 0; this.accelLong = 0; this.prevVLong = 0;
    this.rpm = IDLE_RPM; this.gear = 1; this.gearDisplay = 'N'; this.shiftTimer = 0; this.lastGear = 1;
    this.throttle = 0; this.brake = 0; this.handbrake = false; this.steerInput = 0;
    this.wallImpact = 0; this.hitCooldown = 0; this.collisionCooldown = 0; this.offTrackTime = 0;
    this.wheelspin = 0; this.drifting = 0; this.launchT = 0;
    this.stats = stats;

    // Race state
    this.sampleIdx = 0; this.frac = 0; this.unwrappedIdx = 0;
    this.lapsCrossed = 0; this.maxLapIdx = 0; this.lapTimes = [];
    this.bestLap = Infinity; this.lastLap = Infinity; this.lapStart = 0;
    this.finished = false; this.finishTime = Infinity; this.finishOrder = 0;
    this.racePosition = 1; this.gapText = '';
    this.track = track;
    this.resetToGrid(grid);
    this.visualUpdate(0.016);
  }

  get speedKmh() { return Math.abs(this.vLong) * 3.6; }
  get raceDist() { return this.unwrappedIdx * this.track.ds; }

  resetToGrid(grid) {
    const s = this.track.sampleAt(grid.unwrapped, grid.lateral);
    this.pos.set(s.x, s.y + 0.065, s.z);
    this.yaw = s.heading;
    this.vLong = 0; this.vLat = 0; this.yawRate = 0; this.steer = 0; this.speed = 0;
    this.fx = Math.sin(0); this.fz = -1;
    this.fx = -Math.sin(this.yaw); this.fz = -Math.cos(this.yaw);
    this.rx = Math.cos(this.yaw); this.rz = -Math.sin(this.yaw);
    this.unwrappedIdx = grid.unwrapped;
    this.sampleIdx = this.track.wrap(Math.floor(grid.unwrapped));
    this.frac = grid.unwrapped - Math.floor(grid.unwrapped);
    if (this.frac > 0.5) { this.sampleIdx = this.track.wrap(this.sampleIdx + 1); this.frac -= 1; }
    this.lateral = grid.lateral;
    this.offTrack = false; this.lapsCrossed = 0; this.maxLapIdx = 0; this.lapTimes = [];
    this.bestLap = Infinity; this.lastLap = Infinity; this.lapStart = 0;
    this.finished = false; this.finishTime = Infinity; this.finishOrder = 0;
    this.wheelAngle = 0; this.roll = 0; this.pitch = 0; this.accelLong = 0; this.prevVLong = 0;
    this.rpm = IDLE_RPM; this.gear = 1; this.gearDisplay = 'N'; this.shiftTimer = 0; this.lastGear = 1;
    this.wallImpact = 0; this.hitCooldown = 0; this.collisionCooldown = 0;
    this.wheelspin = 0; this.drifting = 0; this.launchT = 0;
    this.root.rotation.set(0, this.yaw, 0);
    this.root.visible = true;
  }

  resetToTrack() {
    const track = this.track;
    const lat = clamp(this.lateral * 0.4, -3.2, 3.2);
    const s = track.sampleAt(this.unwrappedIdx, lat);
    this.pos.set(s.x, s.y + 0.065, s.z);
    this.yaw = s.heading;
    this.vLong = 4.0; this.vLat = 0; this.yawRate = 0; this.steer = 0;
    this.fx = -Math.sin(this.yaw); this.fz = -Math.cos(this.yaw);
    this.rx = Math.cos(this.yaw); this.rz = -Math.sin(this.yaw);
    this.offTrack = false;
    this.sampleIdx = track.wrap(Math.round(this.unwrappedIdx));
    this.frac = 0;
  }

  /** Advance car physics by one fixed step. */
  step(dt, input, { gripMul = 1, speedMul = 1 } = {}) {
    const track = this.track;
    const throttle = clamp(input.throttle || 0, 0, 1);
    const brake = clamp(input.brake || 0, 0, 1);
    const handbrake = !!input.handbrake;
    const steerIn = clamp(input.steer || 0, -1, 1);
    this.throttle = throttle; this.brake = brake; this.handbrake = handbrake; this.steerInput = steerIn;

    const absV = Math.abs(this.vLong);
    // --- Steering -------------------------------------------------------------
    const maxSteer = lerp(STEER_LOW, STEER_HIGH, smoothstep(0, 72, absV));
    const steerTarget = steerIn * maxSteer;
    const steerRate = absV < 2 ? 6.5 : 9.5;
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * steerRate);

    // World velocity at start of step (old basis)
    let vx = this.fx * this.vLong + this.rx * this.vLat;
    let vz = this.fz * this.vLong + this.rz * this.vLat;

    // --- Yaw dynamics ---------------------------------------------------------
    const surfaceGrip = this.offTrack ? 0.62 : 1.0;
    const gripLimit = (handbrake ? 23.5 : MAX_LAT_GRIP) * surfaceGrip * gripMul;
    let omega = (this.vLong / WHEELBASE) * Math.tan(this.steer);
    const omegaMax = Math.min(1.75, gripLimit / Math.max(4.0, absV)) * (handbrake && absV > 5 ? 1.26 : 1.0);
    omega = clamp(omega, -omegaMax, omegaMax);
    const yawResp = absV < 0.5 ? 11 : (handbrake ? 8.2 : 10.2);
    this.yawRate += (omega - this.yawRate) * Math.min(1, dt * yawResp);
    if (absV < 0.4 && throttle < 0.05 && brake < 0.05) this.yawRate *= Math.exp(-dt * 12);
    this.yaw = wrapAngle(this.yaw + this.yawRate * dt);

    // New basis after rotation
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    const fx = -sy, fz = -cy, rx = cy, rz = -sy;
    let vLong = vx * fx + vz * fz;
    let vLat = vx * rx + vz * rz;

    // --- Longitudinal forces --------------------------------------------------
    let aLong = 0;
    const maxSp = MAX_SPEED * speedMul;
    const r = clamp(vLong / maxSp, 0, 1.2);
    const launchGrip = 0.86 + 0.14 * Math.min(1, absV / 9 + this.launchT * 0.6);
    if (throttle > 0 && vLong > -1.0) {
      let power = ACCEL * Math.max(0, 1.15 - 0.85 * Math.pow(r, 1.6) - 0.20 * Math.pow(r, 4));
      power *= (this.offTrack ? 0.55 : 1.0) * launchGrip * (0.94 + 0.06 * gripMul);
      aLong += power * throttle;
    }
    if (brake > 0) {
      if (vLong > 0.6) aLong -= BRAKE * brake;
      else if (throttle < 0.1) aLong -= 6.2 * brake * clamp(1 - (-vLong) / REVERSE_MAX, 0, 1);
    }
    if (throttle > 0 && vLong < -1.0) aLong += BRAKE * 0.65 * throttle;
    // aerodynamic + rolling drag
    aLong -= 0.00023 * vLong * Math.abs(vLong);
    aLong -= 0.045 * vLong;
    if (this.offTrack) aLong -= 0.42 * vLong;
    if (handbrake) aLong -= clamp(vLong * 1.8, -15, 15);
    vLong += aLong * dt;
    if (!throttle && !brake && Math.abs(vLong) < 0.35) vLong = 0;
    if (vLong < -REVERSE_MAX) vLong = -REVERSE_MAX;

    // --- Lateral grip ---------------------------------------------------------
    const grip = (handbrake ? 1.95 : 7.2) * surfaceGrip;
    vLat *= Math.exp(-grip * dt);
    vLat = clamp(vLat, -24, 24);

    // --- Integrate --------------------------------------------------------------
    let nvx = fx * vLong + rx * vLat;
    let nvz = fz * vLong + rz * vLat;
    this.pos.x += nvx * dt;
    this.pos.z += nvz * dt;

    // --- Track boundary & progression ------------------------------------------
    const near = track.nearest(this.pos.x, this.pos.z, this.sampleIdx, this._near || (this._near = {}));
    const delta = track.deltaIndex(this.sampleIdx, near.index);
    this.unwrappedIdx += delta + (near.frac - this.frac);
    this.sampleIdx = near.index; this.frac = near.frac;
    this.lateral = near.lat;

    let impact = 0;
    const limit = BARRIER_LIMIT;
    if (Math.abs(near.lat) > limit) {
      const sideSign = Math.sign(near.lat);
      const over = Math.abs(near.lat) - limit;
      this.pos.x -= near.sample.rx * sideSign * over;
      this.pos.z -= near.sample.rz * sideSign * over;
      // Note: shifting position laterally does not change projection along the track.
      this.lateral = sideSign * limit;
      const wnx = near.sample.rx * sideSign, wnz = near.sample.rz * sideSign;
      const vn = nvx * wnx + nvz * wnz;
      if (vn > 0) {
        impact = vn;
        nvx -= wnx * vn * 1.22;
        nvz -= wnz * vn * 1.22;
        nvx *= 0.9; nvz *= 0.9;
        // glance the car back along the barrier
        const targetYaw = near.sample.heading + (vLong < -0.6 ? Math.PI : 0);
        this.yaw += wrapAngle(targetYaw - this.yaw) * Math.min(0.55, 0.12 + impact * 0.035);
      }
    }
    if (impact > 0.4) {
      this.wallImpact = Math.max(this.wallImpact, impact);
    }

    // Re-project after any impact
    const sy2 = Math.sin(this.yaw), cy2 = Math.cos(this.yaw);
    this.fx = -sy2; this.fz = -cy2; this.rx = cy2; this.rz = -sy2;
    this.vLong = nvx * this.fx + nvz * this.fz;
    this.vLat = nvx * this.rx + nvz * this.rz;
    this.speed = Math.hypot(nvx, nvz);

    this.accelLong = (this.vLong - this.prevVLong) / Math.max(dt, 1e-4);
    this.prevVLong = this.vLong;

    const prevOff = this.offTrack;
    this.offTrack = Math.abs(this.lateral) > HALF_WIDTH + 0.12;
    this.onCurb = !this.offTrack && near.sample.curb === 1 && Math.abs(this.lateral) > HALF_WIDTH - 0.85;
    if (this.offTrack) this.offTrackTime += dt; else this.offTrackTime = Math.max(0, this.offTrackTime - dt * 3);

    // Road surface height
    const y0 = near.sample.y;
    this.pos.y = y0 + 0.065;

    // --- Slip / launch helpers --------------------------------------------------
    this.drifting = Math.min(1, Math.max(0, (Math.abs(vLat) - 2.6) / 6.5)) * clamp(this.speed / 14, 0, 1);
    this.wheelspin = clamp((throttle * 11.5 - Math.max(0, this.vLong)) / 11.5, 0, 1) * (this.vLong > -0.5 ? 1 : 0) * clamp(1.2 - absV / 22, 0, 1);
    if (throttle > 0.15 && absV < 10) this.launchT = Math.min(2.5, this.launchT + dt); else this.launchT = Math.max(0, this.launchT - dt * 2);
    this.hitCooldown = Math.max(0, this.hitCooldown - dt);
    this.collisionCooldown = Math.max(0, this.collisionCooldown - dt);

    this.updateEngine(dt, throttle, absV);
    this.visualUpdate(dt);
    return prevOff;
  }

  /** Compute gear, RPM and shift state. */
  updateEngine(dt, throttle, absV) {
    const kmh = Math.max(0, this.vLong * 3.6);
    let gear = 1;
    while (gear < 6 && kmh > GEAR_TOPS[gear]) gear++;
    // Downshift hysteresis
    if (gear < this.lastGear && kmh > GEAR_TOPS[gear] * 0.88) gear = this.lastGear;
    let low = gear === 1 ? 0 : GEAR_TOPS[gear - 1] * 0.70;
    let frac = clamp((kmh - low) / (GEAR_TOPS[gear] - low), 0, 1);
    let rpm;
    if (absV < 1.2) {
      rpm = IDLE_RPM + throttle * 5600 + this.wheelspin * 1800;
      this.gearDisplay = this.vLong < -0.4 ? 'R' : 'N';
    } else {
      rpm = IDLE_RPM + 700 + frac * (REDLINE - IDLE_RPM - 800);
      rpm += this.wheelspin * 2600;
      this.gearDisplay = this.vLong < -0.4 ? 'R' : String(gear);
    }
    if (gear !== this.lastGear) {
      this.shiftTimer = 0.22;
      this.lastGear = gear;
    }
    this.gear = gear;
    this.rpm += (clamp(rpm, IDLE_RPM, REDLINE + 80) - this.rpm) * Math.min(1, dt * 11);
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
  }

  applyImpulse(ix, iz) {
    this.vLong += ix * this.fx + iz * this.fz;
    this.vLat += ix * this.rx + iz * this.rz;
  }

  /** Update the visual model, wheels, body tilt & lamps. */
  visualUpdate(dt) {
    this.root.rotation.y = this.yaw;
    const v = this.visual;
    // Body roll and pitch
    const latG = this.vLong * this.yawRate;
    const targetRoll = clamp(-latG * 0.0052, -0.09, 0.09) * (this.handbrake ? 1.15 : 1);
    const targetPitch = clamp(this.accelLong * 0.0026, -0.048, 0.036);
    const k = Math.min(1, dt * 7.5);
    this.roll += (targetRoll - this.roll) * k;
    this.pitch += (targetPitch - this.pitch) * k;
    const offRumble = this.offTrack ? (Math.sin(performance.now() * 0.09) * 0.006 + Math.sin(performance.now() * 0.14) * 0.004) * clamp(this.speed / 25, 0, 1) : 0;
    v.tilt.rotation.z = this.roll;
    v.tilt.rotation.x = this.pitch;
    v.tilt.position.y = offRumble + (this.onCurb ? Math.sin(performance.now() * 0.075) * 0.012 * clamp(this.speed / 20, 0, 1) : 0);

    // Wheels
    const rearLock = this.handbrake && Math.abs(this.vLong) > 2 ? 0.15 : 1;
    this.wheelAngle -= (this.vLong / 0.335) * dt;
    if (this.wheelspin > 0.08) this.wheelAngle -= this.wheelspin * 18 * dt;
    for (const w of v.wheels) {
      if (w.isFront) w.steerPivot.rotation.y = this.steer * 0.98;
      w.spinPivot.rotation.x = this.wheelAngle * (w.isFront ? 1 : rearLock);
    }
    // Lamp glow responds to braking / throttle
    const glow = 1.0 + clamp(this.brake, 0, 1) * 2.2 + clamp(this.throttle, 0, 1) * 0.5;
    for (const m of v.lampMaterials) {
      const base = (m.name || '').toLowerCase() === 'gt_luz' ? 1.8 : 1.1;
      m.emissiveIntensity = base * glow;
    }
  }
}

// ---------------------------------------------------------------------------
// AI driver
// ---------------------------------------------------------------------------
const ZERO_INPUT = { throttle: 0, brake: 0, steer: 0, handbrake: false };

export class AIDriver {
  constructor(car, opts) {
    this.car = car;
    this.name = opts.name;
    this.skill = opts.skill;          // 0..1 overall pace
    this.topSpeed = opts.topSpeed;    // m/s
    this.aLat = opts.aLat;            // m/s^2 cornering budget
    this.lineBias = opts.lineBias || 0;
    this.reaction = opts.reaction ?? 0.25;
    this.avoid = 0; this.avoidTarget = 0;
    this.stuck = 0; this.recover = 0;
  }

  reset() {
    this.avoid = 0; this.avoidTarget = 0; this.stuck = 0; this.recover = 0;
  }

  update(dt, raceTime, player, cars, rubber = 1) {
    const car = this.car;
    const track = car.track;
    if (raceTime < this.reaction) return ZERO_INPUT;
    const speed = Math.max(0, car.vLong);
    const ds = track.ds;
    const look = clamp(10.5 + speed * 0.43, 11.5, 48);
    const targetIdxF = car.unwrappedIdx + look / ds;

    // --- Avoidance: find nearest car in our corridor --------------------------
    this.avoidTarget = 0;
    let closestAhead = 999;
    for (const o of cars) {
      if (o === car) continue;
      const ahead = (o.unwrappedIdx - car.unwrappedIdx) * ds;
      const latDiff = o.lateral - car.lateral;
      if (ahead > -1.5 && ahead < 30 && Math.abs(latDiff) < 3.5) {
        const closing = speed - o.vLong;
        if (ahead < 8 || closing > -1.5) {
          const side = latDiff > 0 ? -1 : 1; // pass on the freer side
          // prefer the side with more room to the track edge
          let roomNeg = o.lateral - (-HALF_WIDTH + 1.5);
          let roomPos = (HALF_WIDTH - 1.5) - o.lateral;
          let chosen = side;
          if (side < 0 && roomNeg < 2.2 && roomPos > roomNeg + 1) chosen = 1;
          if (side > 0 && roomPos < 2.2 && roomNeg > roomPos + 1) chosen = -1;
          const urgency = clamp(1 - Math.abs(ahead - 3) / 24, 0.3, 1);
          this.avoidTarget = chosen * (2.9 + urgency * 0.8);
          closestAhead = Math.min(closestAhead, ahead);
          if (Math.abs(latDiff) < 2.1 && ahead > -1 && ahead < 5) {
            this.avoidTarget = chosen * 3.7;
          }
        }
      }
    }
    const avoidRate = this.avoidTarget === 0 ? 2.0 : 3.2;
    this.avoid += (this.avoidTarget - this.avoid) * Math.min(1, dt * avoidRate);

    const tIdx = track.wrap(Math.round(targetIdxF));
    let targetLat = track.samples[tIdx].raceLine + this.lineBias + this.avoid;
    targetLat = clamp(targetLat, -(HALF_WIDTH - 1.35), HALF_WIDTH - 1.35);
    if (Math.abs(car.lateral) > HALF_WIDTH + 0.25) targetLat = clamp(targetLat * 0.5, -4, 4) - Math.sign(car.lateral) * 2.5;

    const tp = track.sampleAt(targetIdxF, targetLat);
    const dx = tp.x - car.pos.x, dz = tp.z - car.pos.z;
    const fwdDist = dx * car.fx + dz * car.fz;
    const rightDist = dx * car.rx + dz * car.rz;
    const alpha = Math.atan2(-rightDist, Math.max(4, fwdDist));
    const maxSteer = lerp(STEER_LOW, STEER_HIGH, smoothstep(0, 72, Math.abs(car.vLong)));
    let steer = clamp(alpha / (maxSteer * 0.9), -1, 1);

    // --- Target speed from curvature ahead -------------------------------------
    let vTarget = this.topSpeed * rubber;
    const brakeDecel = 18.5;
    const horizonMeters = clamp((speed * speed) / (2 * brakeDecel) + 45, 60, 190);
    const horizonSamples = Math.ceil(horizonMeters / ds);
    for (let k = 0; k <= horizonSamples; k++) {
      const idxA = track.wrap(Math.round(car.unwrappedIdx) + k);
      const s = track.samples[idxA];
      const c = Math.max(Math.abs(s.curvSmooth), 0.00072);
      const vC = Math.sqrt(this.aLat / c);
      const d = k * ds;
      const vAllowed = Math.sqrt(vC * vC + 2 * brakeDecel * d);
      if (vAllowed < vTarget) vTarget = vAllowed;
    }
    vTarget = Math.max(vTarget, 13);
    // If off track, prioritize rejoining gently
    if (car.offTrack) vTarget = Math.min(vTarget, 32);

    let throttle = 0, brake = 0;
    if (speed < vTarget - 0.8) {
      throttle = clamp(0.6 + (vTarget - speed) * 0.14, 0, 1);
    } else if (speed > vTarget + 1.1) {
      brake = clamp((speed - vTarget) / 7.5, 0.15, 1);
      throttle = 0;
    } else {
      throttle = 0.32;
    }

    // --- Recovery if stuck against a barrier -----------------------------------
    if (Math.abs(car.vLong) < 1.1) this.stuck += dt; else this.stuck = 0;
    if (this.stuck > 2.1) { this.recover = 0.95; this.stuck = 0; }
    if (this.recover > 0) {
      this.recover -= dt;
      return { throttle: 0, brake: 1, steer: -Math.sign(car.lateral || 1) * 0.75, handbrake: false };
    }
    if (Math.abs(car.lateral) > BARRIER_LIMIT - 0.2) steer += -Math.sign(car.lateral) * 0.35;

    return { throttle, brake, steer: clamp(steer, -1, 1), handbrake: false };
  }
}

// ---------------------------------------------------------------------------
// Car-to-car collisions (2D OBB approximation)
// ---------------------------------------------------------------------------
export function resolveCarCollisions(cars) {
  let anyPlayerHit = 0;
  let hitX = 0, hitY = 0, hitZ = 0;
  for (let i = 0; i < cars.length; i++) {
    for (let j = i + 1; j < cars.length; j++) {
      const a = cars[i], b = cars[j];
      const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
      if (Math.abs(dx) > 8 || Math.abs(dz) > 8) continue;
      // Project relative offset into A's frame
      const long = dx * a.fx + dz * a.fz;
      const lat = dx * a.rx + dz * a.rz;
      const halfLong = 2.32, halfWide = 0.98; // match the 4.62 m x 1.94 m supercar body
      if (Math.abs(long) < halfLong && Math.abs(lat) < halfWide) {
        const overlapLong = halfLong - Math.abs(long);
        const overlapLat = halfWide - Math.abs(lat);
        const signLong = long >= 0 ? 1 : -1; // B is ahead of A
        const signLat = lat >= 0 ? 1 : -1;
        let pushX = 0, pushZ = 0;
        let strength = 0;
        if (overlapLong < overlapLat) {
          // Separate along A's longitudinal axis
          const push = overlapLong * 0.5 + 0.02;
          pushX = a.fx * signLong * push; pushZ = a.fz * signLong * push;
          // A moves backward, B forward (towards separation)
          a.pos.x -= pushX; a.pos.z -= pushZ;
          b.pos.x += pushX; b.pos.z += pushZ;
          const rel = (a.vLong - b.vLong) * signLong; // closing speed if positive
          if (rel > 0) {
            // transfer momentum a little
            const imp = rel * 0.28;
            a.applyImpulse(-a.fx * signLong * imp, -a.fz * signLong * imp);
            b.applyImpulse(a.fx * signLong * imp * 0.9, a.fz * signLong * imp * 0.9);
            strength = rel;
          }
        } else {
          // Separate sideways
          const push = overlapLat * 0.5 + 0.02;
          pushX = a.rx * signLat * push; pushZ = a.rz * signLat * push;
          a.pos.x -= pushX; a.pos.z -= pushZ;
          b.pos.x += pushX; b.pos.z += pushZ;
          a.applyImpulse(-a.rx * signLat * 1.4, -a.rz * signLat * 1.4);
          b.applyImpulse(a.rx * signLat * 1.4, a.rz * signLat * 1.4);
          // a small yaw nudge
          a.yawRate -= signLat * 0.25; b.yawRate += signLat * 0.25;
          strength = 2.5;
        }
        a.collisionCooldown = 0.25; b.collisionCooldown = 0.25;
        if (strength > 2.0 && (a.isPlayer || b.isPlayer)) {
          anyPlayerHit = Math.max(anyPlayerHit, strength);
          hitX = (a.pos.x + b.pos.x) * 0.5; hitY = Math.max(a.pos.y, b.pos.y) + 0.55; hitZ = (a.pos.z + b.pos.z) * 0.5;
        }
      }
    }
  }
  return { strength: anyPlayerHit, x: hitX, y: hitY, z: hitZ };
}

// ---------------------------------------------------------------------------
// Driver roster & difficulty presets
// ---------------------------------------------------------------------------
export const AI_ROSTER = [
  { name: 'Luca Moretti', code: 'MOR', number: 7, livery: 'blu', pace: 1.0 },
  { name: 'Kenji Tanaka', code: 'TAN', number: 12, livery: 'giallo', pace: 0.975 },
  { name: 'Diego Reyes', code: 'REY', number: 21, livery: 'argento', pace: 0.95 },
  { name: 'Anton Lindqvist', code: 'LIN', number: 33, livery: 'verde', pace: 0.93 },
  { name: 'Sofia Dubois', code: 'DUB', number: 44, livery: 'viola', pace: 0.91 },
];

export const DIFFICULTY = {
  rookie: { label: 'Rookie', top: [67.5, 66.2], aLat: [13.5, 12.6], reaction: [0.42, 0.3], room: 0.05 },
  pro: { label: 'Pro', top: [73.8, 71.6], aLat: [15.0, 14.0], reaction: [0.3, 0.2], room: 0.03 },
  legend: { label: 'Legend', top: [78.4, 76.2], aLat: [16.1, 15.1], reaction: [0.22, 0.14], room: 0.012 },
};

/**
 * Build AI drivers for a grid. `gridSlots` maps AI roster index -> starting slot.
 */
export function createAIDrivers(cars, difficulty, gridSlots, player) {
  const preset = DIFFICULTY[difficulty] || DIFFICULTY.pro;
  const drivers = [];
  let aiIdx = 0;
  for (const car of cars) {
    if (car.isPlayer) continue;
    const roster = AI_ROSTER[aiIdx];
    const r = roster.pace; // 0.91..1.0
    const span = preset.top[0] - preset.top[1];
    const topSpeed = preset.top[1] + span * (r - 0.91) / 0.09;
    const aSpan = preset.aLat[0] - preset.aLat[1];
    const aLat = preset.aLat[1] + aSpan * (r - 0.91) / 0.09;
    const rSpan = preset.reaction[0] - preset.reaction[1];
    const reaction = preset.reaction[1] + rSpan * ((1 - r) / 0.09);
    const driver = new AIDriver(car, {
      name: roster.name, skill: r, topSpeed, aLat, reaction,
      lineBias: ((aiIdx % 3) - 1) * 0.45,
    });
    driver.gridSlot = gridSlots[aiIdx];
    driver.baseTop = topSpeed;
    driver.baseALat = aLat;
    drivers.push(driver);
    aiIdx++;
  }
  return drivers;
}
