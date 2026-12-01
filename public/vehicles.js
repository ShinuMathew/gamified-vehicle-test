// Procedural vehicles for traffic, parked cars and the player's built-in bodies. Each body is lofted
// through cross-sections along its length: rounded corners in plan, wheel arches cut into the sills,
// a narrower glasshouse (tumblehome) with pillars, windscreen and rear window. A few thousand
// triangles each, so dozens can be on screen. Forward is -Z, up is +Y, +X is the vehicle's right,
// units are metres.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Paint colours weighted roughly like the US car parc.
const PAINT = [
  [0xf2f2f0, 24], [0x111214, 20], [0x8e9196, 16], [0x5b5f66, 12], [0x1d3557, 8],
  [0x8b1e24, 8], [0xb9ad97, 4], [0x2f4a3a, 3], [0x3a6ea5, 3], [0xc2c5c9, 2],
];
export function pickPaint(r) {
  let t = r * PAINT.reduce((a, [, w]) => a + w, 0);
  for (const [c, w] of PAINT) if ((t -= w) <= 0) return c;
  return PAINT[0][0];
}

// L, W: length and width. clear: sill height. round: [front, rear] length of the rounded corners in
// plan; inset: how much narrower the very nose/tail is (fraction of the half width).
// belt: [z, y] top of the lower body (bonnet, waistline, boot lid) from nose (z = -L/2) to tail.
// gh: glasshouse — z: [windscreen base, roof front, roof rear, rear-window base], y: roof height,
//     tumble: roof width / body width, side: z range of the side windows, pillars: B/C pillar z,
//     glassTop: top of the side windows when lower than the roof (bus), back: false for no rear window.
// seams: door shut lines (z). handles: door handle z.
const TYPES = {
  sedan: {
    L: 4.8, W: 1.84, wheelR: 0.34, axles: [-1.45, 1.4], weight: 34, clear: 0.3, round: [0.55, 0.45], inset: 0.2,
    belt: [[-2.4, 0.64], [-2.3, 0.78], [-1.95, 0.85], [-1.05, 0.95], [1.62, 0.99], [2.2, 0.97], [2.4, 0.82]],
    gh: { z: [-1.05, -0.3, 0.75, 1.62], y: 1.44, tumble: 0.8, side: [-0.98, 1.42], pillars: [0.28] },
    seams: [-1.0, 0.3, 1.38], handles: [-0.15, 0.95],
  },
  suv: {
    L: 4.85, W: 1.95, wheelR: 0.39, axles: [-1.5, 1.45], weight: 28, clear: 0.42, round: [0.5, 0.32], inset: 0.17,
    belt: [[-2.42, 0.88], [-2.3, 1.02], [-1.9, 1.09], [-1.25, 1.15], [2.3, 1.17], [2.42, 1.08]],
    gh: { z: [-1.25, -0.52, 2.12, 2.4], y: 1.76, tumble: 0.86, side: [-1.18, 2.15], pillars: [0.38, 1.5] },
    seams: [-1.18, 0.4, 1.45], handles: [-0.3, 1.05],
  },
  pickup: {
    L: 5.7, W: 2.0, wheelR: 0.41, axles: [-1.85, 1.7], weight: 14, clear: 0.5, round: [0.3, 0.12], inset: 0.1,
    belt: [[-2.85, 1.1], [-2.76, 1.18], [-2.4, 1.21], [-1.08, 1.23], [2.85, 1.23]],
    gh: { z: [-1.08, -0.42, 0.6, 0.72], y: 1.86, tumble: 0.86, side: [-1.0, 0.66], pillars: [-0.12] },
    seams: [-1.02, -0.1, 0.7], handles: [-0.25, 0.55],
    bed: [0.78, 2.8],
  },
  van: {
    L: 5.3, W: 2.0, wheelR: 0.37, axles: [-1.7, 1.75], weight: 8, clear: 0.42, round: [0.4, 0.12], inset: 0.1,
    belt: [[-2.65, 0.95], [-2.52, 1.08], [-2.28, 1.16], [2.65, 1.2]],
    gh: { z: [-2.28, -1.5, 2.6, 2.65], y: 2.25, tumble: 0.93, side: [-2.2, -1.05], pillars: [], back: false },
    seams: [-1.0, 0.25, 2.6], handles: [-1.25, 0.4],
  },
  boxtruck: {
    L: 7.6, W: 2.45, wheelR: 0.5, axles: [-2.5, 2.3], weight: 5, clear: 0.6, round: [0.35, 0.05], inset: 0.08,
    belt: [[-3.8, 1.25], [-3.62, 1.45], [-3.45, 1.52], [3.8, 1.52]],
    gh: { z: [-3.45, -3.0, -2.25, -2.2], y: 2.5, tumble: 0.9, side: [-3.4, -2.3], pillars: [], back: false },
    seams: [-2.35], handles: [-2.5],
    cargo: [-2.12, 3.8, 3.45],
  },
  bus: {
    L: 12.2, W: 2.55, wheelR: 0.5, axles: [-3.9, 3.3], weight: 3, clear: 0.36, round: [0.3, 0.2], inset: 0.07,
    belt: [[-6.1, 1.15], [6.1, 1.15]],
    gh: { z: [-6.1, -6.0, 6.0, 6.1], y: 3.1, tumble: 0.97, side: [-5.0, 5.9], pillars: [-3.8, -2.5, -1.2, 0.1, 1.4, 2.7, 4.0, 5.3], glassTop: 2.65, back: false },
    frontGlass: [1.25, 2.75], doors: [-5.8, -4.85, 0.6, 1.6], seams: [], handles: [],
  },
  taxi: {
    L: 4.8, W: 1.84, wheelR: 0.34, axles: [-1.45, 1.4], weight: 6, paint: 0xf2b705, clear: 0.3, round: [0.55, 0.45], inset: 0.2,
    belt: [[-2.4, 0.64], [-2.3, 0.78], [-1.95, 0.85], [-1.05, 0.95], [1.62, 0.99], [2.2, 0.97], [2.4, 0.82]],
    gh: { z: [-1.05, -0.3, 0.75, 1.62], y: 1.44, tumble: 0.8, side: [-0.98, 1.42], pillars: [0.28] },
    seams: [-1.0, 0.3, 1.38], handles: [-0.15, 0.95],
    roofSign: true,
  },
};

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const smooth = (t) => t * t * (3 - 2 * t);

// Smooth curve through [z, y] points (Catmull-Rom, clamped at the ends).
function curveAt(pts, z) {
  if (z <= pts[0][0]) return pts[0][1];
  const n = pts.length;
  if (z >= pts[n - 1][0]) return pts[n - 1][1];
  let i = 0;
  while (i < n - 2 && z > pts[i + 1][0]) i++;
  const t = (z - pts[i][0]) / (pts[i + 1][0] - pts[i][0]);
  const p0 = pts[Math.max(0, i - 1)][1];
  const p1 = pts[i][1];
  const p2 = pts[i + 1][1];
  const p3 = pts[Math.min(n - 1, i + 2)][1];
  const y = 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  return Math.max(Math.min(p1, p2) - 0.03, Math.min(Math.max(p1, p2) + 0.03, y)); // no wild overshoot
}

// The shape of a vehicle type as functions of z (all heights in metres).
function shapeOf(T) {
  const L = T.L;
  const zF = -L / 2;
  const zR = L / 2;
  const R = T.wheelR;
  const Ra = R + 0.07; // arch radius
  const [rf, rr] = T.round;
  const halfW = (z) => {
    let w = T.W / 2;
    const tf = clamp01((zF + rf - z) / rf);
    const tr = clamp01((z - (zR - rr)) / rr);
    w -= (T.W / 2) * T.inset * (1 - Math.sqrt(1 - tf * tf));
    w -= (T.W / 2) * T.inset * 0.7 * (1 - Math.sqrt(1 - tr * tr));
    return w;
  };
  const bottom = (z) => {
    // sills, raised at the bumpers (approach / departure angle), cut away round the wheels
    let y = T.clear + 0.1 * smooth(clamp01((zF + 0.35 - z) / 0.35)) + 0.08 * smooth(clamp01((z - (zR - 0.35)) / 0.35));
    for (const a of T.axles) {
      const dz = Math.abs(z - a);
      if (dz < Ra) y = Math.max(y, R + Math.sqrt(Ra * Ra - dz * dz));
    }
    return y;
  };
  const belt = (z) => curveAt(T.belt, z);
  const gh = T.gh;
  const [g0, g1, g2, g3] = gh.z;
  // Roof line over the glasshouse (null outside it).
  const top = (z) => {
    if (z < g0 || z > g3) return null;
    if (z < g1) {
      const b = belt(g0);
      return b + (gh.y - b) * (1 - (1 - (z - g0) / (g1 - g0)) ** 1.5); // windscreen, rounding into the roof
    }
    if (z <= g2) return gh.y + 0.025 * Math.sin((Math.PI * (z - g1)) / Math.max(0.1, g2 - g1)); // slight roof bow
    const b = belt(g3);
    return gh.y - (gh.y - b) * ((z - g2) / (g3 - g2)) ** 1.5; // rear window
  };
  const crown = (z) => (T.bed && z > T.bed[0] - 0.05 ? 0 : T.L > 6 ? 0.02 : 0.045);
  return { zF, zR, R, Ra, halfW, bottom, belt, top, crown };
}

// Right half of a cross-section at z: 9 points from the bottom centre (P0) round to the top centre (P8).
// P5–P6 is the side window band, P6–P7 the roof rail / A-pillar, P7–P8 the roof or windscreen.
function section(T, S, z) {
  const hw = S.halfW(z);
  const yb = S.bottom(z);
  const belt = S.belt(z);
  const span = belt - yb;
  const pts = [
    [0, yb],
    [hw * 0.88, yb],
    [hw, yb + Math.min(0.1, span * 0.25)],
    [hw, belt - Math.min(0.15, span * 0.35)],
    [hw * 0.965, belt],
  ];
  const ytop = S.top(z);
  let gh = false;
  if (ytop !== null && ytop > belt + 0.03) {
    gh = true;
    const g = T.gh;
    const xg = (y) => hw * lerp(0.95, g.tumble, clamp01((y - belt) / (g.y - belt)));
    const y5 = belt + 0.015;
    const y6 = Math.max(y5, Math.min(ytop - 0.07, g.glassTop ?? Infinity));
    const y7 = Math.max(y6, ytop - 0.015);
    pts.push([xg(y5), y5], [xg(y6), y6], [xg(y7) * 0.95, y7], [0, ytop + (T.L > 6 ? 0 : 0.025)]);
  } else {
    const c = S.crown(z);
    pts.push([hw * 0.84, belt + c * 0.45], [hw * 0.62, belt + c * 0.8], [hw * 0.32, belt + c * 0.96], [0, belt + c]);
  }
  return { pts, gh, ytop, belt, yb, hw };
}

// Index-compacted geometry for a subset of triangles.
function subGeometry(pos, idx) {
  const map = new Map();
  const p = [];
  const out = [];
  for (const i of idx) {
    let n = map.get(i);
    if (n === undefined) {
      n = p.length / 3;
      map.set(i, n);
      p.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    }
    out.push(n);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((p.length / 3) * 2), 2));
  g.setIndex(out);
  g.computeVertexNormals();
  return g;
}

// Lofted body: returns { paint, glass, trim, under } geometries and the shape functions.
const bodyCache = new Map();
function bodyGeometry(type) {
  if (bodyCache.has(type)) return bodyCache.get(type);
  const T = TYPES[type];
  const S = shapeOf(T);
  // stations: every 10 cm, plus extra round each wheel arch so the arches are smooth
  const raw = [];
  for (let z = S.zF; z < S.zR; z += 0.1) raw.push(z);
  for (const a of T.axles) for (let k = 0; k <= 14; k++) raw.push(a - S.Ra * Math.cos((k / 14) * Math.PI));
  raw.sort((a, b) => a - b);
  const zs = [];
  for (const z of raw) if (z > S.zF - 1e-6 && z < S.zR - 0.02 && (!zs.length || z - zs[zs.length - 1] > 0.02)) zs.push(z);
  zs.push(S.zR);

  const N = 16; // ring: P0, P1R..P7R, P8, P7L..P1L
  const pos = [];
  const secs = zs.map((z) => {
    const sec = section(T, S, z);
    const ring = [sec.pts[0]];
    for (let j = 1; j <= 7; j++) ring.push(sec.pts[j]);
    ring.push(sec.pts[8]);
    for (let j = 7; j >= 1; j--) ring.push([-sec.pts[j][0], sec.pts[j][1]]);
    for (const [x, y] of ring) pos.push(x, y, z);
    return { ...sec, ring, z };
  });

  const g = T.gh;
  const nearPillar = (z) => g.pillars.some((p) => Math.abs(z - p) < (T.L > 6 ? 0.06 : 0.08));
  const idx = { paint: [], glass: [], trim: [], under: [], clad: [] };
  for (let k = 0; k < zs.length - 1; k++) {
    const A = secs[k];
    const B = secs[k + 1];
    const zm = (A.z + B.z) / 2;
    for (let j = 0; j < N; j++) {
      const r = j < 8 ? j : 15 - j;
      let mat = 'paint';
      if (r === 0) mat = 'under';
      else if (r === 1) mat = 'clad'; // dark rocker / bumper-bottom cladding; also keeps the side shading crisp
      else if (r === 5 && A.gh && B.gh) {
        const band = Math.min(A.ring[6][1] - A.ring[5][1], B.ring[6][1] - B.ring[5][1]);
        if (zm > g.side[0] && zm < g.side[1] && band > 0.06) mat = nearPillar(zm) ? 'trim' : 'glass';
      } else if (r === 7 && A.gh && B.gh && ((zm >= g.z[0] && zm <= g.z[1]) || (g.back !== false && zm >= g.z[2] && zm <= g.z[3]))) mat = 'glass';
      const a = k * N + j;
      const b = k * N + ((j + 1) % N);
      const c = (k + 1) * N + ((j + 1) % N);
      const d = (k + 1) * N + j;
      idx[mat].push(a, b, c, a, c, d);
    }
  }
  const geos = {};
  for (const [k, list] of Object.entries(idx)) if (list.length) geos[k] = subGeometry(pos, list);

  // End caps (flat): nose and tail.
  const cap = (sec, front) => {
    const p = [];
    const cy = (sec.yb + Math.max(...sec.ring.map((q) => q[1]))) / 2;
    p.push(0, cy, sec.z);
    for (const [x, y] of sec.ring) p.push(x, y, sec.z);
    const ix = [];
    for (let j = 0; j < N; j++) {
      const a = 1 + j;
      const b = 1 + ((j + 1) % N);
      if (front) ix.push(0, b, a);
      else ix.push(0, a, b);
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    gg.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((p.length / 3) * 2), 2));
    gg.setIndex(ix);
    gg.computeVertexNormals();
    return gg;
  };
  geos.paint = mergeGeometries([geos.paint, cap(secs[0], true), cap(secs[secs.length - 1], false)]);
  const out = { geos, S, T };
  bodyCache.set(type, out);
  return out;
}

const shared = {};
function materials() {
  if (shared.glass) return shared;
  shared.glass = new THREE.MeshStandardMaterial({ color: 0x0b1117, metalness: 0.6, roughness: 0.05 });
  shared.black = new THREE.MeshStandardMaterial({ color: 0x141516, roughness: 0.55, metalness: 0.2 }); // gloss-black trim
  shared.plastic = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.85 }); // textured bumper plastic
  shared.under = new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.95 });
  shared.rubber = new THREE.MeshStandardMaterial({ color: 0x171717, roughness: 0.9 });
  shared.rim = new THREE.MeshStandardMaterial({ color: 0xc4c8ce, metalness: 0.95, roughness: 0.25 });
  shared.rimDark = new THREE.MeshStandardMaterial({ color: 0x2b2d31, metalness: 0.7, roughness: 0.45 });
  shared.chrome = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, metalness: 1, roughness: 0.12 });
  shared.head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3d6, emissiveIntensity: 0.9 });
  shared.lens = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.9, roughness: 0.08 }); // headlight housing
  shared.plate = new THREE.MeshStandardMaterial({ color: 0xeef0f2, roughness: 0.5 });
  shared.cargo = new THREE.MeshStandardMaterial({ color: 0xe9e9e6, roughness: 0.6 });
  shared.sign = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffe9a8, emissiveIntensity: 0.6 });
  shared.dest = new THREE.MeshStandardMaterial({ color: 0x1a1200, emissive: 0xffa000, emissiveIntensity: 0.9 });
  shared.wheelGeo = {};
  return shared;
}

// Tyre (with the dark wheel barrel) and alloy face (five spokes, hub, rim lip), axis along X.
function wheelGeo(r) {
  const m = materials();
  if (!m.wheelGeo[r]) {
    const spokes = [];
    for (let k = 0; k < 5; k++) {
      for (const side of [-1, 1]) {
        const s = new THREE.BoxGeometry(0.025, r * 0.13, r * 0.6).translate(side * 0.118, 0, r * 0.32);
        s.rotateX((k * 2 * Math.PI) / 5);
        spokes.push(s);
      }
    }
    for (const side of [-1, 1]) spokes.push(new THREE.CylinderGeometry(r * 0.17, r * 0.17, 0.03, 12).rotateZ(Math.PI / 2).translate(side * 0.12, 0, 0)); // hub
    for (const side of [-1, 1]) spokes.push(new THREE.TorusGeometry(r * 0.66, 0.018, 6, 28).rotateY(Math.PI / 2).translate(side * 0.118, 0, 0)); // rim lip
    m.wheelGeo[r] = {
      // tyre: lathed profile with rounded shoulders, from the rim out to the tread and back
      // tyre: lathed profile with rounded shoulders (rim to tread and back), plus the dark wheel barrel
      tyre: mergeGeometries([
        new THREE.LatheGeometry(
          [[0.64, -0.115], [0.9, -0.12], [0.97, -0.105], [1, -0.075], [1, 0.075], [0.97, 0.105], [0.9, 0.12], [0.64, 0.115]].map(
            ([rr, y]) => new THREE.Vector2(rr * r, y),
          ),
          28,
        ).rotateZ(Math.PI / 2),
        new THREE.CylinderGeometry(r * 0.66, r * 0.66, 0.226, 24).rotateZ(Math.PI / 2),
      ]),
      face: mergeGeometries(spokes),
    };
  }
  return m.wheelGeo[r];
}

export const VEHICLE_TYPES = Object.keys(TYPES);

export function pickVehicleType(r) {
  let t = r * Object.values(TYPES).reduce((a, v) => a + v.weight, 0);
  for (const [k, v] of Object.entries(TYPES)) if ((t -= v.weight) <= 0) return k;
  return 'sedan';
}

export function buildVehicle(type, seed = Math.random()) {
  const T = TYPES[type];
  const m = materials();
  const { geos, S } = bodyGeometry(type);
  const group = new THREE.Group();
  const paintColor = T.paint ?? (type === 'bus' ? [0xf4f4f2, 0x1f4e8c, 0xf2b705][Math.floor(seed * 3)] : pickPaint(seed));
  const paint = new THREE.MeshPhysicalMaterial({ color: paintColor, metalness: 0.5, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1010, emissiveIntensity: 0.5 });
  // Separate left / right indicator materials so turn signals can blink one side.
  const amberL = new THREE.MeshStandardMaterial({ color: 0x553300, emissive: 0xff9a00, emissiveIntensity: 0 });
  const amberR = amberL.clone();
  const glass = m.glass.clone(); // per vehicle, so damage can crack it
  // Parts are collected per material and merged into one mesh each at the end (few draw calls per car).
  const parts = new Map();
  const add = (geo, mat, cast = true) => {
    if (!parts.has(mat)) parts.set(mat, { geos: [], cast: false });
    const e = parts.get(mat);
    e.geos.push(geo);
    e.cast ||= cast;
    return { userData: {} };
  };
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

  add(geos.paint, paint);
  add(geos.glass, glass);
  if (geos.trim) add(geos.trim.clone(), m.black);
  add(geos.under, m.under, false);
  add(geos.clad, m.plastic, false);

  const { zF, zR, R, Ra } = S;
  const beltF = S.belt(zF + 0.02);
  const beltR = S.belt(zR - 0.02);
  const ybF = S.bottom(zF + 0.02);
  const ybR = S.bottom(zR - 0.02);
  const wF = S.halfW(zF);
  const wR = S.halfW(zR);
  const big = T.L > 6;

  // Wheel arch liners: close off the view through the body above the wheels.
  for (const a of T.axles) add(box(T.W - 0.64, Ra + 0.12, Ra * 1.7, 0, R + (Ra - 0.12) / 2 + 0.06, a), m.under, false);

  // Front: grille, lower intake, headlights with indicators, plate.
  const lightY = beltF - (big ? 0.2 : 0.09);
  if (type !== 'bus') {
    add(box(wF * 0.95, Math.min(0.2, (beltF - ybF) * 0.38), 0.04, 0, lightY - 0.04, zF - 0.005), m.black);
    add(box(wF * 1.4, 0.07, 0.04, 0, ybF + 0.12, zF - 0.005), m.plastic);
  }
  for (const x of [-1, 1]) {
    const lx = x * (wF - (big ? 0.32 : 0.26));
    add(box(big ? 0.34 : 0.4, big ? 0.18 : 0.1, 0.05, lx, lightY, zF - 0.01), m.lens, false);
    add(box(big ? 0.24 : 0.28, big ? 0.1 : 0.05, 0.03, lx - x * 0.03, lightY, zF - 0.03), m.head, false);
    const amber = x < 0 ? amberL : amberR; // +x is the vehicle's right (forward is -Z)
    add(box(0.09, 0.07, 0.04, x * (wF - 0.05), lightY, zF - 0.02), amber, false);
    // rear: wrap-round tail lamps with an amber section, side repeater on the front wing
    const tx = x * (wR - (big ? 0.22 : 0.24));
    const ty = big ? 0.85 : beltR - 0.1;
    add(box(big ? 0.22 : 0.42, big ? 0.3 : 0.13, 0.05, tx, ty, zR + 0.012), tail, false);
    add(box(0.03, big ? 0.3 : 0.12, 0.2, x * (S.halfW(zR - 0.12) + 0.004), ty, zR - 0.12), tail, false);
    add(box(big ? 0.22 : 0.14, 0.07, 0.04, tx + (big ? 0 : x * 0.1), ty - (big ? 0.22 : 0.1), zR + 0.012), amber, false);
    add(box(0.03, 0.05, 0.12, x * (S.halfW(zF + 0.75) + 0.008), S.belt(zF + 0.75) - 0.12, zF + 0.75), amber, false);
  }
  add(box(0.32, 0.16, 0.02, 0, ybF + 0.12, zF - 0.025), m.plate, false);
  add(box(0.32, 0.16, 0.02, 0, big ? 0.75 : (ybR + beltR) / 2 + 0.02, zR + 0.012), m.plate, false);
  add(box(wR * 1.6, 0.08, 0.04, 0, ybR + 0.08, zR + 0.005), m.plastic); // rear bumper lower

  // Mirrors on the A-pillar base, door handles and shut lines.
  const g = T.gh;
  const mz = g.z[0] + 0.18;
  for (const x of [-1, 1]) {
    const mw = S.halfW(mz);
    const my = S.belt(mz) + (big ? 0.35 : 0.1);
    add(box(0.12, 0.03, 0.05, x * (mw + 0.04), my - 0.02, mz), m.black);
    add(box(0.09, big ? 0.3 : 0.12, big ? 0.07 : 0.16, x * (mw + 0.12), my, mz + 0.02), big ? m.black : paint);
    for (const hz of T.handles) add(box(0.025, 0.03, 0.14, x * (S.halfW(hz) + 0.008), S.belt(hz) - 0.11, hz), m.black, false);
    for (const sz of T.seams) {
      const yb = S.bottom(sz);
      const yt = S.belt(sz) + (S.top(sz) !== null ? 0 : -0.02);
      add(box(0.006, yt - yb - 0.12, 0.012, x * (S.halfW(sz) + 0.002), (yt + yb) / 2 + 0.04, sz), m.under, false);
    }
  }

  if (T.bed) {
    const [z0, z1] = T.bed;
    // dark bed floor just above the deck, tailgate shut line and top rails
    add(box(T.W - 0.2, 0.02, z1 - z0 - 0.08, 0, S.belt(z0) + 0.012, (z0 + z1) / 2), m.plastic);
    add(box(T.W - 0.3, 0.01, 0.012, 0, S.belt(z1) - 0.08, zR + 0.004), m.under, false);
  }
  if (T.cargo) {
    const [z0, z1, h] = T.cargo;
    const y0 = S.belt(z0);
    add(box(T.W + 0.04, h - y0, z1 - z0, 0, y0 + (h - y0) / 2, (z0 + z1) / 2), m.cargo);
    add(box(T.W + 0.06, 0.08, z1 - z0, 0, y0 + 0.04, (z0 + z1) / 2), m.plastic); // bottom rail
    add(box(0.02, h - y0 - 0.2, 0.012, 0, y0 + (h - y0) / 2, z1 + 0.004), m.under, false); // rear door split
    for (const x of [-1, 1]) add(box(0.1, 0.06, 0.04, x * (T.W / 2 - 0.15), h - 0.1, z1 + 0.01), x < 0 ? amberL : amberR, false);
  }
  if (T.frontGlass) {
    const [y0, y1] = T.frontGlass;
    add(box(wF * 2 - 0.24, y1 - y0, 0.04, 0, (y0 + y1) / 2, zF - 0.01), glass).userData.glass = true;
    add(box(wF * 2 - 0.5, 0.2, 0.03, 0, y1 + 0.15, zF - 0.02), m.dest, false); // destination sign
    add(box(wR * 2 - 0.5, 0.6, 0.03, 0, 2.2, zR + 0.012), glass).userData.glass = true;
  }
  if (T.doors) {
    for (let k = 0; k < T.doors.length; k += 2) {
      const [d0, d1] = [T.doors[k], T.doors[k + 1]];
      add(box(0.02, 2.4, d1 - d0, S.halfW((d0 + d1) / 2) + 0.004, 1.65, (d0 + d1) / 2), glass).userData.glass = true; // kerbside doors
    }
  }
  if (T.roofSign) add(box(0.72, 0.22, 0.26, 0, g.y + 0.15, 0.25), m.sign);

  let body = null;
  for (const [mat, { geos: list, cast }] of parts) {
    const mesh = new THREE.Mesh(list.length > 1 ? mergeGeometries(list) : list[0].clone(), mat);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (mat === glass) mesh.userData.glass = true;
    if (mat === paint) body = mesh;
    group.add(mesh);
  }

  // Wheels: tyre with rounded sidewalls, alloy face, inside the arches.
  const wg = wheelGeo(R);
  const wheels = [];
  for (const z of T.axles) {
    for (const x of [-1, 1]) {
      const spin = new THREE.Group();
      spin.position.set(x * (T.W / 2 - 0.14), R, z);
      const tyre = new THREE.Mesh(wg.tyre, m.rubber);
      tyre.castShadow = true;
      spin.add(tyre, new THREE.Mesh(wg.face, big ? m.rimDark : m.rim));
      group.add(spin);
      wheels.push(spin);
    }
  }

  // soft contact shadow
  const blob = new THREE.Mesh(
    new THREE.PlaneGeometry(T.W + 0.3, T.L + 0.3),
    new THREE.MeshBasicMaterial({ color: 0, transparent: true, opacity: 0.38, depthWrite: false }),
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.02;
  blob.renderOrder = 6;
  group.add(blob);

  return { group, type, length: T.L, width: T.W, wheelR: T.wheelR, wheels, tail, amberL, amberR, body, paint };
}

// Parked cars: mostly everyday cars, a few vans and pickups, the odd taxi.
export function PARKED_MIX(r) {
  if (r < 0.45) return 'sedan';
  if (r < 0.75) return 'suv';
  if (r < 0.86) return 'pickup';
  if (r < 0.95) return 'van';
  return 'taxi';
}

// Each parked vehicle type baked once into a few merged geometries (one per material), so whole streets
// of parked cars render as a handful of InstancedMeshes. Paint is white here and tinted per instance.
let parkedTpl = null;
export function getParkedTemplates() {
  if (parkedTpl) return parkedTpl;
  const m = materials();
  const paintMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
  // Everything that isn't paint or glass (lamps, trim, tyres, wheels, plates) shares one vertex-coloured
  // material, so each parked type is only a handful of instanced meshes.
  const detailMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
  const OFF = { tail: 0x5a0a0a, amber: 0x6b4a10, head: 0xd8dde2 };
  parkedTpl = {};
  for (const type of ['sedan', 'suv', 'pickup', 'van', 'taxi']) {
    const v = buildVehicle(type, 0.5);
    v.group.updateMatrixWorld(true);
    const parts = new Map();
    v.group.traverse((o) => {
      if (!o.isMesh) return;
      let key;
      let mat;
      let colour = null;
      if (o.material === v.paint) [key, mat] = ['paint', paintMat];
      else if (o.material.transparent) [key, mat] = ['blob', o.material];
      else if (o.userData.glass) [key, mat] = ['glass', m.glass];
      else {
        [key, mat] = ['detail', detailMat];
        const which = o.material === v.tail ? 'tail' : o.material === v.amberL || o.material === v.amberR ? 'amber' : o.material === m.head ? 'head' : null;
        colour = new THREE.Color(which ? OFF[which] : o.material.color);
      }
      let g = o.geometry.clone().applyMatrix4(o.matrixWorld);
      if (g.index) g = g.toNonIndexed();
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      if (colour) {
        const n = g.attributes.position.count;
        const c = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) colour.toArray(c, i * 3);
        g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      }
      if (!parts.has(key)) parts.set(key, { mat, geos: [] });
      parts.get(key).geos.push(g);
    });
    parkedTpl[type] = [...parts.entries()].map(([key, { mat, geos }]) => ({ key, mat, geometry: mergeGeometries(geos) }));
  }
  return parkedTpl;
}

// Draws the parked cars near the player: one InstancedMesh per (type, material), refilled every update
// with the closest cars. Every parked car stays solid for collisions regardless (world grid).
export class ParkedField {
  constructor(scene, { radius = 250, cap = 1200 } = {}) {
    this.radius = radius;
    this.cap = cap;
    this.meshes = {};
    const tpl = getParkedTemplates();
    for (const [type, parts] of Object.entries(tpl)) {
      this.meshes[type] = parts.map((part) => {
        const im = new THREE.InstancedMesh(part.geometry, part.mat, cap);
        im.count = 0;
        im.frustumCulled = false;
        im.castShadow = part.key !== 'blob';
        im.receiveShadow = part.key !== 'blob';
        if (part.key === 'blob') im.renderOrder = 6;
        if (part.key === 'paint') im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
        scene.add(im);
        return { key: part.key, im };
      });
    }
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3(1, 1, 1);
    this._c = new THREE.Color();
    this._up = new THREE.Vector3(0, 1, 0);
  }

  update(parkedIter, cx, cz) {
    const counts = {};
    for (const type of Object.keys(this.meshes)) counts[type] = 0;
    const r2 = this.radius * this.radius;
    for (const p of parkedIter) {
      const dx = p.x - cx;
      const dz = p.z - cz;
      if (dx * dx + dz * dz > r2) continue;
      const i = counts[p.type];
      if (i >= this.cap) continue;
      // model faces -Z: heading of (fx, fz) is atan2(fx, -fz); rotation.y = -heading
      this._q.setFromAxisAngle(this._up, -Math.atan2(p.fx, -p.fz));
      this._m.compose(this._p.set(p.x, 0, p.z), this._q, this._s);
      for (const { key, im } of this.meshes[p.type]) {
        im.setMatrixAt(i, this._m);
        if (key === 'paint') im.setColorAt(i, this._c.setHex(p.color));
      }
      counts[p.type] = i + 1;
    }
    for (const [type, list] of Object.entries(this.meshes)) {
      for (const { im } of list) {
        im.count = counts[type];
        // upload only the instances in use, not the whole capacity
        for (const attr of [im.instanceMatrix, im.instanceColor]) {
          if (!attr) continue;
          attr.clearUpdateRanges?.();
          attr.addUpdateRange?.(0, Math.max(1, im.count) * attr.itemSize);
          attr.needsUpdate = true;
        }
      }
    }
  }
}
