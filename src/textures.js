import * as THREE from 'three';

// Deterministic RNG so every reload builds the identical world
export function rng(seed = 1337) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCanvas(w, h, draw, ctxOptions) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  // Read-heavy canvases opt into a CPU-backed context: getImageData() on a
  // GPU-accelerated canvas forces a slow readback (tens of seconds under
  // software rendering) for every pixel pass.
  const ctx = c.getContext('2d', ctxOptions);
  if (draw) draw(ctx, w, h);
  return c;
}

export function canvasTexture(canvas, {
  srgb = true, repeatX = false, repeatY = false, anisotropy = 8, mipmaps = true,
} = {}) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = repeatX ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeatY ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = mipmaps;
  tex.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Track surfaces
// ---------------------------------------------------------------------------
export function makeAsphaltTextures() {
  const size = 512;
  const rand = rng(4411);
  const color = makeCanvas(size, size, (ctx, w, h) => {
    ctx.fillStyle = '#33353a';
    ctx.fillRect(0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (rand() - 0.5) * 22;
      const speck = rand() > 0.972 ? 28 + rand() * 45 : 0;
      d[i] = Math.max(0, Math.min(255, d[i] + n + speck));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n + speck));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n * 1.05 + speck));
    }
    ctx.putImageData(img, 0, 0);

    // subtle darker rubbered-in driving grooves across the width
    for (const cx of [0.24, 0.41, 0.63, 0.79]) {
      const g = ctx.createLinearGradient((cx - 0.075) * w, 0, (cx + 0.075) * w, 0);
      g.addColorStop(0, 'rgba(10,10,12,0)');
      g.addColorStop(0.5, 'rgba(10,10,12,0.20)');
      g.addColorStop(1, 'rgba(10,10,12,0)');
      ctx.fillStyle = g;
      ctx.fillRect((cx - 0.075) * w, 0, 0.15 * w, h);
    }
    // faint longitudinal seams & patches
    ctx.strokeStyle = 'rgba(12,12,14,0.22)';
    ctx.lineWidth = 2;
    for (const x of [0.2, 0.53, 0.84]) {
      ctx.beginPath(); ctx.moveTo(x * w, 0); ctx.lineTo(x * w + 2, h); ctx.stroke();
    }
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = `rgba(${20 + rand() * 20},${20 + rand() * 20},${24 + rand() * 20},0.16)`;
      ctx.fillRect(rand() * w, rand() * h, 50 + rand() * 130, 26 + rand() * 80);
    }
    // hairline cracks
    ctx.strokeStyle = 'rgba(8,8,10,0.35)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 12; i++) {
      let x = rand() * w, y = rand() * h;
      ctx.beginPath(); ctx.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += (rand() - 0.5) * 30; y += 10 + rand() * 25;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }, { willReadFrequently: true });

  // Matching bump map from a second noise pass
  const bump = makeCanvas(256, 256, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    const r2 = rng(922);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 112 + r2() * 34 + (r2() > 0.96 ? 36 : 0);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  });

  return {
    map: canvasTexture(color, { repeatY: true, anisotropy: 16 }),
    bump: canvasTexture(bump, { repeatY: true, repeatX: true, srgb: false, anisotropy: 8 }),
  };
}

export function makeGravelTexture() {
  const rand = rng(811);
  const c = makeCanvas(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#8a7e69';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 5200; i++) {
      const l = 90 + rand() * 110;
      const warm = rand() * 26;
      ctx.fillStyle = `rgba(${l + warm},${l + warm * 0.55},${l - 6},${0.25 + rand() * 0.55})`;
      const s = 1 + rand() * 2.6;
      ctx.fillRect(rand() * w, rand() * h, s, s);
    }
    for (let i = 0; i < 45; i++) {
      ctx.fillStyle = `rgba(60,52,42,${0.12 + rand() * 0.18})`;
      ctx.beginPath();
      ctx.ellipse(rand() * w, rand() * h, 8 + rand() * 22, 4 + rand() * 12, rand() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  return canvasTexture(c, { repeatX: true, repeatY: true, anisotropy: 8 });
}

export function makeDetailTexture() {
  const rand = rng(7771);
  const c = makeCanvas(256, 256, (ctx, w, h) => {
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 182 + (rand() - 0.5) * 48 + (rand() > 0.96 ? 32 : 0);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  });
  return canvasTexture(c, { repeatX: true, repeatY: true, anisotropy: 8, srgb: false });
}

export function makeCheckerTexture() {
  const c = makeCanvas(512, 96, (ctx, w, h) => {
    const cols = 16, rows = 3;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#f4f2eb' : '#111216';
        ctx.fillRect((x * w) / cols, (y * h) / rows, w / cols + 1, h / rows + 1);
      }
    }
  });
  return canvasTexture(c, { anisotropy: 16 });
}

export function makeGridSlotTexture() {
  const c = makeCanvas(256, 512, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(244,240,228,0.92)';
    ctx.lineWidth = 10;
    const m = 22, top = 54, arm = 86, bottom = h - 28;
    // front bracket (top), shaped like a starting box
    ctx.beginPath();
    ctx.moveTo(m, top + arm); ctx.lineTo(m, top); ctx.lineTo(m + arm, top); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(w - m, top + arm); ctx.lineTo(w - m, top); ctx.lineTo(w - m - arm, top); ctx.stroke();
    // side rails fading down
    ctx.strokeStyle = 'rgba(244,240,228,0.55)';
    ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(m, top + arm + 14); ctx.lineTo(m, bottom - 80); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(w - m, top + arm + 14); ctx.lineTo(w - m, bottom - 80); ctx.stroke();
    // yellow centre tick
    ctx.strokeStyle = '#ffb23e';
    ctx.lineWidth = 10;
    ctx.beginPath(); ctx.moveTo(w / 2, top - 30); ctx.lineTo(w / 2, top + 26); ctx.stroke();
  });
  return canvasTexture(c, { anisotropy: 8 });
}

// ---------------------------------------------------------------------------
// Signage
// ---------------------------------------------------------------------------
const BANNER_FONT = '"Barlow Condensed", "Arial Narrow", Impact, sans-serif';

export function makeBannerTexture(text, sub, bg, fg, accent, stripes = true) {
  const c = makeCanvas(1024, 128, (ctx, w, h) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    // angled colour blocks
    if (stripes) {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(150, 0); ctx.lineTo(110, h); ctx.lineTo(0, h); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(w, 0); ctx.lineTo(w - 70, 0); ctx.lineTo(w - 105, h); ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = '#ffffff';
      for (let x = 190; x < w - 120; x += 150) {
        ctx.beginPath();
        ctx.moveTo(x, 0); ctx.lineTo(x + 24, 0); ctx.lineTo(x - 10, h); ctx.lineTo(x - 34, h); ctx.closePath(); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    ctx.textBaseline = 'middle';
    ctx.fillStyle = fg;
    ctx.font = `italic 900 88px ${BANNER_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(text, 178, h / 2 + 2);
    // right-side sub label
    if (sub) {
      ctx.textAlign = 'right';
      ctx.font = `700 34px ${BANNER_FONT}`;
      ctx.fillStyle = accent === fg ? fg : accent;
      // measure main text to decide available room
      const mainW = ctx.measureText(text).width;
      ctx.font = `italic 900 88px ${BANNER_FONT}`;
      const used = ctx.measureText(text).width;
      if (used < 650) {
        ctx.fillStyle = fg;
        ctx.globalAlpha = 0.72;
        ctx.textAlign = 'right';
        ctx.font = `700 32px ${BANNER_FONT}`;
        ctx.fillText(sub, w - 112, h / 2 + 4);
        ctx.globalAlpha = 1;
      }
      void mainW;
    }
  });
  return canvasTexture(c, { anisotropy: 8 });
}

export function makeTallBannerTexture(title, sub, bg, fg, accent) {
  const c = makeCanvas(256, 512, (ctx, w, h) => {
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, w, 26);
    ctx.fillRect(0, h - 26, w, 26);
    // diagonal speed stripes
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 22;
    for (let i = -h; i < w + h; i += 70) {
      ctx.beginPath(); ctx.moveTo(i, h); ctx.lineTo(i + h, 0); ctx.stroke();
    }
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.fillStyle = fg;
    ctx.font = `italic 900 132px ${BANNER_FONT}`;
    ctx.fillText(title, w / 2, 220);
    ctx.font = `700 44px ${BANNER_FONT}`;
    ctx.fillStyle = accent;
    ctx.fillText(sub, w / 2, 292);
    ctx.fillStyle = fg;
    ctx.font = `600 30px ${BANNER_FONT}`;
    ctx.globalAlpha = 0.75;
    ctx.fillText('RIVIERA COAST', w / 2, 430);
  });
  return canvasTexture(c, { anisotropy: 8 });
}

export function makeGantryBannerTexture() {
  const c = makeCanvas(2048, 200, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#0e1015'); g.addColorStop(0.55, '#171a21'); g.addColorStop(1, '#0c0e12');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    // carbon hatch
    ctx.strokeStyle = 'rgba(255,255,255,0.045)'; ctx.lineWidth = 2;
    for (let x = -h; x < w; x += 16) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + h, h); ctx.stroke();
    }
    // orange / red slashes
    ctx.fillStyle = '#ff5a1f';
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(88, 0); ctx.lineTo(44, h); ctx.lineTo(0, h); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffb23e';
    ctx.beginPath(); ctx.moveTo(96, 0); ctx.lineTo(132, 0); ctx.lineTo(88, h); ctx.lineTo(52, h); ctx.closePath(); ctx.fill();
    // main wordmark
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f6f2e8';
    ctx.font = `italic 900 154px ${BANNER_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('APEX', 176, h / 2 - 4);
    ctx.fillStyle = '#ff5a1f';
    ctx.fillText('VELOCITY', 490, h / 2 - 4);
    // right caption
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(246,242,232,0.8)';
    ctx.font = `700 52px ${BANNER_FONT}`;
    ctx.fillText('RIVIERA COAST CIRCUIT', w - 70, h / 2 - 28);
    ctx.fillStyle = '#ffb23e';
    ctx.font = `600 36px ${BANNER_FONT}`;
    ctx.fillText('GRAND PRIX  ·  3.46 KM  ·  14 TURNS', w - 70, h / 2 + 40);
  });
  return canvasTexture(c, { anisotropy: 16 });
}

export function makePitSignTexture() {
  const c = makeCanvas(2048, 192, (ctx, w, h) => {
    ctx.fillStyle = '#11141a'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ff5a1f'; ctx.fillRect(0, 0, 24, h);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f5f1e6';
    ctx.font = `italic 900 128px ${BANNER_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('APEX', 66, h / 2 - 2);
    ctx.fillStyle = '#ff5a1f';
    ctx.fillText('VELOCITY', 328, h / 2 - 2);
    ctx.fillStyle = 'rgba(245,241,230,0.8)';
    ctx.font = `700 58px ${BANNER_FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText('OFFICIAL PIT LANE', w - 60, h / 2 - 24);
    ctx.fillStyle = '#ffb23e';
    ctx.font = `600 40px ${BANNER_FONT}`;
    ctx.fillText('RIVIERA COAST CIRCUIT', w - 60, h / 2 + 44);
  });
  return canvasTexture(c, { anisotropy: 16 });
}

export function makeRibbonBoardTexture(text) {
  const c = makeCanvas(2048, 128, (ctx, w, h) => {
    ctx.fillStyle = '#0f1218'; ctx.fillRect(0, 0, w, h);
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, 'rgba(255,90,31,0.0)');
    g.addColorStop(0.5, 'rgba(255,90,31,0.22)');
    g.addColorStop(1, 'rgba(255,90,31,0.0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    ctx.fillStyle = '#f6f1e5';
    ctx.font = `italic 800 74px ${BANNER_FONT}`;
    ctx.fillText(text, w / 2, h / 2 + 2);
  });
  return canvasTexture(c, { anisotropy: 16 });
}

export function makeBannerSet() {
  const defs = [
    ['APEX', 'PERFORMANCE', '#13161d', '#f6f2e8', '#ff5a1f'],
    ['VELOCE', 'CORSE', '#f1ece0', '#1a1d24', '#d9431e'],
    ['AURORA', 'ENERGIA', '#123b4a', '#f6f2e8', '#ffb23e'],
    ['STRATOS', 'TYRES', '#e8b21e', '#14161b', '#14161b'],
    ['NITRO', 'RACING FUEL', '#1b1c20', '#f7f4ec', '#e0362c'],
    ['KINETIC', 'AERO', '#f4f1e8', '#152846', '#e63946'],
    ['RIVIERA', 'COAST CIRCUIT', '#7a1f1f', '#fff3df', '#ffb23e'],
    ['OMBRA', 'TIMING', '#1a1f2a', '#e9edf5', '#45c2d6'],
  ];
  return defs.map(([t, s, bg, fg, ac], i) => ({
    text: t,
    map: makeBannerTexture(t, s, bg, fg, ac, i % 3 !== 2),
  }));
}

// ---------------------------------------------------------------------------
// Soft radial sprite for contact shadows
// ---------------------------------------------------------------------------
export function makeSoftShadowTexture() {
  const c = makeCanvas(256, 256, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 8, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,255,255,0.92)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.62)');
    g.addColorStop(0.8, 'rgba(255,255,255,0.16)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  return canvasTexture(c, { srgb: false, mipmaps: false });
}

export function makeBalloonTexture(colors) {
  const c = makeCanvas(512, 512, (ctx, w, h) => {
    const bands = 8;
    for (let i = 0; i < bands; i++) {
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect((i * w) / bands, 0, w / bands + 1, h);
    }
    // horizontal accent band
    ctx.fillStyle = 'rgba(255,240,208,0.85)';
    ctx.fillRect(0, h * 0.44, w, 22);
    ctx.fillRect(0, h * 0.52, w, 10);
    // soft vertical shading
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.28)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.18)');
    g.addColorStop(0.62, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.36)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  return canvasTexture(c, { anisotropy: 4 });
}

// ---------------------------------------------------------------------------
// Equirectangular sunset sky
// ---------------------------------------------------------------------------
export function makeSkyTexture(sunDir) {
  const W = 2048, H = 1024;
  const sunAz = Math.atan2(sunDir.z, sunDir.x);
  const sunU = sunAz / (Math.PI * 2) + 0.5;
  const sunElev = Math.asin(Math.max(-1, Math.min(1, sunDir.y)));
  const sunV = sunElev / Math.PI + 0.5;
  const sx = sunU * W;
  const sy = (1 - sunV) * H; // canvas y measured from top

  const rand = rng(20260);
  const c = makeCanvas(W, H, (ctx, w, h) => {
    // Base vertical gradient (equirect): top = zenith, middle = horizon
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0.00, '#0c1634');
    g.addColorStop(0.18, '#1b2b58');
    g.addColorStop(0.34, '#3f457c');
    g.addColorStop(0.43, '#8b5f8f');
    g.addColorStop(0.48, '#e58a74');
    g.addColorStop(0.50, '#ffc07a');
    g.addColorStop(0.515, '#e9a077');
    g.addColorStop(0.56, '#8a6470');
    g.addColorStop(0.70, '#33334c');
    g.addColorStop(1.00, '#141520');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

    // Warm horizon glow around the sun azimuth
    const drawWrapped = (fn) => { for (const dx of [-w, 0, w]) { ctx.save(); ctx.translate(dx, 0); fn(); ctx.restore(); } };

    drawWrapped(() => {
      const glow = ctx.createRadialGradient(sx, sy, 10, sx, sy, 560);
      glow.addColorStop(0, 'rgba(255,214,150,0.95)');
      glow.addColorStop(0.12, 'rgba(255,170,96,0.68)');
      glow.addColorStop(0.38, 'rgba(244,112,82,0.30)');
      glow.addColorStop(0.7, 'rgba(160,78,128,0.10)');
      glow.addColorStop(1, 'rgba(80,60,120,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(sx - 600, 0, 1200, h);
    });

    // Horizon haze band
    const hz = ctx.createLinearGradient(0, 438, 0, 568);
    hz.addColorStop(0, 'rgba(255,170,110,0)');
    hz.addColorStop(0.38, 'rgba(255,186,122,0.40)');
    hz.addColorStop(0.58, 'rgba(255,200,140,0.30)');
    hz.addColorStop(1, 'rgba(255,170,120,0)');
    ctx.fillStyle = hz; ctx.fillRect(0, 438, w, 140);

    // High cirrus streaks
    ctx.save();
    ctx.filter = 'blur(9px)';
    for (let i = 0; i < 34; i++) {
      const x = rand() * w;
      const y = 90 + rand() * 330;
      const len = 120 + rand() * 420;
      const thick = 4 + rand() * 15;
      const warm = Math.max(0, 1 - Math.abs(x - sx) / 900);
      const alpha = (0.07 + rand() * 0.15) * (0.55 + 0.55 * (1 - y / 480));
      const col = warm > 0.35 ? [255, 188 + rand() * 30, 156 + rand() * 20] : [196 + rand() * 30, 162 + rand() * 26, 190 + rand() * 24];
      ctx.fillStyle = `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${alpha})`;
      ctx.beginPath();
      ctx.ellipse(x, y, len * 0.5, thick, (rand() - 0.5) * 0.16, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Layered sunset cumulus banks above the horizon (wrapped for seamless sky)
    const drawCloudBank = (cx, cy, scale, palette, opacity) => {
      const puffs = [];
      const n = 12 + (rand() * 7 | 0);
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const px = cx + (t - 0.5) * 310 * scale + (rand() - 0.5) * 46 * scale;
        const arch = Math.sin(t * Math.PI);
        const r = (26 + rand() * 30) * scale * (0.55 + arch * 0.75);
        const py = cy - arch * 38 * scale + (rand() - 0.5) * 18 * scale;
        puffs.push({ px, py, r });
      }
      for (const dx of [-w, 0, w]) {
        for (const p of puffs) {
          const px = p.px + dx;
          if (px < -260 || px > w + 260) continue;
          const grad = ctx.createRadialGradient(px, p.py - p.r * 0.35, p.r * 0.1, px, p.py, p.r * 1.25);
          grad.addColorStop(0, palette[0]);
          grad.addColorStop(0.55, palette[1]);
          grad.addColorStop(1, palette[2]);
          ctx.globalAlpha = opacity;
          ctx.fillStyle = grad;
          ctx.beginPath(); ctx.arc(px, p.py, p.r, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };
    const coolPalette = ['rgba(255,182,148,0.92)', 'rgba(141,98,136,0.88)', 'rgba(61,56,92,0.0)'];
    const darkPalette = ['rgba(255,146,112,0.9)', 'rgba(101,72,116,0.92)', 'rgba(44,42,78,0.0)'];
    const clouds = [
      [280, 420, 1.25, 1.0], [620, 452, 0.85, 0.9], [960, 402, 1.45, 0.95],
      [1320, 440, 1.05, 0.95], [1690, 415, 1.4, 1.0], [1980, 452, 0.9, 0.85],
      [80, 360, 1.1, 0.62], [830, 330, 1.15, 0.55], [1500, 330, 1.2, 0.6],
    ];
    ctx.save();
    ctx.filter = 'blur(2.2px)';
    for (const [cx, cy, sc, op] of clouds) {
      const nearSun = Math.abs(((cx - sx + w * 1.5) % w) - w / 2) < 260;
      drawCloudBank(cx, cy, sc, nearSun ? coolPalette : darkPalette, (nearSun ? 0.72 : 0.82) * op);
    }
    ctx.restore();

    // Vary the cloud layer with broad soft darkening near the top corners
    const vig = ctx.createLinearGradient(0, 0, 0, 500);
    vig.addColorStop(0, 'rgba(7,12,32,0.35)');
    vig.addColorStop(0.55, 'rgba(7,12,32,0)');
    ctx.fillStyle = vig; ctx.fillRect(0, 0, w, 500);

    // Sun disc & corona
    drawWrapped(() => {
      const corona = ctx.createRadialGradient(sx, sy, 4, sx, sy, 230);
      corona.addColorStop(0, 'rgba(255,245,214,1)');
      corona.addColorStop(0.06, 'rgba(255,226,164,0.97)');
      corona.addColorStop(0.16, 'rgba(255,168,92,0.58)');
      corona.addColorStop(0.42, 'rgba(255,110,62,0.22)');
      corona.addColorStop(1, 'rgba(255,90,50,0)');
      ctx.fillStyle = corona;
      ctx.beginPath(); ctx.arc(sx, sy, 230, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff8e6';
      ctx.beginPath(); ctx.arc(sx, sy, 23, 0, Math.PI * 2); ctx.fill();
    });

    // Subtle sun rays/haze on the water side are handled by water shader.
    // Stars near zenith
    for (let i = 0; i < 90; i++) {
      const x = rand() * w, y = rand() * 150;
      ctx.fillStyle = `rgba(230,238,255,${0.15 + rand() * 0.4})`;
      ctx.beginPath(); ctx.arc(x, y, 0.5 + rand() * 0.9, 0, Math.PI * 2); ctx.fill();
    }
  });

  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return { texture: tex, sunU, sunV, sunX: sx, sunY: sy };
}

export function makeCrowdShirtTexture() {
  const c = makeCanvas(64, 64, (ctx, w, h) => {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  });
  return canvasTexture(c);
}

export function formatTime(seconds, showMinutes = true) {
  if (!isFinite(seconds) || seconds < 0) return '--:--.---';
  const ms = Math.floor((seconds % 1) * 1000);
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60), s = total % 60;
  const sStr = String(s).padStart(2, '0'), msStr = String(ms).padStart(3, '0');
  return showMinutes ? `${m}:${sStr}.${msStr}` : `${s}.${msStr}`;
}
