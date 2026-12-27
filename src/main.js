import * as THREE from 'three';
import { Track, HALF_WIDTH } from './track.js';
import { buildTrackVisuals } from './trackVisuals.js';
import { createWorld } from './world.js';
import {
  loadCarAssets, Car, AIDriver, Effects, AI_ROSTER, LIVERIES, DIFFICULTY,
  createAIDrivers, resolveCarCollisions,
} from './car.js';
import { GameAudio } from './audio.js';
import { formatTime } from './textures.js';

// ---------------------------------------------------------------------------
// Constants & tiny helpers
// ---------------------------------------------------------------------------
const FIXED_DT = 1 / 120;
const MAX_STEPS = 10;
const COUNTDOWN_TIMES = [0.55, 1.15, 1.75, 2.35, 2.95];
const STORE_KEY = 'apexgp.save.v1';
const DEBUG = { autopilot: false };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtLap = (t) => (t == null || !isFinite(t) ? '--:--.---' : formatTime(t));
const nextFrame = () => new Promise((resolve) => {
  let done = false;
  const fin = () => { if (!done) { done = true; resolve(); } };
  requestAnimationFrame(() => requestAnimationFrame(fin));
  setTimeout(fin, 140);
});

// ---------------------------------------------------------------------------
// Saved settings
// ---------------------------------------------------------------------------
let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { saved = {}; }
const settings = {
  difficulty: ['rookie', 'pro', 'legend'].includes(saved.difficulty) ? saved.difficulty : 'pro',
  laps: [2, 3, 5].includes(saved.laps) ? saved.laps : 3,
  livery: LIVERIES[saved.livery] ? saved.livery : 'rosso',
  muted: !!saved.muted,
};
let personalBest = typeof saved.bestLap === 'number' && isFinite(saved.bestLap) ? saved.bestLap : null;
let cameraIdx = [0, 1, 2].includes(saved.camera) ? saved.camera : 0;

function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      difficulty: settings.difficulty, laps: settings.laps, livery: settings.livery,
      muted: settings.muted, camera: cameraIdx, bestLap: personalBest,
    }));
  } catch { /* storage unavailable — keep going */ }
}

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------
const ui = {
  loading: $('loading'), loadFill: $('loadFill'), loadPct: $('loadPct'), loadStatus: $('loadStatus'),
  menu: $('menu'), btnStart: $('btnStart'), segDifficulty: $('segDifficulty'), segLaps: $('segLaps'),
  difficultyNote: $('difficultyNote'), swatches: $('swatches'), liveryName: $('liveryName'),
  menuBest: $('menuBest'), menuMeta: $('menuMeta'),
  hud: $('hud'), posNum: $('posNum'), posTotal: $('posTotal'), lapNum: $('lapNum'), lapTotal: $('lapTotal'),
  tower: $('tower'), raceTime: $('raceTime'), curLapTime: $('curLapTime'), lastLapTime: $('lastLapTime'),
  bestLapTime: $('bestLapTime'), minimap: $('minimap'), startLights: $('startLights'), banner: $('banner'),
  bannerTitle: $('bannerTitle'), bannerSub: $('bannerSub'), wrongWay: $('wrongWay'),
  btnCam: $('btnCam'), camLabel: $('camLabel'), btnSound: $('btnSound'), soundLabel: $('soundLabel'),
  btnPause: $('btnPause'), chipMeta: $('chipMeta'), slipSep: $('slipSep'), slipChip: $('slipChip'),
  speedNum: $('speedNum'), speedArc: $('speedArc'), rpmArc: $('rpmArc'), speedoTicks: $('speedoTicks'),
  gearNum: $('gearNum'), thrBar: $('thrBar'), brkBar: $('brkBar'), toast: $('toast'), flash: $('flash'),
  touch: $('touch'), pause: $('pause'), btnResume: $('btnResume'), btnRestart: $('btnRestart'), btnQuit: $('btnQuit'),
  pauseSub: $('pauseSub'), results: $('results'), resPos: $('resPos'), resTitle: $('resTitle'), resSub: $('resSub'),
  resTime: $('resTime'), resBest: $('resBest'), resFastest: $('resFastest'), resTable: $('resTable'),
  btnAgain: $('btnAgain'), btnChange: $('btnChange'), fatal: $('fatal'),
};
const startLightEls = Array.from(ui.startLights.querySelectorAll('i'));

// ---------------------------------------------------------------------------
// Global state
// ---------------------------------------------------------------------------
let renderer, scene, camera, track, world, trackVisuals, assets, effects, audio;
let player = null;
let cars = [];
let drivers = [];
const driverByCar = new Map();
let coolDownDriver = null;
let debugDriver = null;
let ready = false;
let software = false;
let hasTouch = false;
let lastT = 0;
let acc = 0;
let menuTime = 0;
let worldTime = 0;
let fps = 60;
let gpuName = '';

const CAMERA_MODES = [
  { id: 'chase', label: 'CHASE', fov: 60 },
  { id: 'close', label: 'CLOSE', fov: 65 },
  { id: 'hood', label: 'HOOD', fov: 70 },
];

const race = {
  state: 'loading', prevState: null,
  countdownT: 0, lightsOn: 0, holdTime: 0.8,
  raceTime: 0, finishNext: 1,
  lightsHideT: 0,
  bannerT: 0, toastT: 0, flash: 0,
  wrongWayT: 0, wrongWayWarnT: 0, wrongWay: false,
  collisionCd: 0, smokeAcc: 0, slip: 0, lastGearSeen: 'N',
  fastest: null, playerFinished: false,
  resultsDelay: 0, resultsShown: false, resultsRefreshT: 0,
};

const camRig = {
  pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 60,
  roll: 0, shake: 0, snap: false,
};
const _desPos = new THREE.Vector3();
const _desLook = new THREE.Vector3();
const _menuPos = new THREE.Vector3();
const _menuLook = new THREE.Vector3();

// ---------------------------------------------------------------------------
// UI construction
// ---------------------------------------------------------------------------
function buildSpeedoTicks() {
  const NS = 'http://www.w3.org/2000/svg';
  const cx = 130, cy = 124, a0 = 140, a1 = 400;
  for (let v = 0; v <= 300; v += 20) {
    const a = ((a0 + (v / 300) * (a1 - a0)) * Math.PI) / 180;
    const major = v % 60 === 0;
    const r1 = 86, r2 = major ? 77 : 81;
    const line = document.createElementNS(NS, 'line');
    line.setAttribute('x1', (cx + Math.cos(a) * r1).toFixed(2));
    line.setAttribute('y1', (cy + Math.sin(a) * r1).toFixed(2));
    line.setAttribute('x2', (cx + Math.cos(a) * r2).toFixed(2));
    line.setAttribute('y2', (cy + Math.sin(a) * r2).toFixed(2));
    line.setAttribute('stroke', major ? 'rgba(245,241,230,.58)' : 'rgba(245,241,230,.22)');
    line.setAttribute('stroke-width', major ? '2.4' : '1.4');
    line.setAttribute('stroke-linecap', 'round');
    ui.speedoTicks.appendChild(line);
    if (v % 60 === 0) {
      const rr = 61;
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', (cx + Math.cos(a) * rr).toFixed(2));
      t.setAttribute('y', (cy + Math.sin(a) * rr + 4.5).toFixed(2));
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('fill', 'rgba(245,241,230,.5)');
      t.setAttribute('font-family', "'Barlow Condensed', 'Arial Narrow', sans-serif");
      t.setAttribute('font-size', '13');
      t.setAttribute('font-weight', '600');
      t.textContent = String(v);
      ui.speedoTicks.appendChild(t);
    }
  }
}

const DIFFICULTY_NOTES = {
  rookie: 'Relaxed rivals — learn the flowing coastal sweepers.',
  pro: 'Balanced grid — wheel-to-wheel racing.',
  legend: 'Maximum attack — no mistakes, no mercy.',
};

function buildSwatches() {
  ui.swatches.innerHTML = '';
  for (const [key, liv] of Object.entries(LIVERIES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.livery = key;
    b.setAttribute('aria-label', `${liv.label} livery`);
    b.title = liv.label;
    b.style.background = `radial-gradient(circle at 34% 28%, rgba(255,255,255,.6), rgba(255,255,255,0) 44%), ${liv.css}`;
    b.addEventListener('click', () => {
      if (settings.livery === key) return;
      settings.livery = key;
      persist();
      updateMenuUI();
      if (race.state === 'menu' && ready) buildCars();
      clickSound();
    });
    ui.swatches.appendChild(b);
  }
}

function updateMenuUI() {
  for (const b of ui.segDifficulty.querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.value === settings.difficulty);
    b.setAttribute('aria-pressed', String(b.dataset.value === settings.difficulty));
  }
  for (const b of ui.segLaps.querySelectorAll('button')) {
    b.classList.toggle('active', Number(b.dataset.value) === settings.laps);
    b.setAttribute('aria-pressed', String(Number(b.dataset.value) === settings.laps));
  }
  for (const b of ui.swatches.querySelectorAll('.swatch')) {
    const on = b.dataset.livery === settings.livery;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
  ui.difficultyNote.textContent = DIFFICULTY_NOTES[settings.difficulty];
  ui.liveryName.textContent = LIVERIES[settings.livery].label;
  ui.menuBest.textContent = fmtLap(personalBest);
  if (track) ui.menuMeta.textContent = `${(track.length / 1000).toFixed(2)} km circuit · 6 cars · sunset`;
  const label = CAMERA_MODES[cameraIdx % CAMERA_MODES.length].label;
  ui.camLabel.textContent = label;
  ui.soundLabel.textContent = settings.muted ? 'MUTED' : 'SOUND';
  ui.btnSound.classList.toggle('muted', settings.muted);
  ui.chipMeta.textContent = `${settings.laps} Laps · ${DIFFICULTY[settings.difficulty].label}`;
}

function clickSound() {
  try { if (audio && audio.ready) audio.tone('click'); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Minimap
// ---------------------------------------------------------------------------
let mmPath = null;
let mmMap = (x, z) => [x, z];
let mmStart = [0, 0, 0, 0];
let mmCtx = null;

function buildMinimap() {
  const W = ui.minimap.width, H = ui.minimap.height;
  mmCtx = ui.minimap.getContext('2d');
  const padX = 52, padY = 40;
  const b = track.bounds;
  const scale = Math.min((W - padX * 2) / (b.maxX - b.minX), (H - padY * 2) / (b.maxZ - b.minZ));
  const offX = (W - (b.maxX - b.minX) * scale) / 2 - b.minX * scale;
  const offY = (H - (b.maxZ - b.minZ) * scale) / 2 - b.minZ * scale;
  mmMap = (x, z) => [x * scale + offX, z * scale + offY];
  const p = new Path2D();
  track.samples.forEach((s, i) => {
    const [px, py] = mmMap(s.x, s.z);
    if (i === 0) p.moveTo(px, py); else p.lineTo(px, py);
  });
  p.closePath();
  mmPath = p;
  const s0 = track.samples[0];
  const w = HALF_WIDTH + 1.4;
  const a = mmMap(s0.x - s0.rx * w, s0.z - s0.rz * w);
  const c = mmMap(s0.x + s0.rx * w, s0.z + s0.rz * w);
  mmStart = [a[0], a[1], c[0], c[1]];
}

function drawMinimap(order) {
  if (!mmCtx || !mmPath) return;
  if (window.innerWidth <= 720) return;
  const ctx = mmCtx;
  const W = ui.minimap.width, H = ui.minimap.height;
  ctx.clearRect(0, 0, W, H);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(4, 7, 12, 0.62)';
  ctx.lineWidth = 32;
  ctx.stroke(mmPath);
  ctx.strokeStyle = 'rgba(245, 241, 230, 0.16)';
  ctx.lineWidth = 25;
  ctx.stroke(mmPath);
  ctx.strokeStyle = 'rgba(245, 241, 230, 0.92)';
  ctx.lineWidth = 11;
  ctx.stroke(mmPath);
  ctx.setLineDash([2, 17]);
  ctx.strokeStyle = 'rgba(10, 14, 22, 0.58)';
  ctx.lineWidth = 3.2;
  ctx.stroke(mmPath);
  ctx.setLineDash([]);
  // start / finish bar
  ctx.strokeStyle = '#ffb23e';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(mmStart[0], mmStart[1]);
  ctx.lineTo(mmStart[2], mmStart[3]);
  ctx.stroke();
  // AI markers
  for (const c of order) {
    if (c === player) continue;
    const [x, y] = mmMap(c.pos.x, c.pos.z);
    ctx.beginPath(); ctx.arc(x, y, 11.5, 0, Math.PI * 2); ctx.fillStyle = 'rgba(6, 10, 16, 0.88)'; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, 8.2, 0, Math.PI * 2); ctx.fillStyle = (LIVERIES[c.livery] || {}).css || '#fff'; ctx.fill();
  }
  // player marker
  const [px, py] = mmMap(player.pos.x, player.pos.z);
  ctx.beginPath(); ctx.arc(px, py, 23, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255, 100, 40, 0.24)'; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 15, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 11, 0, Math.PI * 2); ctx.fillStyle = '#ff5a1f'; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 4.4, 0, Math.PI * 2); ctx.fillStyle = '#fff5ea'; ctx.fill();
}

// ---------------------------------------------------------------------------
// Audio bootstrap
// ---------------------------------------------------------------------------
function ensureAudio() {
  try {
    audio.init();
    audio.setMuted(settings.muted);
    if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume().catch(() => {});
    return true;
  } catch (err) {
    console.warn('Audio unavailable', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Cars
// ---------------------------------------------------------------------------
function disposeCars() {
  for (const c of cars) scene.remove(c.root);
  cars = [];
  drivers = [];
  driverByCar.clear();
  player = null;
  coolDownDriver = null;
  debugDriver = null;
  hudCache.towerSig = '';
  hudCache.pos = '';
  hudCache.lap = '';
}

function buildCars() {
  disposeCars();
  const aiSlots = [0, 1, 2, 4, 5];
  AI_ROSTER.forEach((r, i) => {
    const grid = track.gridSlot(aiSlots[i]);
    const car = new Car({
      id: `ai${i}`, name: r.name, code: r.code, number: r.number, livery: r.livery,
      scene, assets, blobTexture: world.softShadowTex, track, grid,
    });
    car.lapsDone = 0;
    cars.push(car);
  });
  const pgrid = track.gridSlot(3);
  player = new Car({
    id: 'player', name: 'You', code: 'YOU', number: 1, livery: settings.livery, isPlayer: true,
    scene, assets, blobTexture: world.softShadowTex, track, grid: pgrid,
  });
  player.lapsDone = 0;
  cars.push(player);

  drivers = createAIDrivers(cars, settings.difficulty, aiSlots, player);
  for (const d of drivers) driverByCar.set(d.car, d);

  coolDownDriver = new AIDriver(player, { name: 'Cool down', skill: 1, topSpeed: 24, aLat: 8.0, reaction: 0, lineBias: 0 });
  debugDriver = new AIDriver(player, { name: 'Autopilot', skill: 1, topSpeed: 70, aLat: 14.0, reaction: 0, lineBias: 0 });
  race.slip = 0;
  race.lastGearSeen = 'N';
}

function standings() {
  return cars.slice().sort((a, b) => {
    if (a.finished && b.finished) return a.finishOrder - b.finishOrder;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.unwrappedIdx - a.unwrappedIdx;
  });
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
const keys = new Set();
const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
  'KeyR', 'KeyC', 'KeyP', 'KeyM', 'Escape', 'Enter', 'NumpadEnter',
]);
const touchState = { left: false, right: false, throttle: false, brake: false, handbrake: false };
const padState = { connected: false, steer: 0, throttle: 0, brake: 0, handbrake: false };
const input = { steerSmooth: 0 };

function enableTouch() {
  if (hasTouch) return;
  hasTouch = true;
  document.body.classList.add('has-touch');
}

function bindTouchControls() {
  const btns = Array.from(document.querySelectorAll('.tc-btn'));
  for (const btn of btns) {
    const ctl = btn.dataset.ctl;
    const set = (on) => { touchState[ctl] = on; btn.classList.toggle('active', on); };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      set(true);
    });
    const off = (e) => { if (e) e.preventDefault(); set(false); };
    btn.addEventListener('pointerup', off);
    btn.addEventListener('pointercancel', off);
    btn.addEventListener('lostpointercapture', () => set(false));
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}

function clearInputs() {
  keys.clear();
  input.steerSmooth = 0;
  for (const k of Object.keys(touchState)) touchState[k] = false;
  for (const b of document.querySelectorAll('.tc-btn.active')) b.classList.remove('active');
}

function readPlayerInput(dt) {
  const wantLeft = keys.has('KeyA') || keys.has('ArrowLeft') || touchState.left;
  const wantRight = keys.has('KeyD') || keys.has('ArrowRight') || touchState.right;
  let steerTarget = (wantLeft ? 1 : 0) - (wantRight ? 1 : 0); // + = left (matches yaw convention)
  let throttle = (keys.has('KeyW') || keys.has('ArrowUp') || touchState.throttle) ? 1 : 0;
  let brake = (keys.has('KeyS') || keys.has('ArrowDown') || touchState.brake) ? 1 : 0;
  let handbrake = keys.has('Space') || touchState.handbrake;
  if (padState.connected) {
    if (Math.abs(padState.steer) > 0.02) steerTarget = padState.steer;
    throttle = Math.max(throttle, padState.throttle);
    brake = Math.max(brake, padState.brake);
    handbrake = handbrake || padState.handbrake;
  }
  // Progressive steering so quick keyboard taps are smooth at speed
  const reversing = Math.sign(steerTarget) !== Math.sign(input.steerSmooth) || steerTarget === 0;
  const rate = reversing ? 11.5 : 7.8;
  const delta = steerTarget - input.steerSmooth;
  const maxStep = rate * dt;
  input.steerSmooth += Math.abs(delta) <= maxStep ? delta : Math.sign(delta) * maxStep;
  return { throttle, brake, steer: input.steerSmooth, handbrake };
}

function pollGamepad() {
  let pad = null;
  try {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected) { pad = p; break; }
  } catch { pad = null; }
  if (!pad) { padState.connected = false; padState.steer = 0; padState.throttle = 0; padState.brake = 0; padState.handbrake = false; return; }
  padState.connected = true;
  const ax = pad.axes[0] || 0;
  const mag = Math.abs(ax) > 0.1 ? Math.pow((Math.abs(ax) - 0.1) / 0.9, 1.35) : 0;
  padState.steer = -Math.sign(ax) * mag; // stick right (+) => steer right (negative)
  padState.throttle = pad.buttons[7] ? pad.buttons[7].value : 0;
  padState.brake = pad.buttons[6] ? pad.buttons[6].value : 0;
  padState.handbrake = !!(pad.buttons[0] && pad.buttons[0].pressed);
}

// ---------------------------------------------------------------------------
// Race state transitions
// ---------------------------------------------------------------------------
function hideBanner() {
  race.bannerT = 0;
  ui.banner.classList.remove('show');
}

function showBanner(title, sub, cls = '', duration = 2.2) {
  ui.banner.className = `banner ${cls}`;
  ui.bannerTitle.textContent = title;
  ui.bannerSub.textContent = sub || '';
  ui.bannerSub.style.display = sub ? '' : 'none';
  void ui.banner.offsetWidth;
  ui.banner.classList.add('show');
  race.bannerT = duration;
}

function showToast(text, duration = 1.4) {
  ui.toast.textContent = text;
  ui.toast.classList.add('show');
  race.toastT = duration;
}

function setDomLights(count, mode) {
  ui.startLights.classList.toggle('green', mode === 'green');
  startLightEls.forEach((el, i) => el.classList.toggle('on', i < count));
}

function updateCameraLabel() {
  const mode = CAMERA_MODES[cameraIdx % CAMERA_MODES.length];
  ui.camLabel.textContent = mode.label;
}

function cycleCamera() {
  cameraIdx = (cameraIdx + 1) % CAMERA_MODES.length;
  persist();
  updateCameraLabel();
  showToast(`Camera · ${CAMERA_MODES[cameraIdx].label}`);
  clickSound();
}

function toggleMute() {
  settings.muted = !settings.muted;
  persist();
  if (audio.ready) audio.setMuted(settings.muted);
  ui.soundLabel.textContent = settings.muted ? 'MUTED' : 'SOUND';
  ui.btnSound.classList.toggle('muted', settings.muted);
  showToast(settings.muted ? 'Sound off' : 'Sound on');
  if (!settings.muted) clickSound();
}

function startRace() {
  if (!ready) return;
  ensureAudio();
  audio.setEngineActive(true);
  audio.setAmbient(0.42, 0.3);

  ui.menu.classList.add('hidden');
  ui.results.classList.add('hidden');
  ui.pause.classList.add('hidden');
  ui.hud.classList.remove('hidden');
  hideBanner();
  ui.toast.classList.remove('show');
  ui.wrongWay.classList.remove('show');

  buildCars();
  updateMenuUI();

  race.state = 'countdown';
  race.prevState = null;
  race.countdownT = 0;
  race.lightsOn = 0;
  race.holdTime = 0.65 + Math.random() * 0.85;
  race.raceTime = 0;
  race.finishNext = 1;
  race.lightsHideT = 0;
  race.flash = 0;
  race.wrongWayT = 0;
  race.wrongWayWarnT = 0;
  race.wrongWay = false;
  race.collisionCd = 0;
  race.smokeAcc = 0;
  race.slip = 0;
  race.lastGearSeen = 'N';
  race.fastest = null;
  race.playerFinished = false;
  race.resultsDelay = 0;
  race.resultsShown = false;
  race.resultsRefreshT = 0;

  clearInputs();
  camRig.pos.copy(camera.position);
  camRig.look.copy(camRig.menuLook || _menuLook);
  camRig.fov = camera.fov;
  camRig.roll = 0;
  camRig.shake = 0;
  camRig.snap = false;
  acc = 0;

  trackVisuals.setStartLights(0, 'red');
  setDomLights(0, 'red');
  ui.startLights.classList.add('show');
  ui.lapTotal.textContent = String(settings.laps);
  ui.posTotal.textContent = String(cars.length);
  ui.lastLapTime.textContent = '--:--.---';
  ui.bestLapTime.textContent = '--:--.---';
  ui.chipMeta.textContent = `${settings.laps} Laps · ${DIFFICULTY[settings.difficulty].label}`;
  hudCache.slip = null;
  hudCache.curT = '';
  hudCache.lastT = '';

  void ui.hud.offsetWidth;
}

function goRace() {
  race.state = 'racing';
  race.raceTime = 0;
  race.finishNext = 1;
  for (const c of cars) {
    c.unwrappedIdx -= track.N;
    c.lapsDone = 0;
    c.lapsCrossed = 0;
    c.lapStart = 0;
    c.lapTimes = [];
    c.lastLap = Infinity;
    c.bestLap = Infinity;
    c.finished = false;
    c.finishTime = Infinity;
    c.finishOrder = 0;
  }
  race.lightsHideT = 1.45;
  trackVisuals.setStartLights(5, 'green');
  setDomLights(5, 'green');
  audio.tone('go');
  showBanner('GO!', '', 'go', 1.05);
  race.lastGearSeen = player.gearDisplay;
}

function onPlayerLap(l, lapTime, isBestOfRace, isFinal = false) {
  const laps = settings.laps;
  const personal = personalBest == null || lapTime < personalBest - 1e-6;
  if (personal) {
    personalBest = lapTime;
    persist();
    ui.menuBest.textContent = fmtLap(personalBest);
  }
  let sub = fmtLap(lapTime);
  let cls = '';
  if (personal && isBestOfRace) { sub += ' · Fastest lap · Personal best'; cls = 'fastest personal'; }
  else if (personal) { sub += ' · Personal best'; cls = 'personal'; }
  else if (isBestOfRace) { sub += ' · Fastest lap'; cls = 'fastest'; }
  const finalUpcoming = l === laps - 1;
  if (!isFinal && l < laps) {
    showBanner(finalUpcoming ? 'Final Lap' : `Lap ${l} Complete`, sub, cls, 2.8);
  }
  audio.tone(personal ? 'best' : 'lap');
}

function finishCar(car) {
  if (car.finished) return;
  car.finished = true;
  car.finishTime = race.raceTime;
  car.finishOrder = race.finishNext++;
  if (car.isPlayer) finishPlayer(car);
}

function finishPlayer(car) {
  race.state = 'finished';
  race.playerFinished = true;
  race.resultsDelay = 1.0;
  race.resultsShown = false;
  race.resultsRefreshT = 0.4;
  race.lightsHideT = 0;
  trackVisuals.setStartLights(0, 'off');
  ui.startLights.classList.remove('show');
  ui.wrongWay.classList.remove('show');
  audio.tone('finish');
  showBanner('Finish', car.finishOrder === 1 ? 'Victory at Riviera' : `P${car.finishOrder} · Chequered flag`, 'finish', 1.5);
  clearInputs();
  race.slip = 0;
}

function showResults() {
  race.resultsShown = true;
  hideBanner();
  renderResults();
  ui.results.classList.remove('hidden');
  ui.touch.classList.add('hidden');
}

function renderResults() {
  const order = standings();
  const pos = player.finishOrder;
  ui.resPos.textContent = `P${pos}`;
  ui.resPos.classList.toggle('p1', pos === 1);
  ui.resTitle.textContent = pos === 1 ? 'Victory at Riviera' : pos === 2 ? 'So close — P2!' : pos === 3 ? 'On the podium!' : `Finished P${pos}`;
  ui.resSub.textContent = `${DIFFICULTY[settings.difficulty].label} difficulty · ${settings.laps} lap${settings.laps > 1 ? 's' : ''} · 6 cars · Riviera Coast Circuit`;
  ui.resTime.textContent = fmtLap(player.finishTime);
  ui.resBest.textContent = fmtLap(player.bestLap);
  ui.resFastest.textContent = race.fastest ? fmtLap(race.fastest.time) : '--:--.---';

  let html = '<div class="res-row head"><span>Pos</span><span></span><span>Driver</span><span class="r-best" style="text-align:right">Best lap</span><span class="r-time" style="text-align:right">Time</span></div>';
  order.forEach((c, i) => {
    const liv = LIVERIES[c.livery] || { css: '#fff' };
    const isFL = race.fastest && race.fastest.car === c && Math.abs(race.fastest.time - c.bestLap) < 1e-6;
    const bestStr = fmtLap(c.bestLap);
    let timeStr;
    if (c.finished) {
      timeStr = fmtLap(c.finishTime) + (i === 0 ? '<small>Winner</small>' : '');
    } else {
      timeStr = `<small>On track · L${Math.min(settings.laps, c.lapsDone + 1)}</small>`;
    }
    html += `<div class="res-row${c.isPlayer ? ' player' : ''}">
      <span class="r-pos">${i + 1}</span>
      <span class="r-chip" style="background:${liv.css}"></span>
      <span class="r-name"><span class="r-num">#${c.number}</span><b>${esc(c.name)}</b><span class="r-code">${esc(c.code)}</span></span>
      <span class="r-best${isFL ? ' fl' : ''}">${bestStr}</span>
      <span class="r-time">${timeStr}</span>
    </div>`;
  });
  ui.resTable.innerHTML = html;
}

function enterMenu(rebuild = true) {
  race.state = 'menu';
  race.prevState = null;
  ui.menu.classList.remove('hidden');
  ui.hud.classList.add('hidden');
  ui.results.classList.add('hidden');
  ui.pause.classList.add('hidden');
  ui.touch.classList.add('hidden');
  ui.startLights.classList.remove('show');
  ui.wrongWay.classList.remove('show');
  ui.flash.style.opacity = '0';
  hideBanner();
  clearInputs();
  if (trackVisuals) trackVisuals.setStartLights(0, 'off');
  if (rebuild && ready) buildCars();
  updateMenuUI();
  if (audio && audio.ready) {
    audio.setEngineActive(false);
    audio.setAmbient(0.4, 0.4);
  }
  acc = 0;
}

function pauseRace() {
  if (race.state !== 'racing' && race.state !== 'countdown') return;
  race.prevState = race.state;
  race.state = 'paused';
  ui.pause.classList.remove('hidden');
  ui.touch.classList.add('hidden');
  clearInputs();
  if (audio.ready) audio.setEngineActive(false);
}

function resumeRace() {
  if (race.state !== 'paused') return;
  race.state = race.prevState || 'racing';
  race.prevState = null;
  ui.pause.classList.add('hidden');
  clearInputs();
  if (audio.ready) audio.setEngineActive(true);
  lastT = performance.now();
  acc = 0;
}

function respawnPlayer() {
  if (race.state !== 'racing' || !player) return;
  player.resetToTrack();
  race.slip = 0;
  race.wrongWayT = 0;
  race.wrongWay = false;
  camRig.snap = true;
  showToast('Car reset to track');
}

function pulseHaptic(ms) {
  if (!hasTouch) return;
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------
function decayUi(dt) {
  if (race.bannerT > 0) {
    race.bannerT -= dt;
    if (race.bannerT <= 0) ui.banner.classList.remove('show');
  }
  if (race.toastT > 0) {
    race.toastT -= dt;
    if (race.toastT <= 0) ui.toast.classList.remove('show');
  }
  if (race.flash > 0) race.flash = Math.max(0, race.flash - dt * 2.4);
}

function simulate(dt) {
  decayUi(dt);
  if (race.state === 'countdown') { stepCountdown(dt); return; }
  if (race.state === 'racing' || race.state === 'finished') {
    stepRace(dt);
    if (race.state === 'finished' && !race.resultsShown) {
      race.resultsDelay -= dt;
      if (race.resultsDelay <= 0) showResults();
    }
    if (race.resultsShown) {
      race.resultsRefreshT -= dt;
      if (race.resultsRefreshT <= 0) { race.resultsRefreshT = 0.5; renderResults(); }
    }
  }
}

function stepCountdown(dt) {
  race.countdownT += dt;
  let on = 0;
  while (on < COUNTDOWN_TIMES.length && race.countdownT >= COUNTDOWN_TIMES[on]) on++;
  if (on !== race.lightsOn) {
    race.lightsOn = on;
    trackVisuals.setStartLights(on, 'red');
    setDomLights(on, 'red');
    audio.tone('light');
  }
  const rev = (keys.has('KeyW') || keys.has('ArrowUp') || touchState.throttle || padState.throttle > 0.2) ? 1 : 0;
  input.steerSmooth += (0 - input.steerSmooth) * Math.min(1, dt * 8);
  player.throttle = rev;
  player.brake = 0;
  player.updateEngine(dt, rev, 0);
  player.visualUpdate(dt);
  if (on >= COUNTDOWN_TIMES.length && race.countdownT >= COUNTDOWN_TIMES[COUNTDOWN_TIMES.length - 1] + race.holdTime) {
    goRace();
  }
}

function stepRace(dt) {
  race.raceTime += dt;
  if (race.lightsHideT > 0) {
    race.lightsHideT -= dt;
    if (race.lightsHideT <= 0) {
      trackVisuals.setStartLights(0, 'off');
      ui.startLights.classList.remove('show');
    }
  }
  if (race.collisionCd > 0) race.collisionCd = Math.max(0, race.collisionCd - dt);

  // ---- Player -----------------------------------------------------------------
  const cooling = race.state === 'finished' || player.finished;
  if (cooling) {
    player.step(dt, coolDownDriver.update(dt, race.raceTime, player, cars, 1), { speedMul: 1 });
  } else if (DEBUG.autopilot) {
    player.step(dt, debugDriver.update(dt, race.raceTime, player, cars, 0.985), { speedMul: 1 });
  } else {
    let slipTarget = 0;
    for (const o of cars) {
      if (o === player) continue;
      const ahead = (o.unwrappedIdx - player.unwrappedIdx) * track.ds;
      if (ahead > 3 && ahead < 26 && Math.abs(o.lateral - player.lateral) < 2.3) { slipTarget = 1; break; }
    }
    race.slip += (slipTarget - race.slip) * Math.min(1, dt * 2.2);
    player.step(dt, readPlayerInput(dt), { speedMul: 1 + race.slip * 0.035 });
  }

  // ---- AI ---------------------------------------------------------------------
  for (const c of cars) {
    if (c === player) continue;
    const d = driverByCar.get(c);
    if (!d) continue;
    let rubber = 1;
    if (!player.finished && race.state !== 'finished') {
      const gap = player.raceDist - c.raceDist; // + => player ahead, AI chases a little harder
      rubber = 1 + clamp(gap / 260, -1, 1) * 0.045;
    }
    c.step(dt, d.update(dt, race.raceTime, player, cars, rubber), { speedMul: 1 });
  }

  // ---- Wall impacts -----------------------------------------------------------
  if (player.wallImpact > 2.2) {
    const strength = player.wallImpact;
    const sgn = Math.sign(player.lateral) || 1;
    effects.wallSparks(
      player.pos.x + player.rx * sgn * 1.05, player.pos.y + 0.1, player.pos.z + player.rz * sgn * 1.05,
      -player.rx * sgn, -player.rz * sgn, strength,
    );
    audio.collision(strength * 0.85);
    camRig.shake = Math.min(1.3, camRig.shake + Math.min(0.7, strength * 0.035));
    race.flash = Math.min(1, race.flash + strength * 0.035);
    pulseHaptic(30 + Math.min(50, strength * 4));
  }
  for (const c of cars) c.wallImpact = 0;

  // ---- Car-to-car collisions --------------------------------------------------
  const hit = resolveCarCollisions(cars);
  if (hit.strength > 2.2 && race.collisionCd <= 0) {
    race.collisionCd = 0.3;
    effects.wallSparks(hit.x, hit.y - 0.4, hit.z, 0, 0, hit.strength * 0.75);
    audio.collision(hit.strength * 0.55);
    camRig.shake = Math.min(1.3, camRig.shake + Math.min(0.5, hit.strength * 0.03));
    pulseHaptic(25);
  }

  // ---- Tyre smoke / gravel dust ------------------------------------------------
  const smokeI = Math.max(player.drifting, player.wheelspin * 0.65, (player.handbrake && player.speed > 7) ? 0.6 : 0);
  if (player.offTrack && player.speed > 6) {
    race.smokeAcc += Math.min(dt, 0.05) * (14 + player.speed * 0.5);
    let spawned = 0;
    while (race.smokeAcc >= 1 && spawned < 3) {
      effects.tireSmoke(player, 0.32 + clamp(player.speed / 55, 0, 0.5), dt, true);
      race.smokeAcc -= 1; spawned++;
    }
  } else if (smokeI > 0.2 && player.speed > 5) {
    race.smokeAcc += Math.min(dt, 0.05) * (9 + smokeI * 34);
    let spawned = 0;
    while (race.smokeAcc >= 1 && spawned < 3) {
      effects.tireSmoke(player, smokeI, dt, false);
      race.smokeAcc -= 1; spawned++;
    }
  } else {
    race.smokeAcc = 0;
  }
  if (race.smokeAcc > 2) race.smokeAcc = 2;

  // ---- Exhaust backfire on upshift ------------------------------------------------
  if (player.gearDisplay !== race.lastGearSeen) {
    const prev = parseInt(race.lastGearSeen, 10);
    const cur = parseInt(player.gearDisplay, 10);
    if (!Number.isNaN(prev) && !Number.isNaN(cur) && cur > prev && player.throttle > 0.35) {
      effects.backfire(player);
      audio.backfire();
    }
    race.lastGearSeen = player.gearDisplay;
  }

  // ---- Lap counting & finishing ---------------------------------------------------
  for (const c of cars) {
    const completed = Math.max(0, Math.floor((c.unwrappedIdx + 1e-4) / track.N));
    if (completed > c.lapsDone) {
      for (let l = c.lapsDone + 1; l <= completed; l++) {
        const lapTime = Math.max(0.001, race.raceTime - c.lapStart);
        c.lapStart = race.raceTime;
        c.lapTimes.push(lapTime);
        c.lastLap = lapTime;
        const isBestOfRace = !c.bestLap || lapTime < c.bestLap;
        if (lapTime < c.bestLap) c.bestLap = lapTime;
        if (!race.fastest || lapTime < race.fastest.time) race.fastest = { time: lapTime, car: c };
        if (c.isPlayer && !c.finished) onPlayerLap(l, lapTime, isBestOfRace, l >= settings.laps);
      }
      c.lapsDone = completed;
      c.lapsCrossed = completed;
      if (c.lapsDone >= settings.laps && !c.finished) finishCar(c);
    }
  }

  // ---- Wrong-way detection ---------------------------------------------------------
  const s = track.samples[player.sampleIdx];
  const along = player.fx * s.tx + player.fz * s.tz;
  if (race.state === 'racing' && along < -0.3 && player.speed > 4) race.wrongWayT += dt;
  else race.wrongWayT = Math.max(0, race.wrongWayT - dt * 2.5);
  race.wrongWay = race.wrongWayT > 1.0;
  if (race.wrongWay) {
    race.wrongWayWarnT -= dt;
    if (race.wrongWayWarnT <= 0) { race.wrongWayWarnT = 1.6; audio.tone('warn'); }
  } else {
    race.wrongWayWarnT = 0;
  }
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
function computeChasePose(car, mode, outPos, outLook) {
  const sf = clamp(car.speed / 79.5, 0, 1);
  // Velocity direction: used to counter the smoothing lag of the follow camera
  // so the car keeps the same framing at 60 km/h and at 280 km/h.
  let vdx = 0, vdz = 0;
  if (car.speed > 0.5) {
    const vx = car.fx * car.vLong + car.rx * car.vLat;
    const vz = car.fz * car.vLong + car.rz * car.vLat;
    const il = 1 / Math.max(0.001, Math.hypot(vx, vz));
    vdx = vx * il; vdz = vz * il;
  }
  if (mode.id === 'hood') {
    // Just above the bonnet, ahead of the windscreen so the interior never
    // blocks the view, looking gently down the road.
    const leadP = car.speed / 20, leadL = car.speed / 22;
    outPos.set(
      car.pos.x + car.fx * 1.95 + vdx * leadP,
      car.pos.y + 1.0,
      car.pos.z + car.fz * 1.95 + vdz * leadP,
    );
    outLook.set(
      car.pos.x + car.fx * 36 + vdx * leadL,
      car.pos.y + 0.85,
      car.pos.z + car.fz * 36 + vdz * leadL,
    );
    return mode.fov + sf * 9;
  }
  let fx = car.fx, fz = car.fz;
  if (car.speed > 5) {
    const k = 0.3;
    fx = fx * (1 - k) + vdx * k;
    fz = fz * (1 - k) + vdz * k;
    const l = Math.hypot(fx, fz) || 1;
    fx /= l; fz /= l;
  }
  let dist, height, ahead, lookH;
  if (mode.id === 'close') {
    dist = 6.3 + sf * 1.5; height = 2.15 + sf * 0.25; ahead = 5.6 + sf * 5.5; lookH = 1.0;
  } else {
    dist = 8.7 + sf * 2.3; height = 2.85 + sf * 0.4; ahead = 6.6 + sf * 5.5; lookH = 1.12;
  }
  const leadP = car.speed / 6.0, leadL = car.speed / 9.0;
  outPos.set(
    car.pos.x - fx * dist + vdx * leadP,
    car.pos.y + height,
    car.pos.z - fz * dist + vdz * leadP,
  );
  outLook.set(
    car.pos.x + fx * ahead + vdx * leadL,
    car.pos.y + lookH,
    car.pos.z + fz * ahead + vdz * leadL,
  );
  return mode.fov + sf * 11;
}

function computeMenuPose(car, t, outPos, outLook) {
  const yaw = car.yaw;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const ang = 0.58 + Math.sin(t * 0.2) * 0.4;
  const dist = 5.9 + Math.sin(t * 0.17) * 0.4;
  const h = 1.12 + Math.sin(t * 0.27 + 0.6) * 0.18;
  const fwd = Math.cos(ang) * dist, side = Math.sin(ang) * dist;
  outPos.set(car.pos.x + fx * fwd + rx * side, car.pos.y + h, car.pos.z + fz * fwd + rz * side);
  outLook.set(car.pos.x, car.pos.y + 0.68, car.pos.z);
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const shift = aspect > 1.15 ? 1.45 : 0;
  if (shift) {
    const dx = outLook.x - outPos.x, dz = outLook.z - outPos.z;
    const dl = Math.hypot(dx, dz) || 1;
    outLook.x -= (-dz / dl) * shift;
    outLook.z -= (dx / dl) * shift;
  }
}

function updateCamera(dt) {
  if (!player) return;
  if (race.state === 'menu' || race.state === 'loading') {
    computeMenuPose(player, menuTime, _menuPos, _menuLook);
    camera.position.copy(_menuPos);
    camera.up.set(0, 1, 0);
    camera.lookAt(_menuLook);
    if (Math.abs(camera.fov - 34) > 0.01) { camera.fov = 34; camera.updateProjectionMatrix(); }
    camRig.pos.copy(_menuPos);
    camRig.look.copy(_menuLook);
    camRig.menuLook = camRig.menuLook || new THREE.Vector3();
    camRig.menuLook.copy(_menuLook);
    camRig.fov = 34;
    camRig.roll = 0;
    return;
  }
  const mode = CAMERA_MODES[cameraIdx % CAMERA_MODES.length];
  const targetFov = computeChasePose(player, mode, _desPos, _desLook);
  if (camRig.snap) {
    camRig.pos.copy(_desPos);
    camRig.look.copy(_desLook);
    camRig.fov = targetFov;
    camRig.snap = false;
  } else if (dt > 0) {
    const fast = mode.id === 'hood';
    const kp = 1 - Math.exp(-dt * (fast ? 20 : 6.0));
    const kl = 1 - Math.exp(-dt * (fast ? 22 : 9.0));
    camRig.pos.lerp(_desPos, kp);
    camRig.look.lerp(_desLook, kl);
    camRig.fov += (targetFov - camRig.fov) * (1 - Math.exp(-dt * 4.2));
  }
  if (dt > 0) {
    const targetRoll = mode.id === 'hood'
      ? clamp(-player.yawRate * 0.045, -0.045, 0.045)
      : clamp(-player.yawRate * player.speed * 0.0005, -0.05, 0.05);
    camRig.roll += (targetRoll - camRig.roll) * (1 - Math.exp(-dt * 6));
    camRig.shake *= Math.exp(-dt * 5.2);
  }
  // Rumble from kerbs / gravel + high speed shimmer
  let rumble = 0;
  if (race.state === 'racing' || race.state === 'finished') {
    const sf = clamp(player.speed / 40, 0, 1);
    if (player.offTrack) rumble += sf * 0.045;
    else if (player.onCurb) rumble += sf * 0.018;
    rumble += clamp(player.speed / 80, 0, 1) * 0.004;
  }
  const amp = camRig.shake + rumble;
  const tp = performance.now() * 0.001;
  const sx = (Math.sin(tp * 61.3) * 0.6 + Math.sin(tp * 17.7 + 1.3) * 0.4) * amp;
  const sy = (Math.sin(tp * 53.1 + 2.1) * 0.6 + Math.sin(tp * 23.3) * 0.4) * amp;
  const sr = (Math.sin(tp * 41.7 + 0.7) * 0.6 + Math.sin(tp * 29.9) * 0.4) * amp * 0.05;
  camera.position.set(camRig.pos.x + sx * 0.55, camRig.pos.y + sy * 0.5, camRig.pos.z + sx * 0.35);
  camera.up.set(Math.sin(camRig.roll + sr), Math.cos(camRig.roll + sr), 0);
  camera.lookAt(camRig.look.x + sy * 0.3, camRig.look.y + sy * 0.25, camRig.look.z);
  if (Math.abs(camera.fov - camRig.fov) > 0.01) {
    camera.fov = camRig.fov;
    camera.updateProjectionMatrix();
  }
}

// ---------------------------------------------------------------------------
// HUD sync
// ---------------------------------------------------------------------------
const hudCache = {
  speed: '', spct: -1, rpct: -1, gear: '', thr: -1, brk: -1,
  raceT: '', curT: '', lastT: '', bestT: '', pos: '', lap: '', towerSig: '',
  ww: null, slip: null, flash: '', touch: null, cam: '',
};

function setText(el, key, val) {
  if (hudCache[key] !== val) { hudCache[key] = val; el.textContent = val; }
}

function syncTower(order) {
  const parts = [];
  let html = '';
  for (let i = 0; i < order.length; i++) {
    const c = order[i];
    const liv = LIVERIES[c.livery] || { css: '#fff' };
    let gap;
    if (c === player) gap = i === 0 ? 'LEADER' : '—';
    else if (i === 0) gap = 'LEADER';
    else if (c.finished && !player.finished) gap = 'FIN';
    else if (player.finished && !c.finished) gap = `L${Math.min(settings.laps, c.lapsDone + 1)}`;
    else {
      const d = c.raceDist - player.raceDist; // + => car is ahead of player
      const ref = Math.max(26, Math.abs(player.speed));
      const secs = d / ref;
      gap = `${secs >= 0 ? '−' : '+'}${Math.abs(secs).toFixed(1)}`;
    }
    parts.push(`${i}:${c.id}:${gap}:${c.finished ? 1 : 0}`);
    html += `<div class="tower-row${c.isPlayer ? ' me' : ''}${c.finished ? ' fin' : ''}">
      <span class="tr-pos">${i + 1}</span>
      <span class="tr-chip" style="background:${liv.css}"></span>
      <span class="tr-code">${c.isPlayer ? 'YOU' : esc(c.code)}</span>
      <span class="tr-gap">${gap}</span>
    </div>`;
  }
  const sig = parts.join('|');
  if (sig === hudCache.towerSig) return;
  hudCache.towerSig = sig;
  ui.tower.innerHTML = html;
  ui.tower.dataset.order = order.map((c) => c.id).join(',');
}

function syncHud(dt) {
  if (!player) return;
  const st = race.state;
  const activeRace = st === 'racing' || st === 'finished' || st === 'countdown' || st === 'paused';
  // Touch controls visibility
  const wantTouch = hasTouch && (st === 'racing' || st === 'countdown');
  if (hudCache.touch !== wantTouch) {
    hudCache.touch = wantTouch;
    ui.touch.classList.toggle('hidden', !wantTouch);
  }
  if (!activeRace) return;

  // ---- Speedo -----------------------------------------------------------------
  const kmh = player.speedKmh;
  setText(ui.speedNum, 'speed', String(Math.round(kmh)));
  const spct = Math.round(clamp(kmh / 300, 0, 1) * 200) / 2;
  if (hudCache.spct !== spct) { hudCache.spct = spct; ui.speedArc.style.strokeDasharray = `${spct} 100`; }
  const rpct = Math.round(clamp((player.rpm - 800) / (9000 - 800), 0, 1) * 200) / 2;
  if (hudCache.rpct !== rpct) {
    hudCache.rpct = rpct;
    ui.rpmArc.style.strokeDasharray = `${rpct} 100`;
    ui.rpmArc.classList.toggle('redline', player.rpm > 8300);
  }
  setText(ui.gearNum, 'gear', player.gearDisplay);
  const thr = Math.round(clamp(player.throttle, 0, 1) * 100);
  if (hudCache.thr !== thr) { hudCache.thr = thr; ui.thrBar.style.width = `${thr}%`; }
  const brk = Math.round(clamp(player.brake, 0, 1) * 100);
  if (hudCache.brk !== brk) { hudCache.brk = brk; ui.brkBar.style.width = `${brk}%`; }

  // ---- Timing -----------------------------------------------------------------
  let raceStr, curStr;
  if (st === 'countdown') {
    raceStr = '0:00.000'; curStr = '0:00.000';
  } else if (st === 'finished') {
    raceStr = fmtLap(player.finishTime); curStr = fmtLap(player.bestLap);
  } else {
    raceStr = fmtLap(race.raceTime); curStr = fmtLap(Math.max(0, race.raceTime - player.lapStart));
  }
  setText(ui.raceTime, 'raceT', raceStr);
  setText(ui.curLapTime, 'curT', curStr);
  setText(ui.lastLapTime, 'lastT', fmtLap(player.lastLap));
  setText(ui.bestLapTime, 'bestT', fmtLap(player.bestLap));

  // ---- Position / lap -----------------------------------------------------------
  const order = standings();
  const ppos = order.indexOf(player) + 1;
  player.racePosition = ppos;
  const lapNow = st === 'finished'
    ? settings.laps
    : Math.min(settings.laps, Math.max(1, player.lapsDone + 1));
  setText(ui.posNum, 'pos', String(ppos));
  setText(ui.lapNum, 'lap', String(lapNow));
  syncTower(order);

  // ---- Banners / chips ------------------------------------------------------------
  const ww = race.wrongWay && st === 'racing';
  if (hudCache.ww !== ww) { hudCache.ww = ww; ui.wrongWay.classList.toggle('show', ww); }
  const slipOn = race.slip > 0.35 && st === 'racing';
  if (hudCache.slip !== slipOn) {
    hudCache.slip = slipOn;
    ui.slipSep.classList.toggle('hidden', !slipOn);
    ui.slipChip.classList.toggle('hidden', !slipOn);
  }
  const flashOp = race.flash > 0.015 ? Math.min(0.85, race.flash).toFixed(2) : '0';
  if (hudCache.flash !== flashOp) { hudCache.flash = flashOp; ui.flash.style.opacity = flashOp; }

  // ---- Minimap ---------------------------------------------------------------------
  if (st !== 'paused') drawMinimap(order);

  // ---- Engine audio ------------------------------------------------------------------
  if (audio.ready && st !== 'paused') {
    audio.setEngine({
      rpm: player.rpm,
      throttle: player.throttle,
      speed: Math.abs(player.vLong),
      slip: Math.max(player.drifting * 0.9, player.handbrake && player.speed > 6 ? 0.45 : 0, player.wheelspin * 0.45),
      offtrack: player.offTrack,
      active: true,
    });
  }
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------
function bindEvents() {
  ui.segDifficulty.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    settings.difficulty = b.dataset.value;
    persist();
    updateMenuUI();
    clickSound();
  });
  ui.segLaps.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (!b) return;
    settings.laps = Number(b.dataset.value);
    persist();
    updateMenuUI();
    clickSound();
  });
  ui.btnStart.addEventListener('click', () => { clickSound(); startRace(); });
  ui.btnAgain.addEventListener('click', () => { clickSound(); startRace(); });
  ui.btnChange.addEventListener('click', () => { ui.results.classList.add('hidden'); enterMenu(true); clickSound(); });
  ui.btnResume.addEventListener('click', () => { clickSound(); resumeRace(); });
  ui.btnRestart.addEventListener('click', () => { ui.pause.classList.add('hidden'); clickSound(); startRace(); });
  ui.btnQuit.addEventListener('click', () => { clickSound(); enterMenu(true); });
  ui.btnPause.addEventListener('click', () => { if (race.state === 'paused') resumeRace(); else pauseRace(); });
  ui.btnCam.addEventListener('click', () => cycleCamera());
  ui.btnSound.addEventListener('click', () => toggleMute());

  window.addEventListener('keydown', (e) => {
    const code = e.code;
    if (GAME_KEYS.has(code)) e.preventDefault();
    if (e.repeat) return;
    keys.add(code);
    if (ready && !audio.ctx && (code === 'KeyW' || code === 'ArrowUp' || code === 'Enter')) ensureAudio();
    if (code === 'KeyM') { toggleMute(); return; }
    if (code === 'KeyC') {
      if (race.state === 'racing' || race.state === 'countdown' || race.state === 'finished') cycleCamera();
      return;
    }
    if (code === 'KeyR') { respawnPlayer(); return; }
    if (code === 'KeyP' || code === 'Escape') {
      if (race.state === 'paused') resumeRace();
      else if (race.state === 'racing' || race.state === 'countdown') pauseRace();
      return;
    }
    if ((code === 'Enter' || code === 'NumpadEnter') && race.state === 'menu' && ready) { ensureAudio(); startRace(); }
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); });
  window.addEventListener('blur', () => { keys.clear(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && (race.state === 'racing' || race.state === 'countdown')) pauseRace();
  });
  window.addEventListener('pointerdown', () => {
    if (ready && !audio.ctx) { ensureAudio(); audio.setAmbient(0.4, 0.5); }
  }, { capture: true, passive: true });
  window.addEventListener('touchstart', () => { enableTouch(); syncHud(0); }, { passive: true });
  window.addEventListener('resize', onResize);
}

function onResize() {
  if (!renderer || !camera) return;
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = (now - lastT) / 1000;
  lastT = now;
  if (!(rawDt > 0)) return;
  const realDt = Math.min(0.1, rawDt);
  fps += (1 / Math.max(0.0005, rawDt) - fps) * 0.06;
  pollGamepad();
  const st = race.state;
  if (st === 'menu') menuTime += realDt;

  if (st === 'countdown' || st === 'racing' || st === 'finished') {
    acc += realDt;
    let steps = 0;
    while (acc >= FIXED_DT && steps < MAX_STEPS && (race.state === 'countdown' || race.state === 'racing' || race.state === 'finished')) {
      simulate(FIXED_DT);
      acc -= FIXED_DT;
      steps++;
    }
    if (acc > FIXED_DT * 3) acc = 0;
  } else {
    acc = 0;
  }

  const frozen = st === 'paused' || st === 'loading';
  const stepDt = frozen ? 0 : Math.min(realDt, 0.08);
  updateCamera(stepDt);
  worldTime += stepDt;
  if (player) {
    const h = renderer.domElement.height || 1;
    const projScale = h * 0.5 * camera.projectionMatrix.elements[5];
    effects.update(stepDt, projScale);
    world.update(stepDt, worldTime, camera, player.pos);
  }
  renderer.render(scene, camera);
  syncHud(realDt);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
const _t0 = (typeof performance !== 'undefined' ? performance.now() : 0);
function mark(label) { try { console.log(`[apex ${Math.round(performance.now() - _t0)}ms] ${label}`); } catch { /* ignore */ } }

async function setProgress(pct, status) {
  mark(`progress ${pct} ${status || ''}`);
  ui.loadFill.style.width = `${pct}%`;
  ui.loadPct.textContent = `${Math.round(pct)}%`;
  if (status) ui.loadStatus.textContent = status;
  await nextFrame();
}

function showFatal(message) {
  ui.loading.classList.add('hidden');
  ui.fatal.textContent = message;
  ui.fatal.classList.remove('hidden');
}

async function loadFonts() {
  const faces = [
    '500 20px "Barlow Condensed"', '600 20px "Barlow Condensed"', '700 20px "Barlow Condensed"',
    'italic 700 20px "Barlow Condensed"', '800 20px "Barlow Condensed"', 'italic 800 20px "Barlow Condensed"',
    '900 20px "Barlow Condensed"', 'italic 900 20px "Barlow Condensed"',
    '500 14px "Manrope"', '600 14px "Manrope"', '700 14px "Manrope"', '800 14px "Manrope"',
  ];
  try {
    await Promise.all(faces.map((f) => document.fonts.load(f, 'APEX GP 0123456789')));
    await document.fonts.ready;
  } catch { /* fall back to system fonts */ }
}

async function boot() {
  buildSpeedoTicks();
  buildSwatches();
  bindTouchControls();
  bindEvents();
  updateMenuUI();
  const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  if (coarse) enableTouch();

  await loadFonts();
  mark('fonts loaded');
  await setProgress(5, 'Waking the coastal circuit…');

  const canvas = $('scene');
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
  } catch (err) {
    showFatal('This game needs WebGL 2, which is not available in this browser. Try enabling hardware acceleration or use a recent Chrome, Edge, Firefox or Safari.');
    throw err;
  }
  gpuName = '';
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    gpuName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
  } catch { gpuName = ''; }
  software = /swiftshader|llvmpipe|software|basic render/i.test(gpuName);
  const dpr = window.devicePixelRatio || 1;
  const pixelRatio = software ? Math.min(0.8, dpr) : Math.min(dpr, 1.5);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = software ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;

  mark(`renderer ready (software=${software}, gpu=${gpuName})`);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(60, window.innerWidth / Math.max(1, window.innerHeight), 0.15, 4200);
  camera.position.set(0, 40, 60);

  audio = new GameAudio();
  audio.setMuted(settings.muted);

  await setProgress(12, 'Surveying the coast road…');
  track = new Track();
  buildMinimap();
  updateMenuUI();

  await setProgress(24, 'Sculpting cliffs, ocean and sunset…');
  world = createWorld(scene, renderer, track, software ? 'performance' : 'cinematic', software);
  mark('world built');

  await setProgress(52, 'Painting kerbs, barriers and grandstands…');
  trackVisuals = buildTrackVisuals(scene, track);
  mark('track visuals built');

  await setProgress(66, 'Rolling the supercar off the transporter…');
  assets = await loadCarAssets('./assets/models/apex_gt.glb', (loaded, total) => {
    if (total > 0) {
      const pct = 66 + Math.round((loaded / total) * 18);
      ui.loadFill.style.width = `${pct}%`;
      ui.loadPct.textContent = `${pct}%`;
    }
  });

  assets.noEnv = software;
  mark('car assets loaded');
  await setProgress(86, 'Polishing paint, glass and carbon…');
  effects = new Effects(scene);
  buildCars();
  mark('cars built');

  await setProgress(94, 'Warming up the V8…');
  // Pre-compile the scene with a menu-style shot so the first visible frame is clean
  computeMenuPose(player, 0, _menuPos, _menuLook);
  camera.position.copy(_menuPos);
  camera.lookAt(_menuLook);
  camera.fov = 34;
  camera.updateProjectionMatrix();
  world.update(0.016, 0, camera, player.pos);
  mark('warmup update done');
  renderer.compile(scene, camera);
  mark('compile done');

  await setProgress(100, 'Lights out and away we go');
  ready = true;
  enterMenu(false);
  computeMenuPose(player, 0, _menuPos, _menuLook);
  camera.position.copy(_menuPos);
  camera.lookAt(_menuLook);
  camera.fov = 34;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  mark('first render done');
  lastT = performance.now();
  requestAnimationFrame(frame);
  ui.loading.classList.add('hide');
  setTimeout(() => ui.loading.classList.add('hidden'), 650);
}

// ---------------------------------------------------------------------------
// Debug / verification hooks
// ---------------------------------------------------------------------------
function advance(seconds) {
  const n = Math.max(0, Math.round(seconds / FIXED_DT));
  for (let i = 0; i < n; i++) {
    if (race.state !== 'countdown' && race.state !== 'racing' && race.state !== 'finished') break;
    simulate(FIXED_DT);
  }
  if (race.state === 'finished' && !race.resultsShown && race.resultsDelay <= 0) showResults();
  syncHud(0);
}

window.__apex = {
  get state() { return race.state; },
  get race() { return race; },
  get player() { return player; },
  get cars() { return cars; },
  get settings() { return settings; },
  get fps() { return fps; },
  get ready() { return ready; },
  get software() { return software; },
  get gpuName() { return gpuName; },
  get cameraIdx() { return cameraIdx; },
  get autopilot() { return DEBUG.autopilot; },
  set autopilot(v) { DEBUG.autopilot = !!v; },
  get camera() { return camera; },
  get renderer() { return renderer; },
  get scene() { return scene; },
  get track() { return track; },
  get assets() { return assets; },
  get world() { return world; },
  get audio() { return audio; },
  get camRig() { return camRig; },
  advance,
  simulate,
  startRace,
  enterMenu,
  pauseRace,
  resumeRace,
  respawnPlayer,
  cycleCamera,
  toggleMute,
  setCamera(i) { cameraIdx = ((i % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length; camRig.snap = true; persist(); updateCameraLabel(); },
  showToast,
  get personalBest() { return personalBest; },
  THREE,
};

boot().catch((err) => {
  console.error(err);
  if (!ui.fatal.classList.contains('hidden')) return;
  showFatal(`Something went wrong while starting the engine: ${err && err.message ? err.message : err}`);
});
