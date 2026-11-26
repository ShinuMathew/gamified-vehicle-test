// Procedural canvas textures: asphalt, concrete, grass and building facades.
import * as THREE from 'three';

let maxAniso = 8;
export function setMaxAnisotropy(n) {
  maxAniso = n;
}

function canvas(size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')];
}

function toTexture(c, { srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = maxAniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function rand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function noise(ctx, size, base, spread, count, alpha = 0.5, seed = 1, maxR = 1.6) {
  const r = rand(seed);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < count; i++) {
    const v = Math.floor((r() - 0.5) * spread);
    ctx.fillStyle = `rgba(${128 + v},${128 + v},${128 + v},${alpha * r()})`;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillRect(r() * size, r() * size, 0.6 + r() * maxR, 0.6 + r() * maxR);
  }
  ctx.globalCompositeOperation = 'source-over';
}

// 1 texture repeat = 8 m of road.
function asphalt() {
  const [c, ctx] = canvas(512);
  noise(ctx, 512, '#45484d', 200, 60000, 0.7, 7);
  const r = rand(3);
  // tar patches and wear
  for (let i = 0; i < 24; i++) {
    ctx.fillStyle = `rgba(20,22,25,${0.06 + r() * 0.08})`;
    ctx.beginPath();
    ctx.ellipse(r() * 512, r() * 512, 20 + r() * 70, 8 + r() * 30, r() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // tyre tracks (darker bands) in each lane
  for (const x of [0.25, 0.75]) {
    const g = ctx.createLinearGradient((x - 0.12) * 512, 0, (x + 0.12) * 512, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.5, 'rgba(0,0,0,0.12)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);
  }
  return toTexture(c);
}

// 1 repeat = 6 m; slab joints every 1.5 m.
function concrete() {
  const [c, ctx] = canvas(512);
  noise(ctx, 512, '#b9b6ae', 90, 40000, 0.5, 11);
  ctx.strokeStyle = 'rgba(70,70,65,0.45)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    const p = (i * 512) / 4;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }
  return toTexture(c);
}

function ground() {
  const [c, ctx] = canvas(512);
  noise(ctx, 512, '#a7a397', 120, 50000, 0.55, 5, 2.5);
  return toTexture(c);
}

function grass() {
  const [c, ctx] = canvas(512);
  ctx.fillStyle = '#5d7d3a';
  ctx.fillRect(0, 0, 512, 512);
  const r = rand(17);
  for (let i = 0; i < 26000; i++) {
    const g = 90 + r() * 80;
    ctx.fillStyle = `rgba(${g * 0.55},${g},${g * 0.35},0.55)`;
    ctx.fillRect(r() * 512, r() * 512, 1, 2 + r() * 3);
  }
  return toTexture(c);
}

// Facades: a canvas covers 4 bays × 4 floors (12 m × 14 m).
const BAYS = 4;
const FLOORS = 4;

function facade(kind) {
  const S = 512;
  const [c, ctx] = canvas(S);
  const r = rand(kind.length * 977);
  const bw = S / BAYS;
  const fh = S / FLOORS;

  if (kind === 'glass') {
    for (let f = 0; f < FLOORS; f++) {
      for (let b = 0; b < BAYS * 2; b++) {
        const l = 30 + r() * 25;
        ctx.fillStyle = `hsl(${205 + r() * 12}, ${22 + r() * 15}%, ${l}%)`;
        ctx.fillRect((b * bw) / 2, f * fh, bw / 2, fh);
      }
    }
    // sky reflection gradient
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, 'rgba(220,235,255,0.25)');
    g.addColorStop(1, 'rgba(0,0,0,0.15)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    ctx.fillStyle = '#c9ced3';
    for (let f = 0; f < FLOORS; f++) ctx.fillRect(0, f * fh, S, 5); // floor spandrels
    for (let b = 0; b <= BAYS * 2; b++) ctx.fillRect((b * bw) / 2 - 2, 0, 4, S); // mullions
    return toTexture(c);
  }

  const wall = { office: '#b8b2a6', brick: '#8e4a36', stucco: '#d8cdb5', modern: '#6c7075' }[kind];
  noise(ctx, S, wall, 70, 30000, 0.45, kind.length * 31);

  if (kind === 'brick') {
    ctx.strokeStyle = 'rgba(210,200,190,0.18)';
    ctx.lineWidth = 1;
    for (let y = 0; y < S; y += 8) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(S, y);
      ctx.stroke();
    }
  }

  const win = {
    office: { w: 0.7, h: 0.55, y: 0.25, frame: '#d8d4cc' },
    brick: { w: 0.42, h: 0.55, y: 0.22, frame: '#efe9df' },
    stucco: { w: 0.4, h: 0.45, y: 0.28, frame: '#f6f1e6' },
    modern: { w: 0.86, h: 0.62, y: 0.2, frame: '#2a2d31' },
  }[kind];

  for (let f = 0; f < FLOORS; f++) {
    for (let b = 0; b < BAYS; b++) {
      const w = bw * win.w;
      const h = fh * win.h;
      const x = b * bw + (bw - w) / 2;
      const y = f * fh + fh * win.y;
      ctx.fillStyle = win.frame;
      ctx.fillRect(x - 4, y - 4, w + 8, h + 8);
      const l = 18 + r() * 22;
      const g = ctx.createLinearGradient(x, y, x + w, y + h);
      g.addColorStop(0, `hsl(210, 20%, ${l + 18}%)`);
      g.addColorStop(1, `hsl(215, 25%, ${l}%)`);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
      if (r() < 0.35) {
        // blinds / curtains
        ctx.fillStyle = `rgba(235,225,200,${0.4 + r() * 0.4})`;
        ctx.fillRect(x, y, w, h * (0.2 + r() * 0.5));
      }
      ctx.fillStyle = win.frame;
      ctx.fillRect(x + w / 2 - 1.5, y, 3, h);
    }
    if (kind === 'office' || kind === 'stucco') {
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, f * fh + fh - 6, S, 6); // floor ledge
    }
  }
  return toTexture(c);
}

function roof() {
  const [c, ctx] = canvas(256);
  noise(ctx, 256, '#7b7c7e', 80, 12000, 0.5, 23);
  return toTexture(c);
}

let cache;
export function getTextures() {
  if (cache) return cache;
  cache = {
    asphalt: asphalt(),
    concrete: concrete(),
    ground: ground(),
    grass: grass(),
    roof: roof(),
    facade: {
      glass: facade('glass'),
      office: facade('office'),
      brick: facade('brick'),
      stucco: facade('stucco'),
      modern: facade('modern'),
    },
  };
  return cache;
}

export const FACADE_BAY_M = 3; // metres per bay
export const FACADE_FLOOR_M = 3.5; // metres per floor
export const FACADE_REPEAT = { u: BAYS * FACADE_BAY_M, v: FLOORS * FACADE_FLOOR_M };
