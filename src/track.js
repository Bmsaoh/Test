import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Riviera Coast Circuit — master track definition
// ---------------------------------------------------------------------------
export const SAMPLE_COUNT = 900;
export const HALF_WIDTH = 6.6;
export const BARRIER_OFFSET = 2.9;             // visual guardrail distance from edge
export const BARRIER_VISUAL = HALF_WIDTH + BARRIER_OFFSET;
export const BARRIER_LIMIT = HALF_WIDTH + BARRIER_OFFSET - 0.95; // car centre stops at the guardrail
export const RUNOFF_WIDTH = 3.0;

// Control points [x, z, elevation]. Counter-clockwise loop hugging a coastal mountain.
const CONTROL_POINTS = [
  [-60, 520, 8.0],
  [70, 520, 8.0],
  [190, 520, 8.0],
  [310, 500, 9.5],
  [420, 440, 11.5],
  [490, 340, 14.0],
  [535, 220, 16.0],
  [545, 90, 18.0],
  [590, -30, 19.5],
  [560, -160, 21.0],
  [470, -260, 22.0],
  [360, -330, 23.0],
  [250, -420, 22.0],
  [130, -500, 20.0],
  [0, -555, 18.0],
  [-130, -545, 16.5],
  [-245, -475, 15.0],
  [-330, -370, 13.5],
  [-420, -265, 12.5],
  [-465, -140, 11.5],
  [-505, -10, 10.5],
  [-535, 115, 9.5],
  [-510, 245, 8.8],
  [-430, 350, 8.4],
  [-320, 430, 8.2],
  [-200, 490, 8.1],
  [-130, 515, 8.0],
];

const wrap = (i, n) => ((i % n) + n) % n;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const _v = new THREE.Vector3();

export class Track {
  constructor() {
    const curve = new THREE.CatmullRomCurve3(
      CONTROL_POINTS.map(([x, z, y]) => new THREE.Vector3(x, y, z)),
      true,
      'centripetal',
    );
    curve.arcLengthDivisions = 1600;
    this.curve = curve;
    this.length = curve.getLength();
    this.N = SAMPLE_COUNT;
    this.ds = this.length / this.N;
    this.rawPoints = curve.getSpacedPoints(this.N);
    this.samples = [];

    const raw = this.rawPoints;
    for (let i = 0; i < this.N; i++) {
      const p = raw[i];
      const prev = raw[wrap(i - 1, this.N)];
      const next = raw[wrap(i + 1, this.N)];
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const rx = -tz;
      const rz = tx;
      const heading = Math.atan2(-tx, -tz);
      this.samples.push({
        i,
        x: p.x,
        y: p.y,
        z: p.z,
        tx,
        tz,
        rx,
        rz,
        heading,
        dist: i * this.ds,
        curv: 0,
        curvSmooth: 0,
        raceLine: 0,
        curb: 0,
      });
    }

    // Curvature (positive = left-hand turn in our yaw convention)
    for (let i = 0; i < this.N; i++) {
      const a = this.samples[wrap(i - 1, this.N)];
      const b = this.samples[i];
      const c = this.samples[wrap(i + 1, this.N)];
      let dh = c.heading - b.heading;
      if (dh > Math.PI) dh -= Math.PI * 2;
      if (dh < -Math.PI) dh += Math.PI * 2;
      b.curv = dh / this.ds;
    }
    // Smooth curvature with a wide Gaussian-ish window for racing line & AI
    const smoothCurv = new Float32Array(this.N);
    const radius = 11;
    for (let i = 0; i < this.N; i++) {
      let sum = 0;
      let wsum = 0;
      for (let k = -radius; k <= radius; k++) {
        const w = 1 - Math.abs(k) / (radius + 1);
        sum += this.samples[wrap(i + k, this.N)].curv * w;
        wsum += w;
      }
      smoothCurv[i] = sum / wsum;
    }
    for (let i = 0; i < this.N; i++) {
      this.samples[i].curvSmooth = smoothCurv[i];
      // Apex hugging racing line: apexes sit toward the inside of the bend
      const line = clamp(-smoothCurv[i] * 310, -3.15, 3.15);
      this.samples[i].raceLine = line;
      this.samples[i].curb = Math.abs(smoothCurv[i]) > 0.0032 ? 1 : 0;
    }

    // Bounding box for minimap
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const s of this.samples) {
      minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z); maxZ = Math.max(maxZ, s.z);
    }
    this.bounds = { minX, maxX, minZ, maxZ };
    this.start = this.samples[0];
  }

  wrap(i) { return wrap(i, this.N); }

  /** Interpolated track position + heading at a floating sample index. */
  sampleAt(index, lateral = 0, out = {}) {
    const i0 = Math.floor(index);
    const f = index - i0;
    const a = this.samples[wrap(i0, this.N)];
    const b = this.samples[wrap(i0 + 1, this.N)];
    const rx = a.rx + (b.rx - a.rx) * f;
    const rz = a.rz + (b.rz - a.rz) * f;
    const tx = a.tx + (b.tx - a.tx) * f;
    const tz = a.tz + (b.tz - a.tz) * f;
    const yaw = a.heading + this.#angleDelta(a.heading, b.heading) * f;
    out.x = a.x + (b.x - a.x) * f + rx * lateral;
    out.y = a.y + (b.y - a.y) * f;
    out.z = a.z + (b.z - a.z) * f + rz * lateral;
    out.tx = tx; out.tz = tz; out.rx = rx; out.rz = rz;
    out.heading = yaw;
    return out;
  }

  posAt(index, lateral = 0, target = new THREE.Vector3()) {
    const i0 = Math.floor(index);
    const f = index - i0;
    const a = this.samples[wrap(i0, this.N)];
    const b = this.samples[wrap(i0 + 1, this.N)];
    const rx = a.rx + (b.rx - a.rx) * f;
    const rz = a.rz + (b.rz - a.rz) * f;
    target.set(
      a.x + (b.x - a.x) * f + rx * lateral,
      a.y + (b.y - a.y) * f,
      a.z + (b.z - a.z) * f + rz * lateral,
    );
    return target;
  }

  #angleDelta(a, b) {
    let d = b - a;
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  /**
   * Nearest sample to a world x/z position. If hint is supplied the search is
   * restricted to a window around it, which is much faster during gameplay.
   * Returns lateral offset (+ = right/outside), nearest index and fractional
   * projection along the tangent.
   */
  nearest(x, z, hint = -1, out = {}) {
    let best = -1;
    let bestD = Infinity;
    const N = this.N;
    if (hint >= 0) {
      const range = 26;
      for (let k = -range; k <= range; k++) {
        const i = wrap(hint + k, N);
        const s = this.samples[i];
        const dx = x - s.x, dz = z - s.z;
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
      // If we somehow jumped far (teleport/crash), fall back to global search
      if (bestD > 140 * 140) hint = -1;
    }
    if (hint < 0) {
      bestD = Infinity;
      for (let i = 0; i < N; i++) {
        const s = this.samples[i];
        const dx = x - s.x, dz = z - s.z;
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    const s = this.samples[best];
    const dx = x - s.x, dz = z - s.z;
    const along = dx * s.tx + dz * s.tz;
    const lat = dx * s.rx + dz * s.rz;
    out.index = best;
    out.lat = lat;
    out.frac = clamp(along / this.ds, -0.5, 0.5);
    out.dist2 = bestD;
    out.sample = s;
    return out;
  }

  /** Index of a distance along the lap (metres from start line). */
  indexAtDistance(meters) {
    return meters / this.ds;
  }

  /** Signed shortest index delta between two indices. */
  deltaIndex(from, to) {
    const N = this.N;
    let d = to - from;
    if (d > N / 2) d -= N;
    if (d < -N / 2) d += N;
    return d;
  }

  /**
   * Grid slot info. Slots are numbered 0..(count-1) from pole backwards.
   * Player grid slot defaults to index 3 (P4).
   */
  gridSlot(slot, poleSetback = 25, gap = 7.8) {
    const meters = poleSetback + slot * gap;
    const indexFloat = this.N - meters / this.ds;
    const sampleIdx = wrap(Math.floor(indexFloat), this.N);
    const frac = indexFloat - Math.floor(indexFloat);
    const idx = wrap(sampleIdx + frac, 0) >= this.N ? 0 : sampleIdx;
    const unwrapped = indexFloat;
    const s = this.samples[wrap(Math.round(indexFloat), this.N)];
    const lateral = slot % 2 === 0 ? -2.25 : 2.25;
    return { slot, unwrapped, sampleIdx: wrap(Math.round(indexFloat), this.N), lateral, heading: s.heading };
  }
}

// --- Terrain helpers shared by track visuals and the world builder ---------
export const TERRAIN = {
  inner: [9.75, 11.2, 13.2, 15.8, 19.2, 23.5, 29, 36, 45, 57, 72, 90, 112, 138],
  outer: [9.75, 11.2, 13.2, 15.8, 19.2, 23.5, 29, 36, 45, 57, 72, 90, 112, 138, 170, 205],
};

// Simple deterministic value noise for the mountain
function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
export function fbm(x, z, oct = 4) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let o = 0; o < oct; o++) {
    sum += vnoise(x * freq, z * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

export function baseMountainHeight(x, z) {
  const r = Math.hypot(x, z);
  let h = 172 * Math.exp(-(r / 430) * (r / 430)) - 3;
  const ridge = (fbm(x * 0.0042 + 2.1, z * 0.0042 - 1.3, 4) - 0.48) * 42;
  const detail = (fbm(x * 0.017 - 4.0, z * 0.017 + 7.0, 3) - 0.5) * 9;
  h += (ridge + detail) * smoothstep(80, 380, r);
  return h;
}

/** Terrain height relative to a sample & lateral offset.  */
export function terrainHeightFor(elevation, baseH, lateral, jitter = 0) {
  if (lateral >= 0) {
    // Ocean side: a wild cliff dropping to the sea
    const t = smoothstep(11.2, 104, lateral);
    const cliff = elevation - 0.25 - (elevation + 6.5) * Math.pow(t, 0.82);
    const bumps = jitter * smoothstep(11.2, 32, lateral) * 2.4;
    return Math.max(-7.5, cliff + bumps);
  }
  const d = -lateral;
  const t = smoothstep(10.2, 138, d);
  const target = baseH;
  return elevation - 0.12 + (target - elevation + 0.12) * t + jitter * t * 3.2;
}
