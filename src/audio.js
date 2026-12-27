// Fully procedural WebAudio soundscape: V8-style engine, tyres, wind, gravel,
// impacts, start-light beeps and a low ocean ambience. No audio assets needed.

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.muted = false;
    this.volume = 0.72;
    this.engineOn = false;
    this.ambientOn = false;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : this.volume;
    this.master = master;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    master.connect(comp);
    comp.connect(ctx.destination);

    // ---- Noise buffer -------------------------------------------------------
    const len = Math.floor(ctx.sampleRate * 2.2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.08 * white) / 1.08;
      data[i] = white * 0.7 + last * 1.4;
    }
    this.noiseBuffer = buf;
    const noise = (playbackRate = 1) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.playbackRate.value = playbackRate;
      return src;
    };

    // ---- Engine -------------------------------------------------------------
    const engMix = ctx.createGain();
    engMix.gain.value = 0.42;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 520;
    lowpass.Q.value = 1.6;
    this.lowpass = lowpass;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2048);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 2.4) * 0.86;
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    const engPost = ctx.createGain();
    engPost.gain.value = 0.0;
    this.engPost = engPost;
    engMix.connect(lowpass);
    lowpass.connect(shaper);
    shaper.connect(engPost);
    engPost.connect(master);

    const mkOsc = (type, gain) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = 60;
      const g = ctx.createGain();
      g.gain.value = gain;
      o.connect(g); g.connect(engMix);
      o.start();
      return { o, g };
    };
    this.oscSaw = mkOsc('sawtooth', 0.55);
    this.oscSaw2 = mkOsc('sawtooth', 0.32);
    this.oscSquare = mkOsc('square', 0.34);
    this.oscTri = mkOsc('triangle', 0.26);
    this.oscSaw2.o.detune.value = 9;
    this.oscTri.o.detune.value = 1205; // an octave + a hair above for rasp

    // Intake / exhaust rasp noise
    const intake = noise(1.0);
    const intakeFilter = ctx.createBiquadFilter();
    intakeFilter.type = 'bandpass'; intakeFilter.frequency.value = 420; intakeFilter.Q.value = 0.9;
    const intakeGain = ctx.createGain(); intakeGain.gain.value = 0;
    intake.connect(intakeFilter); intakeFilter.connect(intakeGain); intakeGain.connect(master);
    intake.start();
    this.intakeFilter = intakeFilter; this.intakeGain = intakeGain;

    // ---- Wind ---------------------------------------------------------------
    const wind = noise(0.8);
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass'; windFilter.frequency.value = 520; windFilter.Q.value = 0.4;
    const windGain = ctx.createGain(); windGain.gain.value = 0;
    wind.connect(windFilter); windFilter.connect(windGain); windGain.connect(master);
    wind.start();
    this.windGain = windGain; this.windFilter = windFilter;

    // ---- Tyre squeal ---------------------------------------------------------
    const skid = noise(1.12);
    const skidFilter = ctx.createBiquadFilter();
    skidFilter.type = 'bandpass'; skidFilter.frequency.value = 1480; skidFilter.Q.value = 5.2;
    const skidGain = ctx.createGain(); skidGain.gain.value = 0;
    skid.connect(skidFilter); skidFilter.connect(skidGain); skidGain.connect(master);
    skid.start();
    this.skidGain = skidGain; this.skidFilter = skidFilter;

    // ---- Gravel / kerb rumble ------------------------------------------------
    const gravel = noise(0.62);
    const gravelFilter = ctx.createBiquadFilter();
    gravelFilter.type = 'bandpass'; gravelFilter.frequency.value = 640; gravelFilter.Q.value = 0.8;
    const gravelGain = ctx.createGain(); gravelGain.gain.value = 0;
    gravel.connect(gravelFilter); gravelFilter.connect(gravelGain); gravelGain.connect(master);
    gravel.start();
    this.gravelGain = gravelGain; this.gravelFilter = gravelFilter;

    // ---- Ambient ocean ambience ----------------------------------------------
    const amb = noise(0.45);
    const ambFilter = ctx.createBiquadFilter();
    ambFilter.type = 'lowpass'; ambFilter.frequency.value = 430; ambFilter.Q.value = 0.3;
    const ambGain = ctx.createGain(); ambGain.gain.value = 0;
    amb.connect(ambFilter); ambFilter.connect(ambGain); ambGain.connect(master);
    amb.start();
    this.ambGain = ambGain;

    this.ready = true;
    this.applyMaster();
    if (this.engineOn) this.setEngine({ rpm: 950, throttle: 0, speed: 0, slip: 0, offtrack: false, active: true });
    this.setAmbient(this.ambientOn ? 1 : 0.35, 0.2);
  }

  applyMaster() {
    if (!this.ctx) return;
    const target = this.muted ? 0 : this.volume;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
  }
  setMuted(m) { this.muted = !!m; this.applyMaster(); }
  setVolume(v) { this.volume = Math.max(0, Math.min(1, v)); this.applyMaster(); }

  setAmbient(level, time = 0.6) {
    this.ambientOn = level > 0;
    if (!this.ctx) return;
    this.ambGain.gain.setTargetAtTime(0.055 * level * (this.engineOn ? 0.55 : 1), this.ctx.currentTime, time);
  }

  setEngineActive(active) {
    this.engineOn = active;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (!active) {
      this.engPost.gain.setTargetAtTime(0, t, 0.12);
      this.intakeGain.gain.setTargetAtTime(0, t, 0.12);
      this.windGain.gain.setTargetAtTime(0, t, 0.12);
      this.skidGain.gain.setTargetAtTime(0, t, 0.08);
      this.gravelGain.gain.setTargetAtTime(0, t, 0.08);
    }
  }

  setEngine({ rpm = 950, throttle = 0, speed = 0, slip = 0, offtrack = false, active = true, handbrake = false, surface = 1 }) {
    if (!this.ctx || !this.ready) return;
    const t = this.ctx.currentTime;
    const rf = Math.min(1.08, Math.max(0, (rpm - 700) / 8400));
    const sf = Math.min(1, Math.max(0, speed / 78));
    const base = 46 + rf * 430;
    // Slight warble as revs climb
    this.oscSaw.o.frequency.setTargetAtTime(base, t, 0.028);
    this.oscSaw2.o.frequency.setTargetAtTime(base * 1.006, t, 0.028);
    this.oscSquare.o.frequency.setTargetAtTime(base * 0.5, t, 0.028);
    this.oscTri.o.frequency.setTargetAtTime(base * 2.0, t, 0.028);
    const cutoff = 330 + rf * 2300 + throttle * 950 + sf * 380;
    this.sawFilter = this.sawFilter || null;
    // lowpass is captured in closure; store on instance at init instead
    if (this.lowpass) this.lowpass.frequency.setTargetAtTime(cutoff, t, 0.035);
    const activeGain = active ? 1 : 0;
    const eg = activeGain * (0.058 + rf * 0.05 + throttle * 0.068 + sf * 0.018);
    this.engPost.gain.setTargetAtTime(eg, t, 0.045);
    this.intakeGain.gain.setTargetAtTime(activeGain * (0.012 + throttle * 0.038 + rf * 0.018), t, 0.05);
    this.intakeFilter.frequency.setTargetAtTime(330 + rf * 850 + throttle * 500, t, 0.06);
    this.windGain.gain.setTargetAtTime(activeGain * (0.008 + sf * sf * 0.13 + sf * 0.012), t, 0.09);
    this.windFilter.frequency.setTargetAtTime(380 + sf * 760, t, 0.1);
    const squeal = Math.min(1, Math.max(slip, handbrake && speed > 6 ? 0.35 : 0));
    this.skidGain.gain.setTargetAtTime(activeGain * squeal * 0.15, t, 0.04);
    this.skidFilter.frequency.setTargetAtTime(1250 + rf * 500 + squeal * 260, t, 0.06);
    this.gravelGain.gain.setTargetAtTime(activeGain * (offtrack ? Math.min(1, speed / 16) * 0.22 : 0), t, 0.05);
    void surface;
  }

  beep(freq, start = 0, dur = 0.16, gain = 0.18, type = 'sine') {
    if (!this.ctx || !this.ready) return;
    const t = this.ctx.currentTime + start;
    const o = this.ctx.createOscillator();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.03);
  }

  tone(kind) {
    this.init();
    if (!this.ctx) return;
    switch (kind) {
      case 'light': this.beep(520, 0, 0.16, 0.19, 'square'); break;
      case 'go': this.beep(1040, 0, 0.55, 0.22, 'square'); this.beep(1560, 0.02, 0.5, 0.08, 'sine'); break;
      case 'click': this.beep(760, 0, 0.05, 0.08, 'triangle'); break;
      case 'lap': this.beep(880, 0, 0.12, 0.14, 'triangle'); this.beep(1320, 0.11, 0.22, 0.14, 'triangle'); break;
      case 'best': this.beep(988, 0, 0.11, 0.14, 'triangle'); this.beep(1318, 0.1, 0.11, 0.14, 'triangle'); this.beep(1976, 0.2, 0.28, 0.14, 'triangle'); break;
      case 'finish': [523, 659, 784, 1046].forEach((f, i) => this.beep(f, i * 0.13, 0.4, 0.16, 'triangle')); break;
      case 'warn': this.beep(320, 0, 0.12, 0.12, 'square'); break;
      default: break;
    }
  }

  collision(strength = 5) {
    if (!this.ctx || !this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = Math.min(1, strength / 16);
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 220 + s * 380; f.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.18 + s * 0.35, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22 + s * 0.25);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.55);
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(105, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.22);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.25 + s * 0.25, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
    o.connect(og); og.connect(this.master); o.start(t); o.stop(t + 0.3);
  }

  backfire() {
    if (!this.ctx || !this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 260; f.Q.value = 1.1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.16, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.16);
  }
}
