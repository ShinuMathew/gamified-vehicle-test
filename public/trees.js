// Procedural trees: bark trunks with branches and crowns made of alpha-cut leaf-cluster cards.
// Several broadleaf shapes plus a palm. Each variant is one bark + one foliage geometry, drawn
// with InstancedMesh per tile.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvasTex(c, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// A dense cluster of individual leaves with a ragged, natural silhouette.
function leafClusterTexture(seed, hue) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  const r = rng(seed);
  // twigs
  ctx.strokeStyle = 'rgba(70,52,36,0.9)';
  for (let i = 0; i < 14; i++) {
    ctx.lineWidth = 1 + r() * 2;
    ctx.beginPath();
    ctx.moveTo(S / 2, S / 2);
    const a = r() * Math.PI * 2;
    ctx.lineTo(S / 2 + Math.cos(a) * S * 0.4, S / 2 + Math.sin(a) * S * 0.4);
    ctx.stroke();
  }
  for (let i = 0; i < 1500; i++) {
    // gaussian-ish distribution, denser in the middle
    const ang = r() * Math.PI * 2;
    const rad = Math.pow(r(), 0.65) * S * 0.46;
    const x = S / 2 + Math.cos(ang) * rad;
    const y = S / 2 + Math.sin(ang) * rad;
    const len = 9 + r() * 12;
    const w = len * (0.38 + r() * 0.15);
    const light = 16 + r() * 26 + (1 - rad / (S * 0.46)) * -6 + (y < S / 2 ? 6 : 0);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(r() * Math.PI * 2);
    ctx.fillStyle = `hsl(${hue + (r() - 0.5) * 16}, ${38 + r() * 22}%, ${light}%)`;
    ctx.beginPath();
    ctx.ellipse(0, 0, len / 2, w / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `hsla(${hue}, 40%, ${light + 10}%, 0.5)`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(-len / 2, 0);
    ctx.lineTo(len / 2, 0);
    ctx.stroke();
    ctx.restore();
  }
  return canvasTex(c);
}

function frondTexture() {
  const W = 128;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  const r = rng(99);
  ctx.strokeStyle = '#6b6a3a';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.stroke();
  for (let y = 10; y < H; y += 6) {
    const len = (W / 2 - 4) * Math.sin((y / H) * Math.PI * 0.9 + 0.15);
    for (const side of [-1, 1]) {
      ctx.strokeStyle = `hsl(${85 + r() * 20}, ${35 + r() * 20}%, ${20 + r() * 18}%)`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(W / 2, y);
      ctx.lineTo(W / 2 + side * len, y + 18 + r() * 8);
      ctx.stroke();
    }
  }
  return canvasTex(c);
}

function barkTexture(palm = false) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext('2d');
  const r = rng(palm ? 7 : 3);
  ctx.fillStyle = palm ? '#7d6b55' : '#5a4a3c';
  ctx.fillRect(0, 0, 128, 256);
  if (palm) {
    for (let y = 0; y < 256; y += 10) {
      ctx.fillStyle = `rgba(40,30,20,${0.3 + r() * 0.3})`;
      ctx.fillRect(0, y, 128, 3);
    }
  } else {
    for (let i = 0; i < 140; i++) {
      ctx.strokeStyle = `rgba(${20 + r() * 40},${15 + r() * 30},${10 + r() * 20},${0.4 + r() * 0.4})`;
      ctx.lineWidth = 1 + r() * 3;
      const x = r() * 128;
      ctx.beginPath();
      ctx.moveTo(x, r() * 256);
      ctx.lineTo(x + (r() - 0.5) * 8, r() * 256);
      ctx.stroke();
    }
  }
  return canvasTex(c, true);
}

function branch(from, to, r0, r1) {
  const dir = new THREE.Vector3().subVectors(to, from);
  const len = dir.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, 7, 1, true);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
  g.translate(from.x, from.y, from.z);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * len * 0.8);
  return g;
}

// One leaf card, emitted twice with opposite windings so both sides light from the same outward normal.
function card(size, pos, rot, center, tint) {
  const p = new THREE.PlaneGeometry(size, size);
  p.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(rot));
  p.translate(pos.x, pos.y, pos.z);
  const n = new THREE.Vector3().subVectors(pos, center).normalize();
  n.y = n.y * 0.6 + 0.4; // bias up so canopies read lit from the sky
  n.normalize();
  const g = p.toNonIndexed();
  const back = g.clone();
  const bp = back.attributes.position;
  const buv = back.attributes.uv;
  for (let i = 0; i < bp.count; i += 3) {
    for (const attr of [bp, buv]) {
      const a = attr.array;
      const s = attr.itemSize;
      for (let k = 0; k < s; k++) {
        const t = a[(i + 1) * s + k];
        a[(i + 1) * s + k] = a[(i + 2) * s + k];
        a[(i + 2) * s + k] = t;
      }
    }
  }
  const out = mergeGeometries([g, back]);
  const cnt = out.attributes.position.count;
  const nrm = new Float32Array(cnt * 3);
  const col = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) {
    nrm.set([n.x, n.y, n.z], i * 3);
    col.set(tint, i * 3);
  }
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return out;
}

function broadleaf(seed, { trunkH, crown, cards, cardSize, branches = 6 }) {
  const r = rng(seed);
  const bark = [];
  const leaves = [];
  const lean = new THREE.Vector3((r() - 0.5) * 0.25, 1, (r() - 0.5) * 0.25).normalize();
  const top = lean.clone().multiplyScalar(trunkH);
  bark.push(branch(new THREE.Vector3(), top, 0.24, 0.15));
  const center = top.clone().add(new THREE.Vector3(0, crown.y * 0.75, 0));
  for (let i = 0; i < branches; i++) {
    const a = (i / branches) * Math.PI * 2 + r();
    const from = top.clone().multiplyScalar(0.75 + r() * 0.25);
    const to = center.clone().add(new THREE.Vector3(Math.cos(a) * crown.x * 0.7, (r() - 0.2) * crown.y * 0.8, Math.sin(a) * crown.z * 0.7));
    bark.push(branch(from, to, 0.1, 0.035));
  }
  for (let i = 0; i < cards; i++) {
    const u = r() * 2 - 1;
    const th = r() * Math.PI * 2;
    const rr = Math.pow(r(), 0.35);
    const s = Math.sqrt(1 - u * u);
    const pos = new THREE.Vector3(Math.cos(th) * s * crown.x * rr, u * crown.y * rr, Math.sin(th) * s * crown.z * rr).add(center);
    const shade = 0.8 + r() * 0.35 + (pos.y - center.y) / crown.y * 0.12;
    leaves.push(card(cardSize * (0.8 + r() * 0.5), pos, new THREE.Euler(r() * Math.PI, r() * Math.PI, r() * Math.PI), center, [shade, shade, shade * 0.95]));
  }
  return { bark: mergeGeometries(bark), leaves: mergeGeometries(leaves), trunkR: 0.26 };
}

function palm(seed, N = 14) {
  const r = rng(seed);
  const bark = [];
  const leaves = [];
  const H = 8.5;
  const segs = 7;
  let prev = new THREE.Vector3();
  const bend = new THREE.Vector3((r() - 0.5) * 1.2, 0, (r() - 0.5) * 1.2);
  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    const p = new THREE.Vector3(bend.x * t * t, H * t, bend.z * t * t);
    bark.push(branch(prev, p, 0.24 - 0.06 * t + 0.06, 0.24 - 0.06 * t));
    prev = p;
  }
  const crownC = prev.clone();
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + r() * 0.3;
    const L = 3.6 + r() * 1.2;
    const g = new THREE.PlaneGeometry(1.3, L, 1, 8);
    g.translate(0, L / 2, 0);
    const pos = g.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const y = pos.getY(k);
      const t = y / L;
      pos.setZ(k, -t * t * L * 0.55); // droop
    }
    g.rotateX(-Math.PI / 2 + 0.55 + r() * 0.25);
    g.rotateY(a);
    g.translate(crownC.x, crownC.y, crownC.z);
    const front = g.toNonIndexed();
    const back = front.clone();
    const idx = back.attributes.position.array;
    const uv = back.attributes.uv.array;
    for (let v = 0; v < back.attributes.position.count; v += 3) {
      for (const [arr, s] of [[idx, 3], [uv, 2]]) {
        for (let k = 0; k < s; k++) {
          const t = arr[(v + 1) * s + k];
          arr[(v + 1) * s + k] = arr[(v + 2) * s + k];
          arr[(v + 2) * s + k] = t;
        }
      }
    }
    const m = mergeGeometries([front, back]);
    const cnt = m.attributes.position.count;
    const nrm = new Float32Array(cnt * 3);
    const col = new Float32Array(cnt * 3).fill(0.9 + r() * 0.2);
    for (let k = 0; k < cnt; k++) nrm.set([0, 1, 0], k * 3);
    m.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    m.setAttribute('color', new THREE.BufferAttribute(col, 3));
    leaves.push(m);
  }
  return { bark: mergeGeometries(bark), leaves: mergeGeometries(leaves), trunkR: 0.3 };
}

let kit = null;
export function getTreeKit() {
  if (kit) return kit;
  const leafMat = (map) => {
    const m = new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, vertexColors: true, roughness: 0.85 });
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.5 });
    return { m, depth };
  };
  const oak = leafMat(leafClusterTexture(11, 98));
  const maple = leafMat(leafClusterTexture(23, 82));
  const frond = leafMat(frondTexture());
  const barkMat = new THREE.MeshStandardMaterial({ map: barkTexture(), roughness: 1 });
  const palmBark = new THREE.MeshStandardMaterial({ map: barkTexture(true), roughness: 1 });

  const round = { trunkH: 3.0, crown: { x: 2.8, y: 2.4, z: 2.8 }, cards: 34, cardSize: 2.4 };
  const oval = { trunkH: 3.6, crown: { x: 2.0, y: 3.4, z: 2.0 }, cards: 34, cardSize: 2.2 };
  const wide = { trunkH: 2.8, crown: { x: 3.4, y: 2.2, z: 3.2 }, cards: 38, cardSize: 2.5 };
  const low = (o) => ({ ...o, cards: 9, cardSize: o.cardSize * 1.7, branches: 0 });
  kit = {
    variants: [
      { name: 'round', ...broadleaf(1, round), lod: broadleaf(1, low(round)), leafMat: oak, barkMat },
      { name: 'oval', ...broadleaf(2, oval), lod: broadleaf(2, low(oval)), leafMat: maple, barkMat },
      { name: 'wide', ...broadleaf(3, wide), lod: broadleaf(3, low(wide)), leafMat: oak, barkMat },
      { name: 'palm', ...palm(4), lod: palm(4, 7), leafMat: frond, barkMat: palmBark },
    ],
  };
  return kit;
}

const NEAR = 190;
const FAR = 650;
const NEAR_CAP = 5000;
const FAR_CAP = 20000;

// Draws the trees around the car: full detail (with shadows) close up, low-card versions further out.
export class TreeField {
  constructor(scene) {
    this.kit = getTreeKit();
    this.sets = this.kit.variants.map((v) => {
      const mk = (geo, mat, cap, shadow) => {
        const im = new THREE.InstancedMesh(geo, mat, cap);
        im.count = 0;
        im.frustumCulled = false;
        im.castShadow = shadow;
        im.receiveShadow = true;
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
        scene.add(im);
        return im;
      };
      const nearLeaves = mk(v.leaves, v.leafMat.m, NEAR_CAP, true);
      nearLeaves.customDepthMaterial = v.leafMat.depth;
      return {
        near: [mk(v.bark, v.barkMat, NEAR_CAP, true), nearLeaves],
        far: [mk(v.lod.bark, v.barkMat, FAR_CAP, false), mk(v.lod.leaves, v.leafMat.m, FAR_CAP, false)],
      };
    });
  }

  // trees: iterable of { x, z, v, m: Float32Array(16), c: [r, g, b] }
  update(trees, cx, cz) {
    const counts = this.sets.map(() => ({ near: 0, far: 0 }));
    for (const t of trees) {
      const d = Math.hypot(t.x - cx, t.z - cz);
      if (d > FAR) continue;
      const set = this.sets[t.v];
      const cnt = counts[t.v];
      const lod = d < NEAR ? 'near' : 'far';
      const i = cnt[lod];
      if (i >= (lod === 'near' ? NEAR_CAP : FAR_CAP)) continue;
      for (const im of set[lod]) {
        im.instanceMatrix.array.set(t.m, i * 16);
        im.instanceColor.array.set(t.c, i * 3);
      }
      cnt[lod]++;
    }
    this.sets.forEach((set, v) => {
      for (const lod of ['near', 'far']) {
        for (const im of set[lod]) {
          im.count = counts[v][lod];
          // upload only the instances in use (the buffers hold up to 20k trees)
          for (const attr of [im.instanceMatrix, im.instanceColor]) {
            attr.clearUpdateRanges?.();
            attr.addUpdateRange?.(0, Math.max(1, im.count) * attr.itemSize);
            attr.needsUpdate = true;
          }
        }
      }
    });
  }
}
