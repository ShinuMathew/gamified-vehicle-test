// Traffic: NPC vehicles that drive the real road network around the player, keep their lane,
// follow at a safe gap, turn at junctions and react to crashes.
import * as THREE from 'three';
import { pointAt, speedLimitMph } from './world.js';
import { buildVehicle, pickVehicleType } from './vehicles.js';
import { DamageModel } from './damage.js';

const SPAWN_MIN = 70;
const SPAWN_MAX = 260;
const DESPAWN = 340;
const MPH = 0.44704;
const _pos = new THREE.Vector3();

let nextId = 1;

export class Traffic {
  constructor(scene, world, { count = 16, smoke } = {}) {
    this.scene = scene;
    this.world = world;
    this.target = count;
    this.cars = [];
    this.smoke = smoke;
    this.lastSpawn = 0;
  }

  laneOffset(car) {
    const { hw, oneway } = car.lane;
    if (!oneway) return hw * 0.5;
    const lanes = Math.max(1, Math.round((2 * hw) / 3.6));
    return -hw + ((car.laneIndex % lanes) + 0.5) * ((2 * hw) / lanes);
  }

  // World position and heading for a car's current (lane, s, dir).
  pose(car) {
    const { line } = car.lane;
    const s = Math.max(0, Math.min(line.length, car.s));
    const [px, pz, i] = pointAt(line, s);
    const [nx, nz] = line.nrm[i];
    const off = this.laneOffset(car) * car.dir;
    const a = line.pts[i];
    const b = line.pts[i + 1];
    const dx = (b[0] - a[0]) * car.dir;
    const dz = (b[1] - a[1]) * car.dir;
    return { x: px + nx * off, z: pz + nz * off, heading: Math.atan2(dx, -dz) };
  }

  spawn(cx, cz) {
    const lanes = [...this.world.lanes()];
    if (!lanes.length) return;
    for (let attempt = 0; attempt < 25; attempt++) {
      const lane = lanes[Math.floor(Math.random() * lanes.length)];
      const car = { lane, s: Math.random() * lane.line.length, dir: lane.oneway || Math.random() < 0.5 ? 1 : -1, laneIndex: Math.floor(Math.random() * 4) };
      const p = this.pose(car);
      const d = Math.hypot(p.x - cx, p.z - cz);
      if (d < SPAWN_MIN || d > SPAWN_MAX) continue;
      if (this.cars.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < 14)) continue;
      const type = pickVehicleType(Math.random());
      const v = buildVehicle(type, Math.random());
      v.group.position.set(p.x, 0, p.z);
      v.group.rotation.y = -p.heading;
      this.scene.add(v.group);
      Object.assign(car, {
        id: `NPC-${String(nextId++).padStart(4, '0')}`,
        v,
        x: p.x,
        z: p.z,
        heading: p.heading,
        speed: speedLimitMph(lane.cls) * MPH * 0.8,
        temper: 0.88 + Math.random() * 0.22, // how close to the limit this driver likes to go
        crashed: 0,
        disabled: false,
        damage: new DamageModel(v.group, {
          // body, bumpers and lights crumple; wheels (inside their spin groups) and the shadow don't
          include: (m) => m.parent === v.group && !m.userData.glass && m.geometry.type !== 'PlaneGeometry',
          glass: (m) => m.userData.glass,
          strength: 2.2,
        }),
      });
      this.cars.push(car);
      return;
    }
  }

  remove(car) {
    this.scene.remove(car.v.group);
    car.v.group.traverse((o) => {
      if (o.isMesh && o.geometry && !o.geometry.parameters?.radiusTop) o.geometry.dispose();
    });
    this.cars.splice(this.cars.indexOf(car), 1);
  }

  clear() {
    for (const c of [...this.cars]) this.remove(c);
  }

  // Is (x, z) inside any traffic vehicle's footprint? Returns that car.
  hit(x, z, pad = 0.15) {
    for (const c of this.cars) {
      const fx = Math.sin(c.heading);
      const fz = -Math.cos(c.heading);
      const rx = x - c.x;
      const rz = z - c.z;
      const along = rx * fx + rz * fz;
      const lat = rx * -fz + rz * fx;
      if (Math.abs(along) < c.v.length / 2 + pad && Math.abs(lat) < c.v.width / 2 + pad) return c;
    }
    return null;
  }

  // Damage a traffic car at world point (x, z) by an impact travelling along world dir (dx, dz).
  crash(car, x, z, dx, dz, severity) {
    const local = car.v.group.worldToLocal(_pos.set(x, 0.7, z)).clone();
    const dir = new THREE.Vector3(dx, 0, dz).transformDirection(new THREE.Matrix4().copy(car.v.group.matrixWorld).invert());
    car.damage.hit(local, dir, severity);
    car.speed = 0;
    car.crashed = 8 + severity * 10;
    if (car.damage.damage > 60) car.disabled = true; // too badly damaged to drive on
  }

  // Pick the road to continue on at the end of the current one.
  route(car) {
    const { line } = car.lane;
    const end = car.dir > 0 ? line.pts[line.pts.length - 1] : line.pts[0];
    const prev = car.dir > 0 ? line.pts[line.pts.length - 2] : line.pts[1];
    const inX = end[0] - prev[0];
    const inZ = end[1] - prev[1];
    const inLen = Math.hypot(inX, inZ) || 1;
    const options = [];
    for (const c of this.world.connections(end[0], end[1])) {
      if (c.lane === car.lane) continue;
      const dir = c.atStart ? 1 : -1;
      if (dir < 0 && c.lane.oneway) continue; // wrong way down a one-way street
      const pts = c.lane.line.pts;
      const a = dir > 0 ? pts[0] : pts[pts.length - 1];
      const b = dir > 0 ? pts[1] : pts[pts.length - 2];
      const ox = b[0] - a[0];
      const oz = b[1] - a[1];
      const cos = (inX * ox + inZ * oz) / (inLen * (Math.hypot(ox, oz) || 1));
      if (cos < -0.7) continue; // no U-turns onto the opposite carriageway
      options.push({ lane: c.lane, dir, w: Math.exp(cos * 1.5) });
    }
    if (!options.length) {
      if (car.lane.oneway) return false;
      car.dir = -car.dir; // dead end: turn around
      return true;
    }
    let t = Math.random() * options.reduce((a, o) => a + o.w, 0);
    const pick = options.find((o) => (t -= o.w) <= 0) || options[0];
    car.lane = pick.lane;
    car.dir = pick.dir;
    car.s = pick.dir > 0 ? 0 : pick.lane.line.length;
    return true;
  }

  update(dt, player, peds, now) {
    if (this.cars.length < this.target && now - this.lastSpawn > 400) {
      this.lastSpawn = now;
      this.spawn(player.x, player.z);
    }

    for (const car of [...this.cars]) {
      const dPlayer = Math.hypot(car.x - player.x, car.z - player.z);
      if (car.lane.tile.state !== 'ready' || dPlayer > DESPAWN) {
        this.remove(car);
        continue;
      }
      const fx = Math.sin(car.heading);
      const fz = -Math.cos(car.heading);

      let desired = speedLimitMph(car.lane.cls) * MPH * car.temper;
      const remaining = car.dir > 0 ? car.lane.line.length - car.s : car.s;
      if (remaining < 25) desired = Math.min(desired, 6 + remaining * 0.4); // ease off before junctions

      // Keep a gap to whatever is ahead in our path.
      let gap = Infinity;
      const consider = (ox, oz, halfLen, halfWid) => {
        const rx = ox - car.x;
        const rz = oz - car.z;
        const along = rx * fx + rz * fz;
        const lat = Math.abs(rx * -fz + rz * fx);
        if (along > 0 && along < 40 && lat < halfWid + car.v.width / 2 + 0.2) gap = Math.min(gap, along - halfLen - car.v.length / 2);
      };
      for (const o of this.cars) if (o !== car) consider(o.x, o.z, o.v.length / 2, o.v.width / 2);
      consider(player.x, player.z, player.length / 2, player.width / 2);
      for (const p of peds) consider(p.x, p.z, 0.4, 0.4);
      if (gap < Infinity) desired = Math.min(desired, Math.max(0, (gap - 2.5) * 0.9));

      if (car.crashed > 0) {
        car.crashed -= dt;
        desired = 0;
        if (car.crashed <= 0 && car.disabled) car.crashed = 1e9; // stays put
      }
      car.speed += Math.max(-7 * dt, Math.min(2.4 * dt, desired - car.speed));
      if (car.speed < 0) car.speed = 0;
      car.s += car.dir * car.speed * dt;

      if ((car.dir > 0 && car.s >= car.lane.line.length) || (car.dir < 0 && car.s <= 0)) {
        if (!this.route(car)) {
          this.remove(car);
          continue;
        }
      }

      const p = this.pose(car);
      car.x = p.x;
      car.z = p.z;
      let dh = p.heading - car.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      car.heading += dh * Math.min(1, dt * 8);

      const g = car.v.group;
      const k = 1 - Math.exp(-dt * 14);
      g.position.x += (p.x - g.position.x) * k;
      g.position.z += (p.z - g.position.z) * k;
      g.rotation.y = -car.heading;
      for (const w of car.v.wheels) w.rotation.x -= (car.speed * dt) / car.v.wheelR;
      const braking = desired < car.speed - 0.3 || car.speed < 0.2;
      car.v.tail.emissiveIntensity = braking ? 2.6 : 0.5;
      car.v.amber.emissiveIntensity = car.crashed > 0 ? (Math.floor(now / 450) % 2 ? 3 : 0) : 0;
      if (car.damage.damage > 35 && this.smoke && dPlayer < 150) {
        this.smoke.emit(g.localToWorld(_pos.set(0, 1.0, -car.v.length / 2 + 0.8)), Math.min(1, car.damage.damage / 100), dt);
      }
    }
  }
}
