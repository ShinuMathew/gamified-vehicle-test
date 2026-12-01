// Streams OpenStreetMap vector tiles (OpenMapTiles schema via OpenFreeMap) around the car and
// turns them into a drivable Three.js city: roads with lane markings, sidewalks, crosswalks,
// textured buildings, parks, water, street lights and trees. Also answers spatial queries
// (nearest road, road name, building collision) for the game.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import Pbf from 'pbf';
import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import { getTextures, FACADE_REPEAT } from './textures.js';
import { getTreeKit } from './trees.js';
import { PARKED_MIX, pickPaint } from './vehicles.js';

export const M_PER_DEG = 111_320;
const Z = 14;
const LOAD_RADIUS = 1200;
const UNLOAD_RADIUS = 2800;
const CELL = 32;
const TILEJSON = 'https://tiles.openfreemap.org/planet';

export const ORDER = { ground: 0, grass: 1, water: 2, sidewalk: 3, road: 4, marking: 5 };

const NON_DRIVABLE = new Set(['path', 'rail', 'transit', 'ferry', 'cable_car', 'aerialway', 'pier', 'bridge_pier', 'track']);
const SIDEWALK = new Set(['primary', 'secondary', 'tertiary', 'minor']);
const CENTER_LINE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const EDGE_LINE = new Set(['motorway', 'trunk', 'primary']);
const STREET_LIGHT = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
const STREET_TREE = new Set(['tertiary', 'minor']);
const GRASS_CLASSES = new Set(['grass', 'wood', 'farmland', 'wetland', 'park', 'garden', 'pitch', 'golf_course', 'cemetery']);
const SIDEWALK_W = 3.5;
const WHITE = [0.92, 0.92, 0.9];
const YELLOW = [0.93, 0.72, 0.18];

// Lateral offset (m, to the right of travel) of the driving line on a road. Two-way streets with kerbside
// parking keep traffic clear of the parked cars.
export function laneCenterOffset(hw, oneway, parking) {
  if (oneway) return 0;
  return parking ? Math.max(1.4, hw - 3.25) : hw * 0.5;
}

// ---------------------------------------------------------------------------
// Traffic signals (inferred: junctions where 2+ tertiary-or-bigger roads meet)
// Two phases share a 34 s cycle: A green 0–13 s, amber 13–16, all-red 16–17; B green 17–30, amber 30–33,
// all-red 33–34. Each junction has its own offset so the city isn't in lock-step.
// ---------------------------------------------------------------------------
const SIGNAL_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
export const SIGNAL_CYCLE = 34;

// Which phase a direction of travel (dx, dz) belongs to at junction j.
export function signalAxis(j, dx, dz) {
  const a = Math.atan2(dx, dz);
  return Math.abs(Math.cos(a - j.axisA)) > Math.SQRT1_2 ? 'A' : 'B';
}

// Road hierarchy used for right of way at unsignalised junctions.
export const ROAD_RANK = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, minor: 1, service: 0, track: 0 };

// The arm of junction j that traffic travelling along (fx, fz) arrives from (the arm pointing back at it).
export function approachArm(j, fx, fz) {
  let best = null;
  let bestDot = 0.5;
  for (const a of j.arms) {
    const d = -(a.ox * fx + a.oz * fz);
    if (d > bestDot) [best, bestDot] = [a, d];
  }
  return best;
}

export function signalState(j, axis, tSec) {
  const t = (((tSec + j.offset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  if (axis === 'A') return t < 13 ? 'green' : t < 16 ? 'amber' : 'red';
  return t >= 17 && t < 30 ? 'green' : t >= 30 && t < 33 ? 'amber' : 'red';
}

// Half-width of the part of a road that's driven on (kerbside parking takes ~2.2 m each side).
export function drivableHalfWidth(hw, parking) {
  return parking ? Math.max(1.8, hw - 2.2) : hw;
}

const KERB_H = 0.15;
const KERB_W = 0.3;
const PARK_OFF = 1.05; // parked car centre, inwards from the kerb

// Default US posted limits by road class (OpenMapTiles carries no maxspeed tag).
export function speedLimitMph(cls, ramp = false) {
  if (ramp) return 35;
  return { motorway: 65, trunk: 55, primary: 40, secondary: 35, tertiary: 30, minor: 25, service: 15, track: 15, raceway: 65, busway: 25 }[cls] ?? 25;
}

export function roadHalfWidth(cls, oneway, ramp) {
  if (ramp) return 2.9;
  if (oneway) return ({ motorway: 5.8, trunk: 5.8, primary: 5.4, secondary: 5.2, tertiary: 5.2, minor: 4.8, service: 2.4 }[cls] ?? 3);
  return ({ motorway: 7.5, trunk: 7, primary: 7, secondary: 6.2, tertiary: 5.6, minor: 5, service: 2.4, raceway: 5, busway: 3.5 }[cls] ?? 3);
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------
class Buf {
  constructor(colors = false) {
    this.pos = [];
    this.uv = [];
    this.nrm = [];
    this.col = colors ? [] : null;
  }
  v(x, y, z, u, w, nx = 0, ny = 1, nz = 0, c = null) {
    this.pos.push(x, y, z);
    this.uv.push(u, w);
    this.nrm.push(nx, ny, nz);
    if (this.col) this.col.push(c[0], c[1], c[2]);
  }
  get empty() {
    return this.pos.length === 0;
  }
  // Make every triangle face up (+Y) so flat layers light correctly with front-face culling.
  faceUp() {
    const { pos, uv, col } = this;
    const swap = (arr, size, i, j) => {
      for (let k = 0; k < size; k++) {
        const t = arr[i * size + k];
        arr[i * size + k] = arr[j * size + k];
        arr[j * size + k] = t;
      }
    };
    for (let t = 0; t < pos.length / 9; t++) {
      const a = t * 3;
      const ax = pos[a * 3], az = pos[a * 3 + 2];
      const bx = pos[a * 3 + 3], bz = pos[a * 3 + 5];
      const cx = pos[a * 3 + 6], cz = pos[a * 3 + 8];
      if ((bz - az) * (cx - ax) - (bx - ax) * (cz - az) < 0) {
        swap(pos, 3, a + 1, a + 2);
        swap(uv, 2, a + 1, a + 2);
        if (col) swap(col, 3, a + 1, a + 2);
      }
    }
    return this;
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.col) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

// Flat quad on the ground (a→b→c→d around), planar UVs scaled by `uvScale` metres.
function flatQuad(buf, a, b, c, d, color, uvScale = 1, y = 0) {
  for (const p of [a, b, c, a, c, d]) buf.v(p[0], y, p[1], p[0] / uvScale, p[1] / uvScale, 0, 1, 0, color);
}

function liangBarsky(ax, ay, bx, by, E) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  for (const [p, q] of [
    [-dx, ax],
    [dx, E - ax],
    [-dy, ay],
    [dy, E - ay],
  ]) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return [t0, t1];
}

// Clip a polyline to the tile square so neighbouring tiles meet exactly at the border.
function clipLine(line, E) {
  const out = [];
  let cur = null;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const c = liangBarsky(a.x, a.y, b.x, b.y, E);
    if (!c) {
      cur = null;
      continue;
    }
    const [t0, t1] = c;
    const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0, orig: t0 === 0 };
    const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1, orig: t1 === 1 };
    if (!cur || t0 > 0) {
      cur = [p0];
      out.push(cur);
    }
    cur.push(p1);
    if (t1 < 1) cur = null;
  }
  return out.filter((l) => l.length >= 2);
}

// Sutherland–Hodgman clip of a ring to the tile square.
function clipRing(ring, E) {
  let pts = ring;
  const edges = [
    (p) => p.x >= 0,
    (p) => p.x <= E,
    (p) => p.y >= 0,
    (p) => p.y <= E,
  ];
  const inter = [
    (a, b) => ({ x: 0, y: a.y + ((b.y - a.y) * (0 - a.x)) / (b.x - a.x) }),
    (a, b) => ({ x: E, y: a.y + ((b.y - a.y) * (E - a.x)) / (b.x - a.x) }),
    (a, b) => ({ x: a.x + ((b.x - a.x) * (0 - a.y)) / (b.y - a.y), y: 0 }),
    (a, b) => ({ x: a.x + ((b.x - a.x) * (E - a.y)) / (b.y - a.y), y: E }),
  ];
  for (let e = 0; e < 4 && pts.length; e++) {
    const inside = edges[e];
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i];
      const prev = pts[(i + pts.length - 1) % pts.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(inter[e](prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(inter[e](prev, cur));
    }
    pts = out;
  }
  return pts;
}

function openRing(r) {
  if (r.length > 1 && r[0].x === r[r.length - 1].x && r[0].y === r[r.length - 1].y) return r.slice(0, -1);
  return r;
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, z1] = ring[i];
    const [x2, z2] = ring[(i + 1) % ring.length];
    a += x1 * z2 - x2 * z1;
  }
  return a / 2;
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function hash(n) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// A road polyline in local metres with cumulative lengths and per-segment normals.
function makeLine(pts) {
  const cum = [0];
  const nrm = [];
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dz = pts[i][1] - pts[i - 1][1];
    const len = Math.hypot(dx, dz) || 1e-6;
    cum.push(cum[i - 1] + len);
    nrm.push([-dz / len, dx / len]);
  }
  return { pts, cum, nrm, length: cum[cum.length - 1] };
}

// Vector tiles simplify geometry, so a straight avenue often loses the vertices it shared with the
// streets that cross it or end on it: the junction is visible but not in the road graph. Recover them
// geometrically — where segments of two different at-grade roads cross, or a road ends on another —
// insert a shared vertex into both and register it as a junction node.
function findHiddenJunctions(roads, nodes) {
  const CELL = 24;
  const grid = new Map();
  const segs = [];
  roads.forEach((road, ri) => {
    if (road.bridge || (road.cls === 'motorway' && !road.ramp)) return;
    const pts = road.line.pts;
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, az] = pts[k];
      const [bx, bz] = pts[k + 1];
      const seg = { ri, k, ax, az, bx, bz };
      const i = segs.push(seg) - 1;
      for (let gx = Math.floor(Math.min(ax, bx) / CELL); gx <= Math.floor(Math.max(ax, bx) / CELL); gx++) {
        for (let gz = Math.floor(Math.min(az, bz) / CELL); gz <= Math.floor(Math.max(az, bz) / CELL); gz++) {
          const key = gx * 100003 + gz;
          let list = grid.get(key);
          if (!list) grid.set(key, (list = []));
          list.push(i);
        }
      }
    }
  });

  // Known junction nodes by position, so a recovered junction reuses an existing node where there is one.
  const nodeGrid = new Map();
  const nkey = (x, z) => Math.floor(x / 4) * 100003 + Math.floor(z / 4);
  const addNode = (node) => {
    const k = nkey(node.x, node.z);
    if (!nodeGrid.has(k)) nodeGrid.set(k, []);
    nodeGrid.get(k).push(node);
  };
  for (const n of nodes.values()) addNode(n);
  const nodeNear = (x, z, r) => {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const n of nodeGrid.get((Math.floor(x / 4) + dx) * 100003 + Math.floor(z / 4) + dz) || []) {
          if (Math.hypot(n.x - x, n.z - z) < r) return n;
        }
      }
    }
    return null;
  };

  const inserts = new Map(); // road index → [{ k, t, x, z, node }]
  const seen = new Set();
  const SNAP = 1.0; // metres: a road that stops this close to another still meets it
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const P = segs[list[a]];
        const Q = segs[list[b]];
        if (P.ri === Q.ri) continue;
        const pairKey = list[a] < list[b] ? `${list[a]}:${list[b]}` : `${list[b]}:${list[a]}`;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const rx = P.bx - P.ax, rz = P.bz - P.az;
        const sx = Q.bx - Q.ax, sz = Q.bz - Q.az;
        const den = rx * sz - rz * sx;
        if (Math.abs(den) < 1e-6) continue; // parallel
        const lp = Math.hypot(rx, rz), lq = Math.hypot(sx, sz);
        const qx = Q.ax - P.ax, qz = Q.az - P.az;
        const t = (qx * sz - qz * sx) / den;
        const u = (qx * rz - qz * rx) / den;
        if (t < -SNAP / lp || t > 1 + SNAP / lp || u < -SNAP / lq || u > 1 + SNAP / lq) continue;
        // Overshoot past a segment end only counts at the road's own end (a T), not at an inner vertex.
        const outside = (tt, seg, len) => {
          const pts = roads[seg.ri].line.pts;
          if (tt < 0) return seg.k !== 0;
          if (tt > 1) return seg.k + 1 !== pts.length - 1;
          return false;
        };
        if (outside(t, P, lp) || outside(u, Q, lq)) continue;
        const tc = Math.max(0, Math.min(1, t));
        const x = P.ax + rx * tc;
        const z = P.az + rz * tc;
        let node = nodeNear(x, z, 2.5);
        if (!node) {
          node = { x, z, deg: 0, endpoint: false, hw: 0, sidewalk: false, roads: 0, recovered: true };
          nodes.set(`r${x.toFixed(1)},${z.toFixed(1)}`, node);
          addNode(node);
        }
        for (const [seg, tt] of [[P, t], [Q, u]]) {
          if (!inserts.has(seg.ri)) inserts.set(seg.ri, []);
          inserts.get(seg.ri).push({ k: seg.k, t: Math.max(0, Math.min(1, tt)), x, z, node });
        }
      }
    }
  }

  for (const [ri, list] of inserts) {
    const road = roads[ri];
    const { pts: old, cum } = road.line;
    // Every vertex, old and new, keyed by arc length along the road.
    const verts = old.map((p, idx) => ({ s: cum[idx], p, node: road.nodes.find((n) => n.idx === idx)?.node ?? null, orig: true }));
    const known = new Set(road.nodes.map((n) => n.node));
    for (const ins of list) {
      const sPos = cum[ins.k] + ins.t * (cum[ins.k + 1] - cum[ins.k]);
      let best = null;
      for (const v of verts) if (Math.abs(v.s - sPos) < 1.2 && (!best || Math.abs(v.s - sPos) < Math.abs(best.s - sPos))) best = v;
      if (best) best.node ??= ins.node;
      else verts.push({ s: sPos, p: [ins.x, ins.z], node: ins.node, orig: false });
    }
    verts.sort((p, q) => p.s - q.s);
    const pts = verts.map((v) => v.p);
    const fresh = [];
    verts.forEach((v, idx) => {
      if (!v.node || fresh.some((n) => n.node === v.node)) return;
      if (!known.has(v.node)) {
        const end = idx === 0 || idx === verts.length - 1;
        v.node.deg += end ? 1 : 2;
        v.node.endpoint ||= end;
        v.node.roads++;
        v.node.hw = Math.max(v.node.hw, road.hw);
        v.node.sidewalk ||= SIDEWALK.has(road.cls) && !road.ramp;
      }
      fresh.push({ idx, node: v.node });
    });
    road.nodes = fresh;
    road.line = makeLine(pts);
  }
}

export function pointAt(line, s) {
  const { pts, cum } = line;
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < s) i++;
  const t = (s - cum[i]) / (cum[i + 1] - cum[i] || 1);
  return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t, i];
}

// Paint a stripe along the line between s0 and s1 at lateral offset `off`.
function stripe(buf, line, s0, s1, off, w, color) {
  const { pts, cum, nrm } = line;
  s0 = Math.max(0, s0);
  s1 = Math.min(line.length, s1);
  if (s1 - s0 < 0.05) return;
  for (let i = 0; i < pts.length - 1; i++) {
    if (cum[i + 1] <= s0 || cum[i] >= s1) continue;
    const a = Math.max(s0, cum[i]);
    const b = Math.min(s1, cum[i + 1]);
    const L = cum[i + 1] - cum[i] || 1;
    const ta = (a - cum[i]) / L;
    const tb = (b - cum[i]) / L;
    const [nx, nz] = nrm[i];
    const ax = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * ta;
    const az = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * ta;
    const bx = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * tb;
    const bz = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * tb;
    const o1 = off - w / 2;
    const o2 = off + w / 2;
    flatQuad(buf, [ax + nx * o1, az + nz * o1], [bx + nx * o1, bz + nz * o1], [bx + nx * o2, bz + nz * o2], [ax + nx * o2, az + nz * o2], color);
  }
}

// Road surface ribbon with mitred joints. UV u spans the width, v runs along the road (8 m repeat).
function ribbon(buf, line, hw, planar = 0) {
  const { pts, cum, nrm } = line;
  const n = pts.length;
  const L = [];
  const R = [];
  for (let i = 0; i < n; i++) {
    const n1 = nrm[Math.max(0, i - 1)];
    const n2 = nrm[Math.min(nrm.length - 1, i)];
    let mx = n1[0] + n2[0];
    let mz = n1[1] + n2[1];
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml;
    mz /= ml;
    const scale = Math.min(2.5, 1 / Math.max(0.4, mx * n2[0] + mz * n2[1]));
    const o = hw * scale;
    L.push([pts[i][0] + mx * o, pts[i][1] + mz * o]);
    R.push([pts[i][0] - mx * o, pts[i][1] - mz * o]);
  }
  const uw = (2 * hw) / 8;
  for (let i = 0; i < n - 1; i++) {
    const v0 = cum[i] / 8;
    const v1 = cum[i + 1] / 8;
    const quad = [
      [L[i], 0, v0],
      [L[i + 1], 0, v1],
      [R[i + 1], uw, v1],
      [L[i], 0, v0],
      [R[i + 1], uw, v1],
      [R[i], uw, v0],
    ];
    for (const [p, u, v] of quad) {
      if (planar) buf.v(p[0], 0, p[1], p[0] / planar, p[1] / planar);
      else buf.v(p[0], 0, p[1], u, v);
    }
  }
}

// Raised kerb on both edges of a road between s0 and s1: a vertical face towards the road and a top.
function kerb(buf, line, s0, s1, hw) {
  const { pts, cum, nrm } = line;
  s0 = Math.max(0, s0);
  s1 = Math.min(line.length, s1);
  if (s1 - s0 < 0.5) return;
  for (let i = 0; i < pts.length - 1; i++) {
    if (cum[i + 1] <= s0 || cum[i] >= s1) continue;
    const L = cum[i + 1] - cum[i] || 1;
    const ta = (Math.max(s0, cum[i]) - cum[i]) / L;
    const tb = (Math.min(s1, cum[i + 1]) - cum[i]) / L;
    const [nx, nz] = nrm[i];
    const ax = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * ta;
    const az = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * ta;
    const bx = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * tb;
    const bz = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * tb;
    for (const sd of [1, -1]) {
      const o1 = sd * hw;
      const o2 = sd * (hw + KERB_W);
      const A1 = [ax + nx * o1, az + nz * o1];
      const B1 = [bx + nx * o1, bz + nz * o1];
      const A2 = [ax + nx * o2, az + nz * o2];
      const B2 = [bx + nx * o2, bz + nz * o2];
      const fnx = -nx * sd;
      const fnz = -nz * sd;
      // face towards the road
      for (const [p, y] of [[A1, 0], [B1, 0], [B1, KERB_H], [A1, 0], [B1, KERB_H], [A1, KERB_H]]) buf.v(p[0], y, p[1], p[0] / 2, y, fnx, 0, fnz);
      // top
      for (const p of [A1, B1, B2, A1, B2, A2]) buf.v(p[0], KERB_H, p[1], p[0] / 2, p[1] / 2, 0, 1, 0);
    }
  }
}

function disc(buf, x, z, r, uvScale, segs = 20) {
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const p1 = [x + Math.cos(a0) * r, z + Math.sin(a0) * r];
    const p2 = [x + Math.cos(a1) * r, z + Math.sin(a1) * r];
    for (const p of [[x, z], p1, p2]) buf.v(p[0], 0, p[1], p[0] / uvScale, p[1] / uvScale);
  }
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------
function makePropGeometry() {
  const pole = new THREE.CylinderGeometry(0.08, 0.13, 8, 8).translate(0, 4, 0);
  const arm = new THREE.BoxGeometry(2.4, 0.1, 0.1).translate(1.2, 7.85, 0);
  const lamp = new THREE.BoxGeometry(0.7, 0.16, 0.32).translate(2.3, 7.75, 0);
  const light = mergeGeometries([pole, arm, lamp]);
  return { light };
}

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------
export class World {
  constructor(scene) {
    this.scene = scene;
    this.tiles = new Map();
    this.origin = null;
    this.template = null;
    this.generation = 0;
    this.queue = Promise.resolve();
    this.props = makePropGeometry();

    const t = getTextures();
    const flat = (opts, order) => {
      const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, depthWrite: false, ...opts });
      m.userData.order = order;
      return m;
    };
    this.mat = {
      road: flat({ map: t.asphalt, roughness: 0.88 }, ORDER.road),
      junction: flat({ map: t.asphalt, roughness: 0.88 }, ORDER.road),
      sidewalk: flat({ map: t.concrete }, ORDER.sidewalk),
      marking: flat({ vertexColors: true, roughness: 0.55 }, ORDER.marking),
      grass: flat({ map: t.grass }, ORDER.grass),
      water: flat({ color: 0x3d6f8e, roughness: 0.12, metalness: 0.3 }, ORDER.water),
      roof: new THREE.MeshStandardMaterial({ map: t.roof, roughness: 0.9, vertexColors: true }),
      facade: Object.fromEntries(
        Object.entries(t.facade).map(([k, map]) => [
          k,
          new THREE.MeshStandardMaterial({
            map,
            vertexColors: true,
            roughness: k === 'glass' ? 0.12 : k === 'modern' ? 0.45 : 0.88,
            metalness: k === 'glass' ? 0.55 : k === 'modern' ? 0.25 : 0,
          }),
        ]),
      ),
      light: new THREE.MeshStandardMaterial({ color: 0x4a4f55, roughness: 0.5, metalness: 0.6 }),
      kerb: new THREE.MeshStandardMaterial({ color: 0xc9c4ba, roughness: 0.9, side: THREE.DoubleSide }),
    };
  }

  async init() {
    const tj = await (await fetch(TILEJSON)).json();
    this.template = tj.tiles[0];
  }

  setOrigin(lat, lon) {
    this.generation++;
    for (const tile of this.tiles.values()) this.dropTile(tile);
    this.tiles.clear();
    this.origin = { lat, lon, kx: M_PER_DEG * Math.cos((lat * Math.PI) / 180) };
  }

  toLocal(lat, lon) {
    return [(lon - this.origin.lon) * this.origin.kx, -(lat - this.origin.lat) * M_PER_DEG];
  }

  toLatLon(x, z) {
    return [this.origin.lat - z / M_PER_DEG, this.origin.lon + x / this.origin.kx];
  }

  tileOf(lat, lon) {
    const n = 2 ** Z;
    const x = Math.floor(((lon + 180) / 360) * n);
    const r = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    return [x, y];
  }

  tileLonLat(tx, ty, fx = 0, fy = 0) {
    const n = 2 ** Z;
    const lon = ((tx + fx) / n) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + fy)) / n))) * 180) / Math.PI;
    return [lat, lon];
  }

  isReady(lat, lon) {
    const [x, y] = this.tileOf(lat, lon);
    return this.tiles.get(`${x}/${y}`)?.state === 'ready';
  }

  get loading() {
    let n = 0;
    for (const t of this.tiles.values()) if (t.state !== 'ready' && t.state !== 'error') n++;
    return n;
  }

  // Load tiles near the car, nearest first; drop far ones.
  update(lat, lon) {
    if (!this.template || !this.origin) return;
    const dLat = LOAD_RADIUS / M_PER_DEG;
    const dLon = LOAD_RADIUS / this.origin.kx;
    const [x0, y0] = this.tileOf(lat + dLat, lon - dLon);
    const [x1, y1] = this.tileOf(lat - dLat, lon + dLon);
    const [cx, cz] = this.toLocal(lat, lon);
    const wanted = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = `${x}/${y}`;
        if (this.tiles.has(key)) continue;
        const [la, lo] = this.tileLonLat(x, y, 0.5, 0.5);
        const [tx, tz] = this.toLocal(la, lo);
        wanted.push({ key, x, y, d: Math.hypot(tx - cx, tz - cz) });
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    for (const w of wanted) this.loadTile(w.x, w.y);

    for (const tile of this.tiles.values()) {
      if (tile.state !== 'ready') continue;
      const b = tile.bounds;
      const dx = Math.max(b.minX - cx, 0, cx - b.maxX);
      const dz = Math.max(b.minZ - cz, 0, cz - b.maxZ);
      if (Math.hypot(dx, dz) > UNLOAD_RADIUS) {
        this.dropTile(tile);
        this.tiles.delete(tile.key);
      }
    }
  }

  loadTile(x, y) {
    const key = `${x}/${y}`;
    const gen = this.generation;
    const [aLat, aLon] = this.tileLonLat(x, y);
    const [bLat, bLon] = this.tileLonLat(x + 1, y + 1);
    const [ax, az] = this.toLocal(aLat, aLon);
    const [bx, bz] = this.toLocal(bLat, bLon);
    const tile = {
      key,
      x,
      y,
      state: 'loading',
      group: new THREE.Group(),
      grid: new Map(),
      walkways: [],
      trees: [],
      lanes: [],
      bounds: { minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) },
    };
    this.tiles.set(key, tile);
    const url = this.template.replace('{z}', Z).replace('{x}', x).replace('{y}', y);
    const data = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`tile ${key}: HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    // Build one tile at a time so the frame rate stays smooth.
    this.queue = this.queue
      .then(() => data)
      .then(async (buf) => {
        if (gen !== this.generation) return;
        tile.state = 'building';
        await this.buildTile(tile, new VectorTile(new Pbf(buf)), gen);
        if (gen !== this.generation) return this.dropTile(tile);
        this.scene.add(tile.group);
        tile.state = 'ready';
      })
      .catch((err) => {
        if (err !== ABORT) console.warn(err);
        tile.state = 'error';
        setTimeout(() => {
          if (this.tiles.get(key) === tile) this.tiles.delete(key); // retry on a later update
        }, 5000);
      });
  }

  dropTile(tile) {
    this.scene.remove(tile.group);
    tile.group.traverse((o) => o.geometry?.dispose());
  }

  // -------------------------------------------------------------------------
  // Spatial index
  // -------------------------------------------------------------------------
  gridAdd(tile, item, minX, minZ, maxX, maxZ) {
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz++) {
        const k = `${cx},${cz}`;
        let cell = tile.grid.get(k);
        if (!cell) tile.grid.set(k, (cell = []));
        cell.push(item);
      }
    }
  }

  *nearby(x, z, r) {
    const seen = new Set();
    for (const tile of this.tiles.values()) {
      if (tile.state !== 'ready' && tile.state !== 'building') continue;
      const b = tile.bounds;
      if (x < b.minX - r || x > b.maxX + r || z < b.minZ - r || z > b.maxZ + r) continue;
      for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
        for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) {
          const cell = tile.grid.get(`${cx},${cz}`);
          if (!cell) continue;
          for (const it of cell) {
            if (seen.has(it)) continue;
            seen.add(it);
            yield it;
          }
        }
      }
    }
  }

  static segDist(x, z, s) {
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const len2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / len2));
    const px = s.ax + t * dx;
    const pz = s.az + t * dz;
    return [Math.hypot(x - px, z - pz), px, pz];
  }

  // Nearest drivable road; `score(dist, seg)` (lower wins) lets callers prefer certain classes.
  nearestRoad(x, z, r = 30, score = (d, s) => d - s.hw) {
    let best = null;
    for (const it of this.nearby(x, z, r)) {
      if (it.type !== 'road') continue;
      const [d, px, pz] = World.segDist(x, z, it);
      if (d > r) continue;
      const sc = score(d, it);
      if (sc !== null && (!best || sc < best.score)) best = { score: sc, d, px, pz, seg: it };
    }
    return best;
  }

  roadName(x, z, cls) {
    let best = null;
    for (const it of this.nearby(x, z, 40)) {
      if (it.type !== 'name') continue;
      const [d] = World.segDist(x, z, it);
      const sc = d - (it.cls === cls ? 15 : 0);
      if (d < 40 && (!best || sc < best.sc)) best = { sc, name: it.name };
    }
    return best?.name ?? '';
  }

  // What (if anything) the point (x, z) runs into: 'building', 'tree' or 'pole'. `pad` widens round obstacles.
  hitObstacle(x, z, pad = 0) {
    for (const it of this.nearby(x, z, 1.5)) {
      if (it.type === 'parked') {
        const rx = x - it.x;
        const rz = z - it.z;
        const along = rx * it.fx + rz * it.fz;
        const lat = -rx * it.fz + rz * it.fx;
        if (Math.abs(along) < it.hl + pad * 0.5 && Math.abs(lat) < it.hw + pad * 0.5) return 'parked_vehicle';
        continue;
      }
      if (it.type === 'tree' || it.type === 'pole') {
        if (Math.hypot(x - it.x, z - it.z) < it.r + pad) return it.type;
      } else if (it.type === 'building') {
        if (x < it.minX || x > it.maxX || z < it.minZ || z > it.maxZ) continue;
        if (pointInRing(x, z, it.ring)) return 'building';
      }
    }
    return null;
  }

  // Sidewalk paths (road centre-lines + half width) for pedestrians.
  *walkways() {
    for (const tile of this.tiles.values()) {
      if (tile.state !== 'ready') continue;
      for (const w of tile.walkways) yield w;
    }
  }

  insideBuilding(x, z) {
    for (const it of this.nearby(x, z, 0)) {
      if (it.type !== 'building') continue;
      if (x < it.minX || x > it.maxX || z < it.minZ || z > it.maxZ) continue;
      if (pointInRing(x, z, it.ring)) return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Tile → meshes
  // -------------------------------------------------------------------------
  async buildTile(tile, vt, gen) {
    let t0 = performance.now();
    const breathe = async () => {
      if (performance.now() - t0 > 6) {
        await yieldToBrowser();
        t0 = performance.now();
        if (gen !== this.generation) throw ABORT;
      }
    };
    const n = 2 ** Z;
    const kx = this.origin.kx;
    const lat0 = this.origin.lat;
    const lon0 = this.origin.lon;
    const proj = (E) => (p) => {
      const lon = ((tile.x + p.x / E) / n) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + p.y / E)) / n))) * 180) / Math.PI;
      return [(lon - lon0) * kx, -(lat - lat0) * M_PER_DEG];
    };
    const L = vt.layers;
    const group = tile.group;

    // ---- Roads: collect polylines and the junction graph ----
    const roads = [];
    const nodes = new Map();
    if (L.transportation) {
      const layer = L.transportation;
      const P = proj(layer.extent);
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        const p = f.properties;
        if (NON_DRIVABLE.has(p.class) || p.brunnel === 'tunnel' || f.type !== 2) continue;
        const oneway = p.oneway === 1 || p.oneway === -1;
        const hw = roadHalfWidth(p.class, oneway, p.ramp === 1);
        for (const line of f.loadGeometry()) {
          for (const piece of clipLine(line, layer.extent)) {
            const pts = piece.map(P);
            const road = { line: makeLine(pts), cls: p.class, hw, oneway, ramp: p.ramp === 1, bridge: p.brunnel === 'bridge', nodes: [] };
            if (road.line.length < 0.5) continue;
            piece.forEach((pt, idx) => {
              if (!pt.orig) return;
              const k = `${pt.x},${pt.y}`;
              let node = nodes.get(k);
              if (!node) nodes.set(k, (node = { x: pts[idx][0], z: pts[idx][1], deg: 0, endpoint: false, hw: 0, sidewalk: false, roads: 0 }));
              const end = idx === 0 || idx === piece.length - 1;
              node.deg += end ? 1 : 2;
              node.endpoint ||= end;
              node.roads++;
              node.hw = Math.max(node.hw, hw);
              node.sidewalk ||= SIDEWALK.has(p.class) && !road.ramp;
              road.nodes.push({ idx, node });
            });
            roads.push(road);
          }
        }
        await breathe();
      }
    }

    findHiddenJunctions(roads, nodes);

    // ---- Traffic signals: arms (outgoing directions) per junction, then pick signalised ones ----
    for (const road of roads) {
      const pts = road.line.pts;
      for (const { idx, node } of road.nodes) {
        if (node.deg < 3) continue;
        node.arms ??= [];
        const push = (k) => {
          const dx = pts[k][0] - pts[idx][0];
          const dz = pts[k][1] - pts[idx][1];
          const l = Math.hypot(dx, dz) || 1;
          node.arms.push({ ox: dx / l, oz: dz / l, cls: road.cls, hw: road.hw });
        };
        if (idx > 0) push(idx - 1);
        if (idx < pts.length - 1) push(idx + 1);
      }
    }
    tile.signals = [];
    for (const node of nodes.values()) {
      if (!node.arms || node.arms.length < 3) continue;
      const major = node.arms.filter((a) => SIGNAL_CLASSES.has(a.cls));
      if (major.length < 2) continue;
      const j = {
        kind: 'signal',
        x: node.x,
        z: node.z,
        r: node.hw + 1.5,
        axisA: Math.atan2(major[0].ox, major[0].oz),
        offset: hash(Math.floor(node.x * 31 + node.z * 17)) * SIGNAL_CYCLE,
        arms: node.arms,
      };
      node.signal = node.ctl = j;
      tile.signals.push(j);
      this.gridAdd(tile, { type: 'signal', j }, j.x - j.r - 3, j.z - j.r - 3, j.x + j.r + 3, j.z + j.r + 3);
    }

    // ---- Unsignalised junctions: right of way from the road hierarchy (US practice) ----
    // A through road of the highest class keeps priority and the side roads get stop signs (minor/service)
    // or yield signs (bigger roads). Where no road dominates — equal minor streets, or a single bigger arm —
    // it's an all-way stop: everyone stops, then goes in arrival order.
    tile.controls = [];
    for (const node of nodes.values()) {
      if (!node.arms || node.arms.length < 3 || node.signal) continue;
      const ranks = node.arms.map((a) => ROAD_RANK[a.cls] ?? 1);
      const max = Math.max(...ranks);
      const priority = ranks.filter((r) => r === max).length >= 2 && ranks.some((r) => r < max);
      const j = {
        kind: priority ? 'priority' : 'allway',
        x: node.x,
        z: node.z,
        r: node.hw + 1.5,
        arms: node.arms.map((a, i) => ({ ...a, ctl: priority && ranks[i] === max ? 'main' : !priority || ranks[i] <= 1 ? 'stop' : 'yield' })),
        waiters: new Map(), // traffic car → time it came to a stop at the line
      };
      node.ctl = j;
      tile.controls.push(j);
      this.gridAdd(tile, { type: 'ctl', j }, j.x - j.r - 3, j.z - j.r - 3, j.x + j.r + 3, j.z + j.r + 3);
    }

    // ---- Road names ----
    if (L.transportation_name) {
      const layer = L.transportation_name;
      const P = proj(layer.extent);
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        const name = f.properties['name:en'] || f.properties.name;
        if (!name || f.type !== 2) continue;
        for (const line of f.loadGeometry()) {
          for (const piece of clipLine(line, layer.extent)) {
            const pts = piece.map(P);
            for (let j = 0; j < pts.length - 1; j++) {
              const s = { type: 'name', name, cls: f.properties.class, ax: pts[j][0], az: pts[j][1], bx: pts[j + 1][0], bz: pts[j + 1][1] };
              this.gridAdd(tile, s, Math.min(s.ax, s.bx), Math.min(s.az, s.bz), Math.max(s.ax, s.bx), Math.max(s.az, s.bz));
            }
          }
        }
      }
    }

    const roadBuf = new Buf();
    const junctionBuf = new Buf();
    const sideBuf = new Buf();
    const markBuf = new Buf(true);
    const kerbBuf = new Buf();
    const parked = [];
    const lights = [];
    const trees = [];

    for (const road of roads) {
      const { line, hw, cls } = road;
      const { pts } = line;
      const sidewalk = SIDEWALK.has(cls) && !road.ramp;
      const parking = sidewalk && (cls === 'minor' || cls === 'tertiary') && line.length > 20;
      // index for queries
      for (let j = 0; j < pts.length - 1; j++) {
        const s = { type: 'road', cls, hw, oneway: road.oneway, parking, ax: pts[j][0], az: pts[j][1], bx: pts[j + 1][0], bz: pts[j + 1][1] };
        this.gridAdd(tile, s, Math.min(s.ax, s.bx) - hw, Math.min(s.az, s.bz) - hw, Math.max(s.ax, s.bx) + hw, Math.max(s.az, s.bz) + hw);
      }
      ribbon(roadBuf, line, hw);
      if (sidewalk) ribbon(sideBuf, line, hw + SIDEWALK_W, 6);
      if (sidewalk && line.length > 25) {
        const junctions = road.nodes.filter((n) => n.node.ctl).map((n) => ({ s: line.cum[n.idx], j: n.node.ctl }));
        tile.walkways.push({ line, hw, tile, junctions });
      }
      // Drivable lanes for traffic, with their endpoints indexed so cars can route between roads.
      if (cls !== 'service' && cls !== 'track' && line.length > 4) {
        const lane = { line, hw, oneway: road.oneway, cls, tile, parking };
        lane.signals = road.nodes.filter((n) => n.node.signal).map((n) => ({ s: line.cum[n.idx], j: n.node.signal }));
        lane.junctions = road.nodes.filter((n) => n.node.ctl).map((n) => ({ s: line.cum[n.idx], j: n.node.ctl }));
        lane.rank = ROAD_RANK[cls] ?? 1;
        tile.lanes.push(lane);
        for (const atStart of [true, false]) {
          const [ex, ez] = pts[atStart ? 0 : pts.length - 1];
          this.gridAdd(tile, { type: 'end', x: ex, z: ez, lane, atStart }, ex - 1, ez - 1, ex + 1, ez + 1);
        }
      }

      // Intersections along this road: keep paint out of them and add crosswalks.
      const junctions = road.nodes.filter((n) => n.node.deg >= 3).map((n) => ({ s: line.cum[n.idx], node: n.node }));
      const skip = [];
      for (const j of junctions) {
        const inner = j.node.hw + 0.8;
        const walk = SIDEWALK.has(cls) && !road.ramp && cls !== 'motorway';
        const clear = inner + (walk ? 4.4 : 1.5);
        skip.push([j.s - clear, j.s + clear]);
        if (walk) {
          for (const [a, b] of [
            [j.s + inner, j.s + inner + 3],
            [j.s - inner - 3, j.s - inner],
          ]) {
            if (a < 0 || b > line.length) continue;
            for (let o = -hw + 0.7; o <= hw - 0.6; o += 1.2) stripe(markBuf, line, a, b, o, 0.6, WHITE);
            // Stop line across the approaching (right-hand) lanes. Line normals point to the right of travel.
            const stopS = a < j.s ? a - 0.6 : b + 0.6;
            if (!road.oneway) stripe(markBuf, line, stopS - 0.2, stopS + 0.2, a < j.s ? hw / 2 : -hw / 2, hw - 0.3, WHITE);
          }
        }
      }
      const spans = [[0, line.length]];
      for (const [a, b] of skip) {
        for (let k = spans.length - 1; k >= 0; k--) {
          const [s0, s1] = spans[k];
          if (b <= s0 || a >= s1) continue;
          spans.splice(k, 1, ...[[s0, a], [b, s1]].filter(([u, v]) => v - u > 0.5));
        }
      }
      if (sidewalk) {
        for (const [a, b] of spans) kerb(kerbBuf, line, a, b, hw);
      }
      if (parking) {
        // Kerbside parking is patchy: some block faces are empty (hydrants, driveways, no-parking
        // zones), the rest are about a third full — roughly 1 in 5 spaces taken overall.
        for (const [a, b] of spans) {
          const [mx, mz] = pointAt(line, (a + b) / 2);
          for (const sd of [1, -1]) {
            if (hash(Math.floor(mx * 0.37 + mz * 0.53 + sd * 17)) < 0.4) continue; // this block face: no parking
          for (let s0 = a + 4.5; s0 < b - 4.5; s0 += 6.2) {
              const [px, pz, i] = pointAt(line, s0);
              const hh = hash(Math.floor(px * 13.7 + pz * 7.1 + sd * 3));
              if (hh > 0.34) continue; // ~1 in 3 spaces taken on the faces that allow parking
              const [nx, nz] = line.nrm[i];
              const o = sd * (hw - PARK_OFF);
              const seg = line.pts;
              let tx = seg[i + 1][0] - seg[i][0];
              let tz = seg[i + 1][1] - seg[i][1];
              const tl = Math.hypot(tx, tz) || 1;
              tx = (tx / tl) * sd; // cars face the direction of travel on their side
              tz = (tz / tl) * sd;
              const x = px + nx * o;
              const z = pz + nz * o;
              const type = PARKED_MIX(hash(Math.floor(px * 3.3 + pz * 5.9 + sd)));
              parked.push({ x, z, fx: tx, fz: tz, type, color: type === 'taxi' ? 0xf2b705 : pickPaint(hash(Math.floor(px * 9.1 - pz * 2.7 + sd * 11))) });
            }
          }
        }
      }
      const solid = (off, w, color) => spans.forEach(([a, b]) => stripe(markBuf, line, a, b, off, w, color));
      const dashed = (off, w, color) =>
        spans.forEach(([a, b]) => {
          for (let s = Math.floor(a / 12) * 12; s < b; s += 12) stripe(markBuf, line, Math.max(a, s), Math.min(b, s + 3), off, w, color);
        });

      if (cls !== 'service' && !road.ramp) {
        if (!road.oneway && CENTER_LINE.has(cls)) {
          solid(0.17, 0.12, YELLOW);
          solid(-0.17, 0.12, YELLOW);
        }
        if (road.oneway) {
          const eff = drivableHalfWidth(hw, parking);
          const lanes = Math.max(1, Math.round((2 * eff) / 3.6));
          for (let k = 1; k < lanes; k++) dashed(-eff + (k * 2 * eff) / lanes, 0.13, WHITE);
        } else if (CENTER_LINE.has(cls)) {
          const lanes = Math.max(1, Math.floor(hw / 3.4));
          for (let k = 1; k < lanes; k++) {
            dashed((k * hw) / lanes, 0.13, WHITE);
            dashed((-k * hw) / lanes, 0.13, WHITE);
          }
        }
        if (EDGE_LINE.has(cls)) {
          solid(hw - 0.35, 0.15, road.oneway && cls === 'motorway' ? YELLOW : WHITE);
          solid(-hw + 0.35, 0.15, WHITE);
        }
      }

      // Street furniture on the sidewalks.
      if (sidewalk && (STREET_LIGHT.has(cls) || STREET_TREE.has(cls))) {
        const step = STREET_LIGHT.has(cls) ? 30 : 13;
        let side = 1;
        for (let s = step / 2; s < line.length; s += step) {
          if (skip.some(([a, b]) => s > a - 2 && s < b + 2)) continue;
          const [px, pz, i] = pointAt(line, s);
          const [nx, nz] = line.nrm[i];
          if (STREET_LIGHT.has(cls)) {
            const o = side * (hw + 0.7);
            lights.push([px + nx * o, pz + nz * o, Math.atan2(nz * side, -nx * side)]);
            side = -side;
          }
          if (STREET_TREE.has(cls) || cls === 'secondary') {
            for (const sd of [1, -1]) {
              const h = hash(Math.floor(px * 7 + pz * 13 + sd * 5));
              if (h < 0.25) continue;
              const o = sd * (hw + 2.0 + h * 0.6);
              trees.push([px + nx * o, pz + nz * o, 0.8 + h * 0.4, 'street', h]);
            }
          }
        }
      }
      await breathe();
    }

    // Junction plates fill the gaps between ribbons that meet at angles.
    for (const node of nodes.values()) {
      if (node.deg < 2 || !(node.endpoint || node.deg >= 3) || node.roads < 2) continue;
      disc(junctionBuf, node.x, node.z, node.hw * 1.02, 8);
      if (node.sidewalk) disc(sideBuf, node.x, node.z, node.hw + SIDEWALK_W, 6);
    }

    // ---- Buildings ----
    const wallBufs = {};
    const roofBuf = new Buf(true);
    if (L.building) {
      const layer = L.building;
      const E = layer.extent;
      const P = proj(E);
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        const p = f.properties;
        if (p.hide_3d || f.type !== 3) continue;
        const h = Math.max(3, p.render_height ?? 8);
        const minH = p.render_min_height ?? 0;
        if (h - minH < 1) continue;
        for (const poly of classifyRings(f.loadGeometry())) {
          const outerT = openRing(poly[0]);
          if (outerT.length < 3) continue;
          let sx = 0;
          let sy = 0;
          for (const q of outerT) {
            sx += q.x;
            sy += q.y;
          }
          sx /= outerT.length;
          sy /= outerT.length;
          if (sx < 0 || sx >= E || sy < 0 || sy >= E) continue; // owned by the neighbouring tile
          const rings = poly.map((r) => openRing(r).map(P)).filter((r) => r.length >= 3);
          const seed = hash(Math.floor(sx * 4099 + sy * 7 + tile.x * 131 + tile.y));
          this.addBuilding(tile, rings, h, minH, seed, p.colour, wallBufs, roofBuf);
        }
        await breathe();
      }
    }

    // ---- Parks, grass and water ----
    const grassBuf = new Buf();
    const waterBuf = new Buf();
    const polyLayer = async (layer, buf, accept, treeDensity = 0) => {
      if (!layer) return;
      const E = layer.extent;
      const P = proj(E);
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        if (f.type !== 3 || !accept(f.properties)) continue;
        for (const poly of classifyRings(f.loadGeometry())) {
          const rings = poly.map((r) => clipRing(openRing(r), E).map(P)).filter((r) => r.length >= 3);
          if (!rings.length || !rings[0]) continue;
          const contour = rings[0].map(([x, z]) => new THREE.Vector2(x, z));
          const holes = rings.slice(1).map((r) => r.map(([x, z]) => new THREE.Vector2(x, z)));
          const all = contour.concat(...holes);
          for (const tri of THREE.ShapeUtils.triangulateShape(contour, holes)) {
            for (const k of tri) buf.v(all[k].x, 0, all[k].y, all[k].x / 10, all[k].y / 10);
          }
          if (treeDensity) {
            const area = Math.abs(signedArea(rings[0]));
            const count = Math.min(400, Math.floor((area / 400) * treeDensity));
            let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
            for (const [x, z] of rings[0]) {
              minX = Math.min(minX, x);
              maxX = Math.max(maxX, x);
              minZ = Math.min(minZ, z);
              maxZ = Math.max(maxZ, z);
            }
            for (let k = 0; k < count * 2 && trees.length < 3500; k++) {
              const x = minX + hash(k * 31 + i * 7 + 1) * (maxX - minX);
              const z = minZ + hash(k * 17 + i * 13 + 2) * (maxZ - minZ);
              if (pointInRing(x, z, rings[0])) trees.push([x, z, 0.85 + hash(k + i) * 0.6, 'park', hash(k * 3 + i)]);
            }
          }
        }
        await breathe();
      }
    };
    await polyLayer(L.park, grassBuf, () => true, 1);
    await polyLayer(L.landcover, grassBuf, (p) => GRASS_CLASSES.has(p.class) || GRASS_CLASSES.has(p.subclass), 0.5);
    await polyLayer(L.water, waterBuf, (p) => p.brunnel !== 'tunnel');

    // ---- Meshes ----
    const addFlat = (buf, mat) => {
      if (buf.empty) return;
      const m = new THREE.Mesh(buf.faceUp().geometry(), mat);
      m.renderOrder = mat.userData.order;
      m.receiveShadow = true;
      group.add(m);
    };
    addFlat(grassBuf, this.mat.grass);
    addFlat(waterBuf, this.mat.water);
    addFlat(sideBuf, this.mat.sidewalk);
    addFlat(junctionBuf, this.mat.junction);
    addFlat(roadBuf, this.mat.road);
    addFlat(markBuf, this.mat.marking);
    if (!kerbBuf.empty) {
      const m = new THREE.Mesh(kerbBuf.geometry(), this.mat.kerb);
      m.receiveShadow = true;
      group.add(m);
    }
    // Keep parked cars that don't touch a building (narrow real streets are widened to standard widths),
    // register them as obstacles; ParkedField draws the ones near the car.
    if (tile.signals.length) this.buildSignals(tile, group);
    if (tile.controls.length) this.buildSigns(tile, group);

    tile.parked = parked.filter((p) => {
      for (const [a, b] of [[2.4, 0.95], [2.4, -0.95], [-2.4, 0.95], [-2.4, -0.95], [0, 0]]) {
        if (this.insideBuilding(p.x + p.fx * a - p.fz * b, p.z + p.fz * a + p.fx * b)) return false;
      }
      return true;
    });
    for (const p of tile.parked) {
      this.gridAdd(tile, { type: 'parked', x: p.x, z: p.z, fx: p.fx, fz: p.fz, hl: 2.45, hw: 0.98 }, p.x - 2.6, p.z - 2.6, p.x + 2.6, p.z + 2.6);
    }

    for (const [kind, buf] of Object.entries(wallBufs)) {
      const m = new THREE.Mesh(buf.geometry(), this.mat.facade[kind]);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }
    if (!roofBuf.empty) {
      const m = new THREE.Mesh(roofBuf.geometry(), this.mat.roof);
      m.castShadow = m.receiveShadow = true;
      group.add(m);
    }

    // Props (instanced). Skip trees that would stand inside a building.
    const goodTrees = trees.filter(([x, z]) => !this.insideBuilding(x, z));
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    if (lights.length) {
      const im = new THREE.InstancedMesh(this.props.light, this.mat.light, lights.length);
      lights.forEach(([x, z, rot], i) => im.setMatrixAt(i, m4.compose(new THREE.Vector3(x, 0, z), q.setFromAxisAngle(up, rot), new THREE.Vector3(1, 1, 1))));
      im.castShadow = true;
      group.add(im);
    }
    for (const [x, z] of lights) this.gridAdd(tile, { type: 'pole', x, z, r: 0.18 }, x - 1, z - 1, x + 1, z + 1);

    // Trees are drawn by TreeField (level of detail around the car); here we just record them.
    if (goodTrees.length) {
      const palmy = this.origin.lat < 34.3; // palms in LA, Miami, Phoenix…; broadleaf elsewhere
      const kit = getTreeKit();
      const col = new THREE.Color();
      for (const [x, z, sc, kind, h] of goodTrees) {
        const v = palmy && h < (kind === 'street' ? 0.6 : 0.3) ? 3 : Math.floor(h * 997) % 3;
        m4.compose(new THREE.Vector3(x, 0, z), q.setFromAxisAngle(up, h * 40), new THREE.Vector3(sc, sc * (0.9 + h * 0.25), sc));
        col.setRGB(0.85 + h * 0.25, 0.9 + h * 0.15, 0.8 + h * 0.15);
        tile.trees.push({ x, z, v, m: Float32Array.from(m4.elements), c: [col.r, col.g, col.b] });
        this.gridAdd(tile, { type: 'tree', x, z, r: kit.variants[v].trunkR * sc }, x - 1, z - 1, x + 1, z + 1);
      }
    }
  }

  *lanes() {
    for (const tile of this.tiles.values()) if (tile.state === 'ready') yield* tile.lanes;
  }

  // Lane endpoints within `r` metres of (x, z) — i.e. the roads that continue from a junction.
  connections(x, z, r = 2.5) {
    const out = [];
    for (const it of this.nearby(x, z, r)) {
      if (it.type === 'end' && it.lane.tile.state === 'ready' && Math.hypot(it.x - x, it.z - z) < r) out.push(it);
    }
    return out;
  }

  // Signalised junctions within r metres of (x, z).
  signalsNear(x, z, r = 30) {
    const out = [];
    for (const it of this.nearby(x, z, r)) if (it.type === 'signal' && it.j && !out.includes(it.j)) out.push(it.j);
    return out;
  }

  // Signal heads: a pole + housing on the near-right corner of each approach, with three lamps whose
  // colours are refreshed from the junction's phase (updateSignals).
  buildSignals(tile, group) {
    const heads = [];
    for (const j of tile.signals) {
      for (const arm of j.arms) {
        // Traffic approaches along -arm (its right-hand side is (arm.oz, -arm.ox)). As in the US, the head
        // stands on the far-right corner across the junction, facing the approaching drivers.
        const rx = arm.oz;
        const rz = -arm.ox;
        const x = j.x - arm.ox * (j.r + 0.5) + rx * (arm.hw + 0.9);
        const z = j.z - arm.oz * (j.r + 0.5) + rz * (arm.hw + 0.9);
        heads.push({ x, z, face: Math.atan2(arm.ox, arm.oz), j, axis: signalAxis(j, -arm.ox, -arm.oz) });
        this.gridAdd(tile, { type: 'pole', x, z, r: 0.15 }, x - 1, z - 1, x + 1, z + 1);
      }
    }
    if (!heads.length) return;
    const kit = (this.signalKit ??= {
      pole: new THREE.CylinderGeometry(0.07, 0.09, 3.6, 8).translate(0, 1.8, 0),
      head: new THREE.BoxGeometry(0.34, 0.95, 0.24).translate(0, 3.95, 0),
      lens: new THREE.CircleGeometry(0.11, 14),
      metal: new THREE.MeshStandardMaterial({ color: 0x2b2e33, roughness: 0.6, metalness: 0.4 }),
      housing: new THREE.MeshStandardMaterial({ color: 0x1c1f12, roughness: 0.7 }),
      lensMat: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    });
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const poles = new THREE.InstancedMesh(kit.pole, kit.metal, heads.length);
    const housings = new THREE.InstancedMesh(kit.head, kit.housing, heads.length);
    const lenses = new THREE.InstancedMesh(kit.lens, kit.lensMat, heads.length * 3);
    lenses.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(heads.length * 9), 3);
    const lensInfo = [];
    heads.forEach((h, i) => {
      q.setFromAxisAngle(up, h.face);
      m4.compose(new THREE.Vector3(h.x, 0, h.z), q, one);
      poles.setMatrixAt(i, m4);
      housings.setMatrixAt(i, m4);
      ['red', 'amber', 'green'].forEach((color, k) => {
        const local = new THREE.Matrix4().makeTranslation(0, 4.25 - k * 0.3, 0.125);
        lenses.setMatrixAt(i * 3 + k, m4.clone().multiply(local));
        lensInfo.push({ j: h.j, axis: h.axis, color });
      });
    });
    for (const im of [poles, housings, lenses]) im.computeBoundingSphere();
    poles.castShadow = housings.castShadow = true;
    group.add(poles, housings, lenses);
    tile.signalLenses = { mesh: lenses, info: lensInfo };
  }

  // Stop / yield signs on the near-right corner of every controlled approach of an unsignalised junction.
  buildSigns(tile, group) {
    const signs = { stop: [], yield: [] };
    for (const j of tile.controls) {
      for (const arm of j.arms) {
        if (arm.ctl === 'main') continue;
        const rx = arm.oz; // right-hand side of traffic arriving along -arm
        const rz = -arm.ox;
        const x = j.x + arm.ox * (j.r + 1.6) + rx * (arm.hw + 0.7);
        const z = j.z + arm.oz * (j.r + 1.6) + rz * (arm.hw + 0.7);
        signs[arm.ctl].push({ x, z, face: Math.atan2(arm.ox, arm.oz) });
        this.gridAdd(tile, { type: 'pole', x, z, r: 0.08 }, x - 1, z - 1, x + 1, z + 1);
      }
    }
    const kit = (this.signKit ??= (() => {
      const face = (draw) => {
        const c = document.createElement('canvas');
        c.width = c.height = 128;
        draw(c.getContext('2d'));
        const t = new THREE.CanvasTexture(c);
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        return new THREE.MeshStandardMaterial({ map: t, alphaTest: 0.5, roughness: 0.5 });
      };
      const poly = (g, n, r, rot) => {
        g.beginPath();
        for (let i = 0; i < n; i++) {
          const a = rot + (i * 2 * Math.PI) / n;
          g[i ? 'lineTo' : 'moveTo'](64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
        }
        g.closePath();
      };
      return {
        pole: new THREE.CylinderGeometry(0.035, 0.035, 2.25, 6).translate(0, 1.12, 0),
        plate: new THREE.PlaneGeometry(0.76, 0.76).translate(0, 2.3, 0.045),
        back: new THREE.CircleGeometry(0.36, 8, Math.PI / 8).rotateY(Math.PI).translate(0, 2.3, 0.04),
        metal: new THREE.MeshStandardMaterial({ color: 0x8d9196, roughness: 0.5, metalness: 0.6 }),
        backMat: new THREE.MeshStandardMaterial({ color: 0x9a9da1, roughness: 0.6, metalness: 0.4 }),
        stop: face((g) => {
          poly(g, 8, 63, Math.PI / 8);
          g.fillStyle = '#fff';
          g.fill();
          poly(g, 8, 57, Math.PI / 8);
          g.fillStyle = '#c8102e';
          g.fill();
          g.fillStyle = '#fff';
          g.font = 'bold 34px Helvetica, Arial, sans-serif';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('STOP', 64, 66);
        }),
        yield: face((g) => {
          g.beginPath();
          g.moveTo(4, 14);
          g.lineTo(124, 14);
          g.lineTo(64, 118);
          g.closePath();
          g.fillStyle = '#c8102e';
          g.fill();
          g.beginPath();
          g.moveTo(30, 29);
          g.lineTo(98, 29);
          g.lineTo(64, 88);
          g.closePath();
          g.fillStyle = '#fff';
          g.fill();
        }),
      };
    })());
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    for (const kind of ['stop', 'yield']) {
      const list = signs[kind];
      if (!list.length) continue;
      const poles = new THREE.InstancedMesh(kit.pole, kit.metal, list.length);
      const plates = new THREE.InstancedMesh(kit.plate, kit[kind], list.length);
      const backs = new THREE.InstancedMesh(kit.back, kit.backMat, list.length);
      list.forEach((sg, i) => {
        q.setFromAxisAngle(up, sg.face);
        m4.compose(new THREE.Vector3(sg.x, 0, sg.z), q, one);
        for (const im of [poles, plates, backs]) im.setMatrixAt(i, m4);
      });
      for (const im of [poles, plates, backs]) im.computeBoundingSphere();
      poles.castShadow = plates.castShadow = true;
      group.add(poles, plates, backs);
    }
  }

  // Unsignalised controlled junctions (stop / yield / all-way) within r metres of (x, z).
  controlsNear(x, z, r = 30) {
    const out = [];
    for (const it of this.nearby(x, z, r)) if (it.type === 'ctl' && !out.includes(it.j)) out.push(it.j);
    return out;
  }

  // Light the lamps for the current phase of every loaded signal.
  updateSignals(tSec) {
    const LIT = { red: [1, 0.12, 0.1], amber: [1, 0.6, 0.05], green: [0.2, 1, 0.45] };
    const DIM = [0.08, 0.08, 0.07];
    for (const tile of this.tiles.values()) {
      const L = tile.signalLenses;
      if (tile.state !== 'ready' || !L) continue;
      const arr = L.mesh.instanceColor.array;
      L.info.forEach((info, i) => {
        const on = signalState(info.j, info.axis, tSec) === info.color;
        arr.set(on ? LIT[info.color] : DIM, i * 3);
      });
      L.mesh.instanceColor.needsUpdate = true;
    }
  }

  *parked() {
    for (const tile of this.tiles.values()) if (tile.state === 'ready' && tile.parked) yield* tile.parked;
  }

  *trees() {
    for (const tile of this.tiles.values()) if (tile.state === 'ready') yield* tile.trees;
  }

  addBuilding(tile, rings, h, minH, seed, colour, wallBufs, roofBuf) {
    // Facade style by height, with some variety.
    let kind;
    if (h >= 60) kind = seed < 0.7 ? 'glass' : 'modern';
    else if (h >= 25) kind = seed < 0.35 ? 'glass' : seed < 0.6 ? 'modern' : 'office';
    else if (h >= 10) kind = seed < 0.45 ? 'brick' : seed < 0.8 ? 'office' : 'stucco';
    else kind = seed < 0.55 ? 'stucco' : 'brick';
    const buf = (wallBufs[kind] ??= new Buf(true));

    const tint = new THREE.Color(colour && /^#?[0-9a-f]{6}$/i.test(colour) ? (colour[0] === '#' ? colour : `#${colour}`) : 0xffffff);
    tint.lerp(new THREE.Color(1, 1, 1), 0.55);
    const v = 0.85 + seed * 0.3;
    const c = [Math.min(1, tint.r * v), Math.min(1, tint.g * v), Math.min(1, tint.b * v)];
    const roofC = [0.75 + seed * 0.2, 0.75 + seed * 0.2, 0.76 + seed * 0.2];

    const { u: RU, v: RV } = FACADE_REPEAT;
    rings.forEach((ring, ri) => {
      const A = signedArea(ring);
      const outwardSign = (A > 0 ? 1 : -1) * (ri === 0 ? 1 : -1);
      let perim = 0;
      for (let i = 0; i < ring.length; i++) {
        const [ax, az] = ring[i];
        const [bx, bz] = ring[(i + 1) % ring.length];
        const dx = bx - ax;
        const dz = bz - az;
        const len = Math.hypot(dx, dz);
        if (len < 0.01) continue;
        const nx = (dz / len) * outwardSign;
        const nz = (-dx / len) * outwardSign;
        const u0 = perim / RU;
        const u1 = (perim + len) / RU;
        perim += len;
        const v0 = minH / RV;
        const v1 = h / RV;
        // winding so the face points along (nx, nz)
        const tri = -dz * nx + dx * nz >= 0;
        const A0 = [ax, minH, az, u0, v0];
        const B0 = [bx, minH, bz, u1, v0];
        const B1 = [bx, h, bz, u1, v1];
        const A1 = [ax, h, az, u0, v1];
        const order = tri ? [A0, B0, B1, A0, B1, A1] : [A0, B1, B0, A0, A1, B1];
        for (const p of order) buf.v(p[0], p[1], p[2], p[3], p[4], nx, 0, nz, c);
      }
    });

    // Flat roof
    const contour = rings[0].map(([x, z]) => new THREE.Vector2(x, z));
    const holes = rings.slice(1).map((r) => r.map(([x, z]) => new THREE.Vector2(x, z)));
    const all = contour.concat(...holes);
    for (const t of THREE.ShapeUtils.triangulateShape(contour, holes)) {
      const [a, b, d] = t.map((k) => all[k]);
      const up = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x) < 0; // y-up face in x/z
      for (const p of up ? [a, b, d] : [a, d, b]) roofBuf.v(p.x, h, p.y, p.x / 12, p.y / 12, 0, 1, 0, roofC);
    }

    // Collision footprint (ground-level parts only)
    if (minH < 2) {
      const ring = rings[0];
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of ring) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      this.gridAdd(tile, { type: 'building', ring, minX, maxX, minZ, maxZ }, minX, minZ, maxX, maxZ);
    }
  }
}

const ABORT = new Error('aborted');

// Yield to the event loop without setTimeout's 4 ms clamp (or background-tab timer throttling).
const yieldChannel = new MessageChannel();
const yieldQueue = [];
yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
function yieldToBrowser() {
  return new Promise((resolve) => {
    yieldQueue.push(resolve);
    yieldChannel.port2.postMessage(0);
  });
}
