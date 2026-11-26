// Traffic: NPC vehicles that drive the real road network around the player, keep their lane,
// follow at a safe gap, turn at junctions and react to crashes.
import * as THREE from 'three';
import { pointAt, speedLimitMph, laneCenterOffset, drivableHalfWidth, signalState, signalAxis } from './world.js';
import { buildVehicle, pickVehicleType } from './vehicles.js';
import { DamageModel } from './damage.js';

const SPAWN_MIN = 70;
const SPAWN_MAX = 260;
const DESPAWN = 340;
const MPH = 0.44704;
const _pos = new THREE.Vector3();

let nextId = 1;

// Point at arc length s, offset sideways by `off` using a normal blended over ±3 m around vertices.
function offsetPoint(line, s, off) {
  const [px, pz, i] = pointAt(line, s);
  const { cum, nrm } = line;
  let [nx, nz] = nrm[i];
  const BLEND = 3;
  const intoSeg = s - cum[i];
  const toEnd = cum[i + 1] - s;
  if (i > 0 && intoSeg < BLEND) {
    const w = 0.5 * (1 - intoSeg / BLEND);
    nx = nx * (1 - w) + nrm[i - 1][0] * w;
    nz = nz * (1 - w) + nrm[i - 1][1] * w;
  } else if (i < nrm.length - 1 && toEnd < BLEND) {
    const w = 0.5 * (1 - toEnd / BLEND);
    nx = nx * (1 - w) + nrm[i + 1][0] * w;
    nz = nz * (1 - w) + nrm[i + 1][1] * w;
  }
  const l = Math.hypot(nx, nz) || 1;
  return [px + (nx / l) * off, pz + (nz / l) * off];
}

// Cubic Bezier from pose `from` {x, z, h} to pose `to` {x, z, heading}: leaves along the old heading,
// arrives along the new road's heading. Arc length is sampled so the car can move at true speed.
function makeTurn(from, to) {
  const chord = Math.hypot(to.x - from.x, to.z - from.z);
  let dAng = to.heading - from.h;
  dAng = Math.abs(Math.atan2(Math.sin(dAng), Math.cos(dAng)));
  // U-turns sweep a wide loop; ordinary turns stay close to the junction.
  const reach = dAng > 2.1 ? Math.max(5.5, chord * 0.6) : Math.max(2, chord * 0.45);
  const T = {
    p0: [from.x, from.z],
    p1: [from.x + Math.sin(from.h) * reach, from.z - Math.cos(from.h) * reach],
    p2: [to.x - Math.sin(to.heading) * reach, to.z + Math.cos(to.heading) * reach],
    p3: [to.x, to.z],
    d: 0,
  };
  T.table = [0];
  let prev = bezierAt(T, 0);
  for (let i = 1; i <= 16; i++) {
    const cur = bezierAt(T, i / 16);
    T.table.push(T.table[i - 1] + Math.hypot(cur.x - prev.x, cur.z - prev.z));
    prev = cur;
  }
  T.len = Math.max(0.5, T.table[16]);
  // Corner speed from the turn radius (~0.35 g sideways), between a crawl and 7 m/s.
  const radius = T.len / Math.max(dAng, 0.15);
  T.vmax = dAng < 0.35 ? Infinity : Math.min(7, Math.max(2.2, Math.sqrt(0.35 * 9.81 * radius))); // straight joins: no limit
  return T;
}

function bezierAt(T, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  const x = a * T.p0[0] + b * T.p1[0] + c * T.p2[0] + d * T.p3[0];
  const z = a * T.p0[1] + b * T.p1[1] + c * T.p2[1] + d * T.p3[1];
  const tx = 3 * u * u * (T.p1[0] - T.p0[0]) + 6 * u * t * (T.p2[0] - T.p1[0]) + 3 * t * t * (T.p3[0] - T.p2[0]);
  const tz = 3 * u * u * (T.p1[1] - T.p0[1]) + 6 * u * t * (T.p2[1] - T.p1[1]) + 3 * t * t * (T.p3[1] - T.p2[1]);
  return { x, z, heading: Math.hypot(tx, tz) > 1e-6 ? Math.atan2(tx, -tz) : null };
}

// Arc length → curve parameter, from the sampled table.
function arcToT(T, d) {
  const tb = T.table;
  for (let i = 1; i < tb.length; i++) {
    if (tb[i] >= d) return (i - 1 + (d - tb[i - 1]) / (tb[i] - tb[i - 1] || 1)) / (tb.length - 1);
  }
  return 1;
}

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
    const { hw, oneway, parking } = car.lane;
    if (!oneway) return laneCenterOffset(hw, false, parking);
    const eff = drivableHalfWidth(hw, parking);
    const lanes = Math.max(1, Math.round((2 * eff) / 3.6));
    return -eff + ((car.laneIndex % lanes) + 0.5) * ((2 * eff) / lanes);
  }

  // World position and heading for a car's current (lane, s, dir). The lane offset uses a normal blended
  // across bends in the road, and heading comes from the path just behind and ahead, so cars don't
  // jump sideways or flick their nose at kinks in the OSM geometry.
  pose(car) {
    const { line } = car.lane;
    const off = this.laneOffset(car) * car.dir;
    const s = Math.max(0, Math.min(line.length, car.s));
    const at = (q) => offsetPoint(line, Math.max(0, Math.min(line.length, q)), off);
    const [x, z] = at(s);
    const [bx, bz] = at(s - car.dir * 2);
    const [fx, fz] = at(s + car.dir * 2);
    return { x, z, heading: Math.atan2(fx - bx, -(fz - bz)) };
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

  // Choose (but don't yet take) the road to continue on at the end of the current one, so the car can
  // brake for it in advance. Returns { lane, dir, angle } | { uturn: true, angle: PI } | null.
  planNext(car) {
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
      options.push({ lane: c.lane, dir, w: Math.exp(cos * 1.5), angle: Math.acos(Math.max(-1, Math.min(1, cos))) });
    }
    if (!options.length) return car.lane.oneway ? null : { uturn: true, angle: Math.PI }; // dead end
    let t = Math.random() * options.reduce((a, o) => a + o.w, 0);
    return options.find((o) => (t -= o.w) <= 0) || options[0];
  }

  // Take the planned road at the end of the current one.
  route(car) {
    const next = car.next || this.planNext(car);
    car.next = null;
    if (!next) return false;
    if (next.uturn) {
      car.dir = -car.dir;
      return true;
    }
    car.lane = next.lane;
    car.dir = next.dir;
    car.s = next.dir > 0 ? 0 : next.lane.line.length;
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
      // Look ahead: plan the next road ~25 m out and brake only for real turns (not straight joins).
      if (!car.turn && remaining < 25) {
        if (car.next === undefined || car.next === null) car.next = this.planNext(car) ?? false;
        const angle = car.next ? car.next.angle : Math.PI;
        if (angle > 0.35) {
          const vTurn = angle > 2.1 ? 2.5 : Math.max(3, 7 - angle * 2.5); // sharper turn → slower
          desired = Math.min(desired, vTurn + remaining * 0.45);
        }
      }

      // Traffic signals: stop at the line on red, and on amber if there's room to stop comfortably.
      if (!car.turn) {
        let sig = null;
        for (const sg of car.lane.signals || []) {
          const d = (sg.s - car.s) * car.dir;
          if (d > -0.5 && d < 70 && (!sig || d < sig.d)) sig = { j: sg.j, d };
        }
        if (sig) {
          const st = signalState(sig.j, signalAxis(sig.j, fx, fz), now / 1000);
          // stop with the front bumper short of the crosswalk (which runs ~1–4 m beyond the junction radius)
          const toLine = sig.d - (sig.j.r + 2.4 + car.v.length / 2);
          const canStop = toLine > (car.speed * car.speed) / (2 * 3.5);
          if (toLine > -1 && (st === 'red' || (st === 'amber' && canStop))) {
            desired = Math.min(desired, Math.max(0, (toLine - 0.5) * 0.7));
          }
          car.waiting = st === 'red' && toLine < 12;
        }
      }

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
      if (car.turn) desired = Math.min(desired, car.turn.vmax); // corner speed from the curve's radius
      car.speed += Math.max(-7 * dt, Math.min(2.4 * dt, desired - car.speed));
      if (car.speed < 0) car.speed = 0;

      let p;
      if (car.turn) {
        // Following a curve through the junction onto the next road (cubic Bezier, tangent to both
        // roads). Advance by arc length so speed along the curve matches the car's speed.
        const T = car.turn;
        T.d = Math.min(T.len, T.d + car.speed * dt);
        const b = bezierAt(T, arcToT(T, T.d));
        p = { x: b.x, z: b.z, heading: b.heading ?? car.heading };
        if (T.d >= T.len) car.turn = null;
      } else {
        car.s += car.dir * car.speed * dt;
        if ((car.dir > 0 && car.s >= car.lane.line.length) || (car.dir < 0 && car.s <= 0)) {
          const from = { x: car.x, z: car.z, h: car.heading };
          if (!this.route(car)) {
            this.remove(car);
            continue;
          }
          // Enter the new road a few metres in, curving there from where we are now.
          const L = car.lane.line.length;
          const ahead = Math.min(9, L * 0.45);
          car.s = car.dir > 0 ? ahead : L - ahead;
          const to = this.pose(car);
          car.turn = makeTurn(from, to);
          p = { x: from.x, z: from.z, heading: from.h };
        } else p = this.pose(car);
      }
      car.x = p.x;
      car.z = p.z;
      let dh = p.heading - car.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      dh *= Math.min(1, dt * (car.turn ? 20 : 8));
      // A car can't rotate faster than its tightest turning circle allows (~4.5 m radius).
      const maxYaw = Math.max(0.5, car.speed / 4.5) * dt;
      car.heading += Math.max(-maxYaw, Math.min(maxYaw, dh));

      const g = car.v.group;
      g.position.x = p.x;
      g.position.z = p.z;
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
