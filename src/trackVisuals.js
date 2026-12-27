import * as THREE from 'three';
import {
  HALF_WIDTH, BARRIER_VISUAL, RUNOFF_WIDTH, TERRAIN,
} from './track.js';
import {
  makeCanvas, canvasTexture, makeAsphaltTextures, makeGravelTexture, makeCheckerTexture,
  makeGridSlotTexture, makeBannerSet, makeGantryBannerTexture, makePitSignTexture,
  makeRibbonBoardTexture, makeTallBannerTexture, rng,
} from './textures.js';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Build the asphalt ribbon along the track. latA < latB (negative = left).
 * Returns a mesh with UVs mapped so the texture spans the full width (u) and
 * repeats along the track (v = distance / vLen).
 */
function buildRibbon(track, latA, latB, yOff, vLen = 10, step = 1) {
  const N = track.N;
  const positions = [];
  const uvs = [];
  const indices = [];
  const count = Math.ceil(N / step);
  for (let k = 0; k < count; k++) {
    const s = track.samples[(k * step) % N];
    const a = typeof latA === 'function' ? latA(s, k) : latA;
    const b = typeof latB === 'function' ? latB(s, k) : latB;
    const y = s.y + (typeof yOff === 'function' ? yOff(s, k) : yOff);
    positions.push(s.x + s.rx * a, y, s.z + s.rz * a);
    positions.push(s.x + s.rx * b, y, s.z + s.rz * b);
    const v = (k * step * track.ds) / vLen;
    uvs.push(0, v, 1, v);
  }
  for (let k = 0; k < count; k++) {
    const n = (k + 1) % count;
    const a = k * 2, b = k * 2 + 1, c = n * 2, d = n * 2 + 1;
    // Upward-facing winding
    indices.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildCurbGeometry(track) {
  const N = track.N;
  const pos = [];
  const col = [];
  const idx = [];
  let v = 0;
  const red = new THREE.Color('#d9302b');
  const white = new THREE.Color('#f1ede3');
  const curbW = RUNOFF_WIDTH * 0.36;
  for (const side of [-1, 1]) {
    for (let i = 0; i < N; i++) {
      const s = track.samples[i];
      const n = track.samples[(i + 1) % N];
      if (!s.curb && !n.curb) continue;
      const c = Math.floor(i / 2) % 2 === 0 ? red : white;
      const lIn = side * HALF_WIDTH, lOut = side * (HALF_WIDTH + curbW);
      const yIn = s.y + 0.065, yOut = s.y + 0.135;
      const yIn2 = n.y + 0.065, yOut2 = n.y + 0.135;
      // 4 verts for this quad: inner-i, outer-i, inner-next, outer-next
      pos.push(
        s.x + s.rx * lIn, yIn, s.z + s.rz * lIn,
        s.x + s.rx * lOut, yOut, s.z + s.rz * lOut,
        n.x + n.rx * lIn, yIn2, n.z + n.rz * lIn,
        n.x + n.rx * lOut, yOut2, n.z + n.rz * lOut,
      );
      for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b);
      const b = v;
      // pick winding so the face points upward regardless of side
      if (side < 0) idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      else idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
      v += 4;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function buildRailRibbon(track, lat, y0, y1, step = 1) {
  const N = track.N;
  const pos = [];
  const uvs = [];
  const idx = [];
  const count = Math.ceil(N / step);
  for (let k = 0; k < count; k++) {
    const s = track.samples[(k * step) % N];
    const x = s.x + s.rx * lat, z = s.z + s.rz * lat;
    pos.push(x, s.y + y0, z, x, s.y + y1, z);
    const u = (k * step * track.ds) / 4;
    uvs.push(u, 0, u, 1);
  }
  for (let k = 0; k < count; k++) {
    const n = (k + 1) % count;
    const a = k * 2, b = k * 2 + 1, c = n * 2, d = n * 2 + 1;
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function alignToSample(obj, s, yOffset = 0) {
  obj.position.set(s.x, s.y + yOffset, s.z);
  obj.rotation.y = s.heading;
}

function makeTrussBeam(length, height, depth, mat) {
  // Simple box truss: 4 chords + diagonal braces
  const g = new THREE.Group();
  const chord = new THREE.BoxGeometry(0.07, 0.07, length);
  const positions = [
    [-depth / 2, height / 2, 0], [depth / 2, height / 2, 0],
    [-depth / 2, -height / 2, 0], [depth / 2, -height / 2, 0],
  ];
  for (const [x, y] of positions) {
    const m = new THREE.Mesh(chord, mat);
    m.position.set(x, y, 0);
    g.add(m);
  }
  const diagLen = Math.hypot(height, length / 10);
  const diag = new THREE.BoxGeometry(0.045, diagLen, 0.045);
  for (let side = 0; side < 2; side++) {
    const x = side === 0 ? -depth / 2 : depth / 2;
    for (let k = 0; k < 10; k++) {
      const m = new THREE.Mesh(diag, mat);
      m.position.set(x, 0, -length / 2 + (k + 0.5) * (length / 10));
      m.rotation.x = (k % 2 === 0 ? 1 : -1) * Math.atan2(height, length / 10);
      g.add(m);
    }
  }
  return g;
}

export function buildTrackVisuals(scene, track) {
  const group = new THREE.Group();
  group.name = 'track';
  scene.add(group);

  const asphalt = makeAsphaltTextures();
  const gravelMap = makeGravelTexture();
  const checkerMap = makeCheckerTexture();
  const gridMap = makeGridSlotTexture();
  const rand = rng(519);

  // ---- Asphalt -------------------------------------------------------------
  const roadMat = new THREE.MeshStandardMaterial({
    map: asphalt.map,
    bumpMap: asphalt.bump,
    bumpScale: 0.022,
    roughness: 0.83,
    metalness: 0.06,
    color: 0xf2f2f2,
    side: THREE.DoubleSide,
  });
  const roadGeo = buildRibbon(track, -HALF_WIDTH, HALF_WIDTH, 0.06, 9);
  const road = new THREE.Mesh(roadGeo, roadMat);
  road.receiveShadow = true;
  road.name = 'road';
  group.add(road);

  // ---- Gravel / run-off -----------------------------------------------------
  const gravelMat = new THREE.MeshStandardMaterial({
    map: gravelMap, color: 0xc8bca6, roughness: 0.96, metalness: 0.0, side: THREE.DoubleSide,
  });
  const gravelW = BARRIER_VISUAL + 0.9 - HALF_WIDTH;
  const shoulderL = new THREE.Mesh(buildRibbon(track, -HALF_WIDTH - gravelW, -HALF_WIDTH, 0.035, 3.2), gravelMat);
  const shoulderR = new THREE.Mesh(buildRibbon(track, HALF_WIDTH, HALF_WIDTH + gravelW, 0.035, 3.2), gravelMat);
  shoulderL.receiveShadow = shoulderR.receiveShadow = true;
  group.add(shoulderL, shoulderR);

  // ---- White edge lines ------------------------------------------------------
  const lineMat = new THREE.MeshStandardMaterial({
    color: 0xf4f1e8, roughness: 0.55, metalness: 0.0, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  for (const side of [-1, 1]) {
    const a = side * (HALF_WIDTH - 0.30);
    const b = side * (HALF_WIDTH - 0.08);
    const geo = buildRibbon(track, Math.min(a, b), Math.max(a, b), 0.083, 6);
    const line = new THREE.Mesh(geo, lineMat);
    line.receiveShadow = true;
    group.add(line);
  }

  // ---- Curbs -----------------------------------------------------------------
  const curbMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.62, metalness: 0.02, side: THREE.DoubleSide,
  });
  const curbs = new THREE.Mesh(buildCurbGeometry(track), curbMat);
  curbs.receiveShadow = true;
  group.add(curbs);

  // ---- Start / finish line & grid boxes --------------------------------------
  const startTex = checkerMap;
  const lineGeo = new THREE.PlaneGeometry(HALF_WIDTH * 2 - 0.5, 2.5);
  lineGeo.rotateX(-Math.PI / 2);
  const startLineMat = new THREE.MeshStandardMaterial({
    map: startTex, roughness: 0.6, metalness: 0.0,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  });
  const startLine = new THREE.Mesh(lineGeo, startLineMat);
  const s0 = track.samples[2];
  alignToSample(startLine, s0, 0.094);
  group.add(startLine);

  // small grid boxes
  const gridMat = new THREE.MeshBasicMaterial({
    map: gridMap, transparent: true, opacity: 0.9, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const gridGeo = new THREE.PlaneGeometry(3.1, 6.2);
  gridGeo.rotateX(-Math.PI / 2);
  for (let k = 0; k < 6; k++) {
    const g = track.gridSlot(k);
    const mesh = new THREE.Mesh(gridGeo, gridMat);
    // plane's local -Z = heading forward; the bracket arms should face forward
    const s = track.samples[g.sampleIdx];
    mesh.position.set(
      s.x + s.rx * g.lateral, s.y + 0.089, s.z + s.rz * g.lateral,
    );
    mesh.rotation.y = s.heading;
    group.add(mesh);
  }

  // ---- Barriers: concrete base + double Armco rail + posts -------------------
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x9da0a2, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide,
  });
  const railMat = new THREE.MeshStandardMaterial({
    color: 0xcdd3d9, roughness: 0.34, metalness: 0.82, side: THREE.DoubleSide,
    envMapIntensity: 1.3,
  });
  const postGeo = new THREE.BoxGeometry(0.11, 0.98, 0.13);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x4a4e55, roughness: 0.55, metalness: 0.7 });
  const postCount = Math.ceil(track.N / 3) * 2;
  const posts = new THREE.InstancedMesh(postGeo, postMat, postCount);
  const dummy = new THREE.Object3D();
  let pi = 0;
  for (const side of [-1, 1]) {
    const lat = side * BARRIER_VISUAL;
    const base = new THREE.Mesh(buildRailRibbon(track, lat, -0.25, 0.26, 2), concreteMat);
    base.receiveShadow = true;
    group.add(base);
    group.add(new THREE.Mesh(buildRailRibbon(track, lat - side * 0.06, 0.34, 0.55, 1), railMat));
    group.add(new THREE.Mesh(buildRailRibbon(track, lat - side * 0.06, 0.63, 0.85, 1), railMat));
    for (let i = 0; i < track.N; i += 3) {
      const s = track.samples[i];
      dummy.position.set(s.x + s.rx * lat + side * s.rx * 0.13, s.y + 0.48, s.z + s.rz * lat + side * s.rz * 0.13);
      dummy.rotation.set(0, s.heading, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      posts.setMatrixAt(pi++, dummy.matrix);
    }
  }
  posts.count = pi;
  posts.instanceMatrix.needsUpdate = true;
  group.add(posts);

  // ---- Trackside advertising boards ------------------------------------------
  const bannerSet = makeBannerSet();
  const bannerMats = bannerSet.map((b, i) => new THREE.MeshBasicMaterial({
    map: b.map, side: THREE.DoubleSide, toneMapped: true, fog: true, color: new THREE.Color(0xd8d8d8),
  }));
  const boardGeo = new THREE.PlaneGeometry(8.9, 1.08);
  const boardCount = 22;
  for (let k = 0; k < boardCount; k++) {
    const idx = 24 + k * 40;
    if (idx > track.N - 22) break;
    const s = track.samples[idx % track.N];
    // Mostly face the ocean side where the TV cameras look best
    const side = k % 4 === 3 ? -1 : 1;
    const mat = bannerMats[(k * 3 + (k % 2)) % bannerMats.length];
    const board = new THREE.Mesh(boardGeo, mat);
    board.position.set(
      s.x + s.rx * side * (BARRIER_VISUAL + 0.22),
      s.y + 0.47,
      s.z + s.rz * side * (BARRIER_VISUAL + 0.22),
    );
    const across = Math.atan2(-s.tz, s.tx);
    board.rotation.y = side < 0 ? across : across + Math.PI;
    group.add(board);
  }
  // Corner towers with vertical APEX banners (oversized landmark boards)
  const tallBannerGeo = new THREE.PlaneGeometry(3.3, 5.4);
  const tallMaps = [
    makeTallBannerTexture('APEX', 'RIVIERA', '#11141b', '#f5f1e6', '#ff5a1f'),
    makeTallBannerTexture('VELOCE', 'CORSIA', '#e9a11a', '#12141a', '#12141a'),
    makeTallBannerTexture('AURORA', 'ENERGIA', '#113a48', '#f5f1e6', '#ffb23e'),
    makeTallBannerTexture('NITRO', 'RACING', '#8c1e1e', '#fff1dd', '#ffb23e'),
  ];
  const tallIdx = [95, 255, 420, 600, 742, 835];
  tallIdx.forEach((idx, k) => {
    const s = track.samples[idx];
    const side = k % 2 === 0 ? 1 : -1;
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      map: tallMaps[k % tallMaps.length], roughness: 0.6, metalness: 0.05, side: THREE.DoubleSide,
      emissive: 0xffffff, emissiveMap: tallMaps[k % tallMaps.length], emissiveIntensity: 0.18,
    });
    const plane = new THREE.Mesh(tallBannerGeo, mat);
    plane.position.y = 3.2;
    g.add(plane);
    // frame + legs
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.5, metalness: 0.7 });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(3.5, 5.65, 0.16), frameMat);
    frame.position.set(0, 3.2, -0.1);
    g.add(frame);
    for (const lx of [-1.35, 1.35]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.6, 0.14), frameMat);
      leg.position.set(lx, 1.2, -0.12);
      g.add(leg);
    }
    const lat = side * (BARRIER_VISUAL + 2.2);
    g.position.set(s.x + s.rx * lat, s.y - 0.3, s.z + s.rz * lat);
    const across = Math.atan2(-s.tz, s.tx);
    g.rotation.y = side < 0 ? across : across + Math.PI;
    group.add(g);
  });

  // ---- Floodlight masts --------------------------------------------------------
  const poleGeo = new THREE.CylinderGeometry(0.07, 0.11, 7.2, 6);
  const armGeo = new THREE.BoxGeometry(2.6, 0.08, 0.08);
  const bulbGeo = new THREE.SphereGeometry(0.17, 10, 8);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x5f656d, roughness: 0.5, metalness: 0.75 });
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xfff2d8, emissive: 0xffc47a, emissiveIntensity: 2.2, roughness: 0.3,
  });
  const lampIndices = [];
  for (let i = 48; i < track.N - 20; i += 58) lampIndices.push(i);
  const poles = new THREE.InstancedMesh(poleGeo, poleMat, lampIndices.length);
  const arms = new THREE.InstancedMesh(armGeo, poleMat, lampIndices.length);
  const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, lampIndices.length);
  lampIndices.forEach((idx, k) => {
    const s = track.samples[idx];
    const side = k % 2 === 0 ? 1 : -1;
    const lat = side * (BARRIER_VISUAL + 1.8);
    const px = s.x + s.rx * lat, pz = s.z + s.rz * lat, py = s.y;
    const c = Math.cos(s.heading), sn = Math.sin(s.heading);
    dummy.rotation.set(0, s.heading, 0);
    dummy.scale.set(1, 1, 1);
    dummy.position.set(px, py + 3.6, pz);
    dummy.updateMatrix(); poles.setMatrixAt(k, dummy.matrix);
    const armLat = lat - side * 1.25;
    dummy.position.set(px - s.rx * side * 1.25, py + 7.15, pz - s.rz * side * 1.25);
    dummy.updateMatrix(); arms.setMatrixAt(k, dummy.matrix);
    dummy.position.set(px - s.rx * side * 2.35, py + 7.0, pz - s.rz * side * 2.35);
    dummy.updateMatrix(); bulbs.setMatrixAt(k, dummy.matrix);
    void c; void sn;
  });
  group.add(poles, arms, bulbs);

  // ---- Start / finish gantry ----------------------------------------------------
  const gantry = new THREE.Group();
  gantry.name = 'gantry';
  const sG = track.samples[0];
  gantry.position.set(sG.x, sG.y, sG.z);
  gantry.rotation.y = sG.heading;
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x171b22, roughness: 0.42, metalness: 0.78 });
  const trussMat = new THREE.MeshStandardMaterial({ color: 0x252b35, roughness: 0.45, metalness: 0.7 });
  const pillarX = HALF_WIDTH + 3.7;
  for (const px of [-pillarX, pillarX]) {
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.62, 7.1, 0.62), darkMetal);
    pillar.position.set(px, 3.35, 0);
    pillar.castShadow = true;
    gantry.add(pillar);
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.35, 1.1), concreteMat);
    base.position.set(px, 0.12, 0);
    gantry.add(base);
    const tower = makeTrussBeam(6.9, 0.68, 0.68, trussMat);
    tower.rotation.x = Math.PI / 2;
    tower.position.set(px, 3.45, 0);
    gantry.add(tower);
  }
  const topBeam = makeTrussBeam((pillarX + 0.5) * 2, 0.85, 0.85, trussMat);
  topBeam.rotation.y = Math.PI / 2;
  topBeam.position.set(0, 6.25, 0);
  gantry.add(topBeam);
  // Banner planes (front + back)
  const gantryMap = makeGantryBannerTexture();
  const gantryMat = new THREE.MeshStandardMaterial({
    map: gantryMap, roughness: 0.5, metalness: 0.1,
    emissive: 0xffffff, emissiveMap: gantryMap, emissiveIntensity: 0.32,
  });
  const gantryGeo = new THREE.PlaneGeometry(13.6, 1.33);
  const front = new THREE.Mesh(gantryGeo, gantryMat);
  front.position.set(0, 6.0, 0.47);
  gantry.add(front);
  const back = new THREE.Mesh(gantryGeo, gantryMat);
  back.position.set(0, 6.0, -0.47);
  back.rotation.y = Math.PI;
  gantry.add(back);

  // Start lights: 5 lamps facing both directions, plus a countdown housing
  const lightMats = [];
  const lightGeo = new THREE.SphereGeometry(0.2, 16, 12);
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 1.5;
    const mat = new THREE.MeshStandardMaterial({
      color: 0x260b0b, emissive: 0xff1408, emissiveIntensity: 0.0, roughness: 0.25, metalness: 0.1,
    });
    lightMats.push(mat);
    for (const zSide of [1, -1]) {
      const lamp = new THREE.Mesh(lightGeo, mat);
      lamp.position.set(x, 4.65, zSide * 0.46);
      gantry.add(lamp);
      const hood = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.18, 16), darkMetal);
      hood.rotation.x = Math.PI / 2;
      hood.position.set(x, 4.65, zSide * 0.36);
      gantry.add(hood);
    }
  }
  const lightBar = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.86, 0.34), darkMetal);
  lightBar.position.set(0, 4.65, 0);
  gantry.add(lightBar);
  group.add(gantry);

  const setStartLights = (count, mode = 'off') => {
    lightMats.forEach((mat, i) => {
      if (mode === 'green') {
        mat.color.setHex(0x0a2612);
        mat.emissive.setHex(0x21ff6a);
        mat.emissiveIntensity = i < count ? 7.5 : 0.02;
      } else if (mode === 'off') {
        mat.color.setHex(0x260b0b);
        mat.emissive.setHex(0xff1408);
        mat.emissiveIntensity = 0.0;
      } else {
        mat.color.setHex(0x2a0909);
        mat.emissive.setHex(0xff170b);
        mat.emissiveIntensity = i < count ? 8.0 : 0.0;
      }
    });
  };

  return {
    group,
    setStartLights,
    materials: { asphalt, roadMat, railMat },
  };
}
