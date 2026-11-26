// Pedestrians: animated human characters that walk along nearby sidewalks.
// Models: Mixamo "Soldier" and "Michelle" from the three.js examples (both use the Mixamo rig,
// so Michelle borrows Soldier's walk/idle clips).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { pointAt } from './world.js';

const BASE = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r160/examples/models/gltf/';
const SPAWN_MIN = 15;
const SPAWN_MAX = 110;
const DESPAWN = 160;
const ANIMATE_WITHIN = 120;

// Transfer a clip between two humanoid rigs with the same bone names but different bone axes.
// Both rigs are first put in their own T-pose; each bone's world-space rotation change from that
// T-pose on the source is applied to the same bone on the target.
// Which way a T-posed Mixamo rig faces (yaw from +Z), measured from its left arm.
function facingYaw(root) {
  root.updateMatrixWorld(true);
  const a = root.getObjectByName('mixamorigLeftArm').getWorldPosition(new THREE.Vector3());
  const b = root.getObjectByName('mixamorigLeftForeArm').getWorldPosition(new THREE.Vector3());
  return Math.atan2(-(b.z - a.z), b.x - a.x);
}

function retargetViaTPose(src, tgt, clip, fps = 30) {
  const wq = (o) => o.getWorldQuaternion(new THREE.Quaternion());
  const pose = (rig, c, t) => {
    rig.mixer.stopAllAction();
    if (c) {
      rig.mixer.clipAction(c).play();
      rig.mixer.setTime(t);
    } else rig.skeleton.pose(); // no T-pose clip: Mixamo bind pose is a T-pose
    rig.root.updateMatrixWorld(true);
  };
  const srcByName = new Map(src.skeleton.bones.map((b) => [b.name, b]));
  pose(src, src.tpose, 0);
  const S0 = new Map(src.skeleton.bones.map((b) => [b.name, wq(b)]));
  const srcYaw = facingYaw(src.root);
  pose(tgt, tgt.tpose, 0);
  const tgtYaw = facingYaw(tgt.root);
  // Rotations are expressed in each rig's own facing, so conjugate by the difference.
  const R = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), tgtYaw - srcYaw);
  const Rinv = R.clone().invert();
  const T0 = new Map(tgt.skeleton.bones.map((b) => [b.name, wq(b)]));
  const L0 = new Map(tgt.skeleton.bones.map((b) => [b.name, b.quaternion.clone()]));
  const tgtBones = new Set(tgt.skeleton.bones);
  const parentRest = new Map(tgt.skeleton.bones.filter((b) => !tgtBones.has(b.parent)).map((b) => [b, wq(b.parent)]));

  const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
  const times = [];
  const values = new Map(tgt.skeleton.bones.map((b) => [b.name, []]));
  for (let f = 0; f < frames; f++) {
    const t = Math.min(clip.duration, f / fps);
    times.push(t);
    pose(src, clip, t);
    const W = new Map();
    const worldOf = (b) => {
      if (W.has(b)) return W.get(b);
      const parentW = tgtBones.has(b.parent) ? worldOf(b.parent) : parentRest.get(b);
      const sb = srcByName.get(b.name);
      const w = sb
        ? R.clone().multiply(wq(sb)).multiply(S0.get(b.name).clone().invert()).multiply(Rinv).multiply(T0.get(b.name))
        : parentW.clone().multiply(L0.get(b.name));
      W.set(b, w);
      const local = parentW.clone().invert().multiply(w);
      values.get(b.name).push(local.x, local.y, local.z, local.w);
      return w;
    };
    for (const b of tgt.skeleton.bones) worldOf(b);
  }
  src.mixer.stopAllAction();
  tgt.mixer.stopAllAction();
  const tracks = [...values].map(([name, v]) => new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, v));
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

// Keep only rotation tracks: we move the characters ourselves, and rigs differ in scale.
function inPlace(clip) {
  const c = clip.clone();
  c.tracks = c.tracks.filter((t) => !t.name.endsWith('.position'));
  return c;
}

// ---------------------------------------------------------------------------
// Costumes: recolour clothing regions of a character's texture atlas.
// ---------------------------------------------------------------------------
function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

// rules: [{ match(h, s, l), base: typical luminance of that region, rgb: [r, g, b] }]
function recolorTexture(src, rules) {
  const img = src.image;
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const a = data.data;
  for (let i = 0; i < a.length; i += 4) {
    const r = a[i] / 255;
    const g = a[i + 1] / 255;
    const b = a[i + 2] / 255;
    const [h, s, l] = rgbToHsl(r, g, b);
    for (const rule of rules) {
      if (!rule.rgb || !rule.match(h, s, l)) continue;
      const f = (0.299 * r + 0.587 * g + 0.114 * b) / rule.base;
      a[i] = Math.min(255, rule.rgb[0] * f);
      a[i + 1] = Math.min(255, rule.rgb[1] * f);
      a[i + 2] = Math.min(255, rule.rgb[2] * f);
      break;
    }
  }
  ctx.putImageData(data, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.flipY = src.flipY;
  t.colorSpace = src.colorSpace;
  t.wrapS = src.wrapS;
  t.wrapT = src.wrapT;
  return t;
}

const MICHELLE_REGIONS = {
  pants: (h, s, l) => h >= 40 && h <= 68 && s > 0.45 && l > 0.35,
  top: (h, s, l) => s < 0.1 && l > 0.45 && l < 0.82,
  accent: (h, s, l) => (h < 12 || h > 345) && s > 0.5 && l > 0.3,
};
const MICHELLE_OUTFITS = [
  null, // original: yellow joggers, grey crop top
  { name: 'denim', pants: [58, 84, 130], top: [235, 235, 232], accent: [40, 40, 45] },
  { name: 'office', pants: [52, 54, 60], top: [176, 198, 224], accent: [30, 30, 34] },
  { name: 'red-black', pants: [28, 28, 32], top: [168, 28, 38], accent: [220, 220, 220] },
  { name: 'khaki-navy', pants: [182, 160, 118], top: [34, 44, 82], accent: [120, 30, 30] },
  { name: 'olive-cream', pants: [92, 98, 58], top: [226, 214, 188], accent: [60, 40, 30] },
  { name: 'sweats-teal', pants: [118, 122, 128], top: [28, 128, 138], accent: [240, 240, 240] },
  { name: 'all-black', pants: [26, 26, 28], top: [36, 36, 40], accent: [180, 30, 30] },
];
const SOLDIER_REGIONS = {
  shell: (h, s, l) => h >= 18 && h <= 42 && s > 0.2 && s < 0.7 && l > 0.5,
  cloth: (h, s, l) => h >= 60 && h <= 115 && s > 0.08 && l < 0.45,
};
const SOLDIER_OUTFITS = [
  { name: 'hi-vis worker', shell: [240, 118, 22], cloth: [58, 60, 64] },
  { name: 'police', shell: [36, 48, 86], cloth: [24, 27, 38] },
  { name: 'urban grey', shell: [150, 154, 160], cloth: [50, 52, 56] },
  { name: 'medic', shell: [228, 228, 224], cloth: [130, 30, 35] },
  null, // original desert
];

export class Pedestrians {
  constructor(scene, world, { count = 40 } = {}) {
    this.scene = scene;
    this.world = world;
    this.target = count;
    this.peds = [];
    this.templates = [];
    this.ready = false;
    this.lastSpawn = 0;
  }

  // extraUrls: optional Mixamo-rigged characters (.glb/.gltf/.fbx) dropped into models/people/.
  async load(extraUrls = []) {
    const gltfLoader = new GLTFLoader();
    const [soldier, michelle] = await Promise.all([gltfLoader.loadAsync(BASE + 'Soldier.glb'), gltfLoader.loadAsync(BASE + 'Michelle.glb')]);
    const walkSrc = soldier.animations.find((a) => a.name === 'Walk');
    const idleSrc = soldier.animations.find((a) => a.name === 'Idle');
    const skinned = (root) => {
      let m = null;
      root.traverse((o) => {
        if (!m && o.isSkinnedMesh) m = o;
      });
      return m;
    };
    const rig = (root, animations) => ({
      root,
      skeleton: skinned(root).skeleton,
      mixer: new THREE.AnimationMixer(root),
      tpose: animations.find((a) => /^t-?pose$/i.test(a.name)) || null,
    });
    const restInTPose = (r) => {
      if (r.tpose) {
        r.mixer.clipAction(r.tpose).play();
        r.mixer.setTime(0);
        r.mixer.stopAllAction();
      } else r.skeleton.pose();
      r.root.updateMatrixWorld(true);
    };
    const src = rig(soldier.scene, soldier.animations);

    const add = (r, label, walk, idle, outfits, regions, weight) => {
      restInTPose(r);
      const yaw = facingYaw(r.root);
      r.root.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.frustumCulled = false; // skinned bounds don't follow the animation
        }
      });
      const box = new THREE.Box3().setFromObject(r.root);
      this.templates.push({
        root: r.root, label, walk, idle, yaw, weight, outfits, regions,
        height: box.max.y - box.min.y || 1.8, minY: box.min.y, outfitMats: new Map(),
      });
    };

    const tgt = rig(michelle.scene, michelle.animations);
    add(tgt, 'michelle', retargetViaTPose(src, tgt, walkSrc), retargetViaTPose(src, tgt, idleSrc), MICHELLE_OUTFITS, MICHELLE_REGIONS, 3);
    add(src, 'soldier', inPlace(walkSrc), inPlace(idleSrc), SOLDIER_OUTFITS, SOLDIER_REGIONS, 1.2);

    for (const url of extraUrls) {
      try {
        const isFbx = /\.fbx$/i.test(url);
        const loaded = isFbx ? await new FBXLoader().loadAsync(url) : await gltfLoader.loadAsync(url);
        const root = isFbx ? loaded : loaded.scene;
        const anims = isFbx ? loaded.animations : loaded.animations;
        root.traverse((o) => {
          if (o.isBone) o.name = o.name.replace(/^mixamorig\d*:?/, 'mixamorig'); // mixamorig1:Hips → mixamorigHips
        });
        if (!skinned(root) || !root.getObjectByName('mixamorigLeftArm')) throw new Error('not a Mixamo-rigged character');
        const r = rig(root, anims);
        add(r, url.split('/').pop(), retargetViaTPose(src, r, walkSrc), retargetViaTPose(src, r, idleSrc), [null], {}, 3);
      } catch (err) {
        console.warn(`pedestrian model ${url} skipped:`, err.message);
      }
    }
    restInTPose(src);
    this.ready = true;
  }

  // Material for a template in a given outfit (built once, then shared).
  outfitMaterial(t, outfit, mesh) {
    if (!outfit) return mesh.material;
    const key = `${outfit.name}|${mesh.name}`;
    if (!t.outfitMats.has(key)) {
      const m = mesh.material.clone();
      if (m.map) {
        const base = { pants: 0.78, top: 0.62, accent: 0.45, shell: 0.7, cloth: 0.3 };
        const rules = Object.entries(t.regions).map(([k, match]) => ({ match, base: base[k], rgb: outfit[k] }));
        m.map = recolorTexture(m.map, rules);
      }
      t.outfitMats.set(key, m);
    }
    return t.outfitMats.get(key);
  }

  spawn(carX, carZ) {
    // Sidewalks passing near the car, each with the closest point along it.
    const candidates = [];
    for (const w of this.world.walkways()) {
      const { pts, cum } = w.line;
      let best = Infinity;
      let bestS = 0;
      for (let i = 0; i < pts.length; i++) {
        const d = Math.hypot(pts[i][0] - carX, pts[i][1] - carZ);
        if (d < best) {
          best = d;
          bestS = cum[i];
        }
      }
      if (best < SPAWN_MAX) candidates.push({ w, s: bestS });
    }
    if (!candidates.length) return;
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    const w = pick.w;
    const s0 = Math.max(0, Math.min(w.line.length, pick.s + (Math.random() - 0.5) * 140));
    const [sx, sz] = pointAt(w.line, s0);
    const dist = Math.hypot(sx - carX, sz - carZ);
    if (dist < SPAWN_MIN || dist > SPAWN_MAX) return;

    let r = Math.random() * this.templates.reduce((a, t) => a + t.weight, 0);
    const t = this.templates.find((x) => (r -= x.weight) <= 0) || this.templates[0];
    const outfit = t.outfits[Math.floor(Math.random() * t.outfits.length)];
    const obj = cloneSkinned(t.root);
    obj.traverse((o) => {
      if (o.isSkinnedMesh) o.material = this.outfitMaterial(t, outfit, o);
    });
    const h = 1.58 + Math.random() * 0.28;
    const k = h / t.height;
    const holder = new THREE.Group();
    holder.rotation.order = 'YXZ'; // yaw, then the fall tilt
    obj.scale.multiplyScalar(k);
    obj.position.y = -t.minY * k;
    obj.rotation.y = -t.yaw; // make every model face +Z inside its holder
    holder.add(obj);
    this.scene.add(holder);

    const mixer = new THREE.AnimationMixer(obj);
    const walk = mixer.clipAction(t.walk);
    const idle = mixer.clipAction(t.idle);
    walk.play();
    walk.time = Math.random() * t.walk.duration;
    idle.play();
    idle.weight = 0;

    this.peds.push({
      holder,
      mixer,
      walk,
      idle,
      profile: outfit ? `${t.label}:${outfit.name}` : t.label,
      way: w,
      s: s0,
      dir: Math.random() < 0.5 ? 1 : -1,
      side: Math.random() < 0.5 ? 1 : -1,
      lane: 1.1 + Math.random() * 1.6, // distance from the kerb
      speed: 1.1 + Math.random() * 0.45,
      stunned: 0,
      down: null,
      offX: 0,
      offZ: 0,
      x: 0,
      z: 0,
    });
  }

  remove(p) {
    this.scene.remove(p.holder);
    p.mixer.stopAllAction();
    this.peds.splice(this.peds.indexOf(p), 1);
  }

  clear() {
    for (const p of [...this.peds]) this.remove(p);
  }

  // Is anyone at (x, z)? An impact (speed m/s, direction dx/dz) throws them according to the
  // speed; a walking-pace bump just knocks them over. Returns { ped, knocked, injury, ... } or null.
  hit(x, z, pad = 0.45, impact = null) {
    for (const p of this.peds) {
      if (p.down || Math.hypot(p.x - x, p.z - z) >= 0.35 + pad) continue;
      const v = impact?.speed ?? 0;
      if (v < 1) {
        p.stunned = 1.5;
        return { ped: p, knocked: false, injury: 'none' };
      }
      const len = Math.hypot(impact.dx, impact.dz) || 1;
      const dx = impact.dx / len;
      const dz = impact.dz / len;
      const mph = v * 2.237;
      const injury = mph < 15 ? 'minor' : mph < 30 ? 'moderate' : 'severe';
      // Wrap / throw: pedestrian picks up most of the car's speed, plus lift that grows with speed.
      const vh = v * (0.62 + Math.random() * 0.12); // ~20–24 m throw at 40 mph, in line with crash studies
      const vy = v < 4 ? 0.8 : Math.min(7, 1.2 + v * 0.28);
      p.down = {
        t: 0,
        injury,
        bx: p.x,
        bz: p.z,
        by: 0,
        vx: dx * vh,
        vz: dz * vh,
        vy,
        pitch: 0,
        roll: 0,
        pitchRate: -(2 + v * 0.55), // tumbles backwards over the bonnet
        rollRate: (Math.random() - 0.5) * v * 0.5,
        landed: false,
        restT: 0,
        getUpAfter: injury === 'minor' ? 3 : injury === 'moderate' ? 10 : Infinity,
        startX: p.x,
        startZ: p.z,
      };
      p.holder.rotation.y = Math.atan2(-dx, -dz); // facing the car at impact
      p.walk.weight = 0;
      p.idle.weight = 1;
      p.mixer.update(0); // freeze the body in its current stride
      return { ped: p, knocked: true, injury, startX: p.x, startZ: p.z };
    }
    return null;
  }

  // Simple rigid-body throw: ballistic flight with tumbling, bounces, then a friction slide.
  updateDown(p, dt) {
    const d = p.down;
    d.t += dt;
    if (!d.landed) {
      d.vy -= 9.81 * dt;
      d.pitch += d.pitchRate * dt;
      d.roll += d.rollRate * dt;
      if (d.by + d.vy * dt <= 0 && d.vy < 0) {
        d.by = 0;
        if (Math.abs(d.vy) > 2.2) {
          d.vy = -d.vy * 0.25; // bounce
          d.pitchRate *= 0.4;
          d.rollRate *= 0.5;
          d.vx *= 0.7;
          d.vz *= 0.7;
        } else {
          d.vy = 0;
          d.landed = true;
          // settle flat on the back or the front, whichever is nearer
          d.restPitch = Math.round((d.pitch - Math.PI / 2) / Math.PI) * Math.PI + Math.PI / 2;
          d.restRoll = Math.round(d.roll / Math.PI) * Math.PI + (Math.random() - 0.5) * 0.5;
        }
      }
      d.by = Math.max(0, d.by + d.vy * dt);
    } else {
      // slide to a stop on the road
      const sp = Math.hypot(d.vx, d.vz);
      const nsp = Math.max(0, sp - 0.75 * 9.81 * dt);
      if (sp > 0) {
        d.vx *= nsp / sp;
        d.vz *= nsp / sp;
      }
      d.pitch += (d.restPitch - d.pitch) * Math.min(1, dt * 8);
      d.roll += (d.restRoll - d.roll) * Math.min(1, dt * 8);
      if (nsp === 0) d.restT += dt;
    }
    const nx = d.bx + d.vx * dt;
    const nz = d.bz + d.vz * dt;
    if (this.world.hitObstacle(nx, nz, 0.25)) {
      d.vx *= -0.2; // stopped by a wall / tree / pole
      d.vz *= -0.2;
    } else {
      d.bx = nx;
      d.bz = nz;
    }

    // getting up (injured people move slowly afterwards)
    let up = 0;
    if (d.restT > d.getUpAfter) up = Math.min(1, (d.restT - d.getUpAfter) / 1.4);
    const lift = d.landed ? 0.14 : d.by;
    p.holder.rotation.x = d.pitch * (1 - up);
    p.holder.rotation.z = d.roll * (1 - up);
    p.holder.position.set(d.bx, lift * (1 - up), d.bz);
    p.x = d.bx;
    p.z = d.bz;
    if (up >= 1) {
      p.holder.rotation.x = p.holder.rotation.z = 0;
      p.down = null;
      p.injured = d.injury;
      p.speed *= d.injury === 'minor' ? 0.75 : 0.5; // limping
      p.stunned = 0.6;
      // stay where we landed and drift back to the walkway gradually
      const [px, pz, i] = pointAt(p.way.line, p.s);
      const [wx, wz] = p.way.line.nrm[i];
      const off = p.side * (p.way.hw + p.lane);
      p.offX = d.bx - (px + wx * off);
      p.offZ = d.bz - (pz + wz * off);
    }
  }

  // Where a pedestrian came to rest after being thrown (for telemetry), once they've landed.
  throwDistance(p) {
    const d = p.down;
    return d ? Math.hypot(d.bx - d.startX, d.bz - d.startZ) : 0;
  }

  update(dt, carX, carZ, carSpeed, carHeading, now) {
    if (!this.ready) return;
    if (this.peds.length < this.target && now - this.lastSpawn > 250) {
      this.lastSpawn = now;
      this.spawn(carX, carZ);
    }

    for (const p of [...this.peds]) {
      const dCar = Math.hypot(p.x - carX, p.z - carZ);
      if (p.way.tile.state !== 'ready' || (dCar > DESPAWN && p.x !== 0)) {
        this.remove(p);
        continue;
      }
      if (p.down) {
        this.updateDown(p, dt);
        continue;
      }
      p.offX *= Math.max(0, 1 - dt * 0.4);
      p.offZ *= Math.max(0, 1 - dt * 0.4);

      const moving = p.stunned <= 0;
      p.stunned -= dt;
      if (moving) {
        p.s += p.dir * p.speed * dt;
        if (p.s < 0 || p.s > p.way.line.length) {
          p.dir = -p.dir; // turn around at the end of the block
          p.s = Math.max(0, Math.min(p.way.line.length, p.s));
        }
      }
      const [px, pz, i] = pointAt(p.way.line, p.s);
      const [nx, nz] = p.way.line.nrm[i];
      const off = p.side * (p.way.hw + p.lane);
      p.x = px + nx * off + p.offX;
      p.z = pz + nz * off + p.offZ;
      const seg = p.way.line.pts;
      const dx = (seg[i + 1][0] - seg[i][0]) * p.dir;
      const dz = (seg[i + 1][1] - seg[i][1]) * p.dir;
      p.holder.position.set(p.x, 0, p.z);
      const targetYaw = Math.atan2(dx, dz);
      let dy = targetYaw - p.holder.rotation.y;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      p.holder.rotation.y += dy * Math.min(1, dt * 6);

      const w = moving ? 1 : 0;
      p.walk.weight += (w - p.walk.weight) * Math.min(1, dt * 5);
      p.idle.weight = 1 - p.walk.weight;
      p.walk.timeScale = p.speed / 1.25;
      if (dCar < ANIMATE_WITHIN) p.mixer.update(dt);
    }
  }
}
