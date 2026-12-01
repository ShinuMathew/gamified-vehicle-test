// Crash damage: dents the vehicle mesh around the point of impact, cracks glass on hard hits,
// and emits engine smoke as damage builds up.
import * as THREE from 'three';

const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _v = new THREE.Vector3();
const DENT_S = 0.4; // how long a crumple takes to fold in
const SMOKE_DELAY_S = 2.5; // engine smoke starts this long after heavy damage

export class DamageModel {
  // root: the vehicle group (its local frame: forward -Z, up +Y).
  // include(mesh): which meshes may deform (skip wheels etc.).
  constructor(root, { include = () => true, glass = () => false, strength = 1 } = {}) {
    this.root = root;
    this.strength = strength; // crumple depth multiplier (coarser meshes need more to read)
    this.meshes = [];
    this.glass = [];
    this.damage = 0; // 0..100
    this.pending = []; // crumples still being applied (metal folds over a few frames, not instantly)
    this.since = null; // seconds since damage first got bad enough to smoke
    root.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh) return;
      if (glass(o)) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        this.glass.push({ mesh: o, mats: mats.map((m) => ({ m, orig: { color: m.color.clone(), roughness: m.roughness, opacity: m.opacity } })) });
        return;
      }
      if (!include(o) || !o.geometry.attributes.position) return;
      o.geometry = o.geometry.clone(); // never deform geometry shared with other vehicles
      this.meshes.push({ mesh: o, orig: o.geometry.attributes.position.array.slice() });
    });
  }

  // point / dir in the root's local frame; severity 0..1. Returns the damage added (0..100 scale).
  // The damage figure counts at once; the panels fold in over ~0.4 s and the glass cracks as they finish.
  hit(point, dir, severity) {
    this.pending.push({ point: point.clone(), dir: dir.clone(), severity, t: -0.05, done: 0, glass: severity > 0.45 });
    const added = Math.min(100 - this.damage, severity * 45);
    this.damage += added;
    return added;
  }

  // Cracks the glass after `delay` seconds (used for a pedestrian thrown onto the windscreen).
  crackLater(severity, delay = 0.25) {
    this.pending.push({ severity, t: -delay, done: 0, glassOnly: true });
  }

  // Advance the crumples in progress. Call every frame.
  update(dt) {
    if (this.damage > 35) this.since = (this.since ?? 0) + dt;
    else this.since = null;
    if (!this.pending.length) return;
    for (const job of this.pending) {
      job.t += dt;
      if (job.t <= 0) continue;
      if (job.glassOnly) {
        this.crackGlass(job.severity);
        job.done = 1;
        continue;
      }
      // ease-out: most of the fold happens early, the last of it settles
      const f = 1 - (1 - Math.min(1, job.t / DENT_S)) ** 2;
      if (f > job.done) {
        this.deform(job.point, job.dir, job.severity, f - job.done);
        job.done = f;
      }
      if (job.done >= 1 && job.glass) {
        this.crackGlass(job.severity);
        job.glass = false;
      }
    }
    this.pending = this.pending.filter((j) => j.done < 1 || j.glass);
  }

  // How much smoke to show (0..1): starts a couple of seconds after the damage, then builds.
  get smoke() {
    if (this.since === null || this.since < SMOKE_DELAY_S) return 0;
    return Math.min(1, (this.since - SMOKE_DELAY_S) / 3) * Math.min(1, this.damage / 100);
  }

  // Apply `part` (0..1) of a crumple.
  deform(point, dir, severity, part) {
    const radius = 0.5 + severity * 0.9;
    const depth = (0.04 + severity * 0.32) * this.strength * part;
    this.root.updateMatrixWorld(true);
    _inv.copy(this.root.matrixWorld).invert();
    for (const { mesh } of this.meshes) {
      _m.multiplyMatrices(_inv, mesh.matrixWorld); // mesh → root
      const scale = _m.getMaxScaleOnAxis() || 1;
      const toMesh = _m.clone().invert();
      _p.copy(point).applyMatrix4(toMesh);
      _d.copy(dir).transformDirection(toMesh);
      const R = radius / scale;
      const D = depth / scale;
      const pos = mesh.geometry.attributes.position;
      const a = pos.array;
      let touched = false;
      for (let i = 0; i < a.length; i += 3) {
        const dx = a[i] - _p.x;
        const dy = a[i + 1] - _p.y;
        const dz = a[i + 2] - _p.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist >= R) continue;
        const f = (1 - dist / R) ** 2;
        // crumple: push along the impact direction with broad, low-frequency folds (in root metres)
        const w = scale * 6;
        const n = 0.8 + 0.25 * Math.sin(a[i] * w * 0.9 + a[i + 2] * w * 0.4) * Math.cos(a[i + 1] * w * 1.3);
        // buckling: smooth creases across the impact direction, and the panel sags
        const cx = Math.sin(a[i] * w * 1.2 + a[i + 2] * w * 0.5) * 0.35;
        const cy = Math.cos(a[i + 1] * w * 1.1 + a[i + 2] * w * 0.9) * 0.3;
        a[i] += _d.x * D * f * n + D * f * cx * (1 - Math.abs(_d.x));
        a[i + 1] += _d.y * D * f * n * 0.4 + D * f * (cy - 0.25);
        a[i + 2] += _d.z * D * f * n + D * f * cx * 0.6 * (1 - Math.abs(_d.z));
        touched = true;
      }
      if (touched) {
        pos.needsUpdate = true;
        mesh.geometry.computeVertexNormals();
        mesh.geometry.computeBoundingSphere();
      }
    }
  }

  crackGlass(severity) {
    for (const g of this.glass) {
      for (const { m } of g.mats) {
        m.color.lerp(new THREE.Color(0xcfd6dc), Math.min(1, severity));
        m.roughness = Math.max(m.roughness, 0.55 * severity);
        if (m.transparent) m.opacity = Math.max(m.opacity, 0.55 + severity * 0.3);
        m.needsUpdate = true;
      }
    }
  }

  repair() {
    for (const { mesh, orig } of this.meshes) {
      mesh.geometry.attributes.position.array.set(orig);
      mesh.geometry.attributes.position.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
    }
    for (const g of this.glass) {
      for (const { m, orig } of g.mats) {
        m.color.copy(orig.color);
        m.roughness = orig.roughness;
        m.opacity = orig.opacity;
        m.needsUpdate = true;
      }
    }
    this.damage = 0;
    this.pending = [];
    this.since = null;
  }
}

// Shared pool of smoke puffs drawn as soft billboards.
let puffTex = null;
function smokeTexture() {
  if (puffTex) return puffTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  puffTex = new THREE.CanvasTexture(c);
  return puffTex;
}

export class Smoke {
  constructor(scene, max = 160) {
    this.puffs = [];
    for (let i = 0; i < max; i++) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: smokeTexture(), color: 0x555555, transparent: true, depthWrite: false, opacity: 0 }),
      );
      s.visible = false;
      scene.add(s);
      this.puffs.push({ s, life: 0, max: 1, vx: 0, vy: 0, vz: 0 });
    }
    this.next = 0;
  }

  // Emit from a world position; amount 0..1 sets density and darkness.
  emit(pos, amount, dt) {
    const n = amount * dt * 40;
    for (let k = 0; k < n || (k === 0 && Math.random() < n); k++) {
      const p = this.puffs[this.next++ % this.puffs.length];
      p.s.position.copy(pos).add(_v.set((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5));
      p.life = p.max = 1.6 + Math.random() * 1.2;
      p.vx = (Math.random() - 0.5) * 0.6;
      p.vy = 1 + Math.random() * 0.8;
      p.vz = (Math.random() - 0.5) * 0.6;
      p.s.material.color.setScalar(0.66 - amount * 0.24);
      p.s.visible = true;
    }
  }

  update(dt) {
    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.s.visible = false;
        continue;
      }
      const t = 1 - p.life / p.max;
      p.s.position.x += p.vx * dt;
      p.s.position.y += p.vy * dt;
      p.s.position.z += p.vz * dt;
      p.s.scale.setScalar(0.6 + t * 3.2);
      p.s.material.opacity = 0.12 * (1 - t) * Math.min(1, t * 6); // wispy, fades in and out
    }
  }
}
