// Traffic: NPC vehicles that drive the real road network around the player.
//  - Longitudinal control is the Intelligent Driver Model (Treiber et al.), as used by movsim /
//    traffic-simulation.de: every car follows the nearest thing ahead (another car, the player, a
//    pedestrian) and red lights / stop lines are "virtual" stopped leaders.
//  - Junctions follow US right of way: signals; stop or yield signs on side roads with gap acceptance
//    against the main road; all-way stops served first-come-first-served; nobody enters an occupied box;
//    left turns on green yield to oncoming traffic.
//  - Turn signals blink ahead of planned turns; hazards after a crash.
import * as THREE from 'three';
import { pointAt, speedLimitMph, laneCenterOffset, drivableHalfWidth, signalState, signalAxis, approachArm } from './world.js';
import { buildVehicle, pickVehicleType } from './vehicles.js';
import { DamageModel } from './damage.js';

const SPAWN_MIN = 70;
const SPAWN_MAX = 260;
const DESPAWN = 340;
const MPH = 0.44704;
const _pos = new THREE.Vector3();
const HEAVY = new Set(['boxtruck', 'bus']);
const GAP_S = 4.5; // accepted time gap to a main-road vehicle when pulling out
const IMPATIENT_S = 12; // after this long at a stop line, go as soon as the box is clear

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
    const off = (this.laneOffset(car) + (car.latOff || 0)) * car.dir; // latOff: + right / − left of travel
    const s = Math.max(0, Math.min(line.length, car.s));
    const at = (q) => offsetPoint(line, Math.max(0, Math.min(line.length, q)), off);
    const [x, z] = at(s);
    const [bx, bz] = at(s - car.dir * 2);
    const [fx, fz] = at(s + car.dir * 2);
    return { x, z, heading: Math.atan2(fx - bx, -(fz - bz)) };
  }

  // Lanes that pass within the spawn ring, refreshed every couple of seconds.
  nearLanes(cx, cz, now) {
    if (this._near && now - this._near.t < 2000 && Math.hypot(cx - this._near.x, cz - this._near.z) < 40) return this._near.lanes;
    const lanes = [];
    for (const lane of this.world.lanes()) {
      const p = lane.line.pts[0];
      if (Math.hypot(p[0] - cx, p[1] - cz) < SPAWN_MAX + lane.line.length) lanes.push(lane);
    }
    this._near = { t: now, x: cx, z: cz, lanes };
    return lanes;
  }

  spawn(cx, cz, now = 0) {
    const lanes = this.nearLanes(cx, cz, now);
    if (!lanes.length) return;
    for (let attempt = 0; attempt < 25; attempt++) {
      const lane = lanes[Math.floor(Math.random() * lanes.length)];
      const car = { lane, s: Math.random() * lane.line.length, dir: lane.oneway || Math.random() < 0.5 ? 1 : -1, laneIndex: Math.floor(Math.random() * 4) };
      const p = this.pose(car);
      const d = Math.hypot(p.x - cx, p.z - cz);
      if (d < SPAWN_MIN || d > SPAWN_MAX) continue;
      if (this.cars.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < 14)) continue;
      // not inside a junction box
      if ((lane.junctions || []).some((e) => Math.abs(e.s - car.s) < e.j.r + 6)) continue;
      const type = pickVehicleType(Math.random());
      const v = buildVehicle(type, Math.random());
      v.group.position.set(p.x, 0, p.z);
      v.group.rotation.y = -p.heading;
      this.scene.add(v.group);
      const heavy = HEAVY.has(type);
      Object.assign(car, {
        id: `NPC-${String(nextId++).padStart(4, '0')}`,
        v,
        x: p.x,
        z: p.z,
        heading: p.heading,
        speed: speedLimitMph(lane.cls) * MPH * 0.7,
        acc: 0,
        temper: 0.88 + Math.random() * 0.22, // how close to the limit this driver likes to go
        // IDM parameters: max accel a, comfortable decel b, time headway T, standstill gap s0
        idm: heavy
          ? { a: 0.9, b: 2.0, T: 1.8, s0: 3.0 }
          : { a: 1.4 + Math.random() * 0.6, b: 2.6, T: 1.1 + Math.random() * 0.5, s0: 2.0 },
        crashed: 0,
        disabled: false,
        damage: new DamageModel(v.group, {
          // body, bumpers and lights crumple; wheels (inside their spin groups) and the shadow don't
          include: (m) => m.parent === v.group && !m.userData.glass && m.geometry.type !== 'PlaneGeometry',
          glass: (m) => m.userData.glass,
          strength: 1.6,
        }),
      });
      this.cars.push(car);
      return;
    }
  }

  remove(car) {
    car.waitJ?.waiters.delete(car);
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
  // brake and signal for it in advance. Returns { lane, dir, angle, side } | { uturn, angle: PI } | null.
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
      const ol = Math.hypot(ox, oz) || 1;
      const cos = (inX * ox + inZ * oz) / (inLen * ol);
      if (cos < -0.7) continue; // no U-turns onto the opposite carriageway
      const angle = Math.acos(Math.max(-1, Math.min(1, cos)));
      // +cross = right turn in this frame (x east, z south)
      const side = angle < 0.35 ? null : inX * oz - inZ * ox > 0 ? 'R' : 'L';
      options.push({ lane: c.lane, dir, w: Math.exp(cos * 1.5), angle, side });
    }
    if (!options.length) return car.lane.oneway ? null : { uturn: true, angle: Math.PI, side: 'L' }; // dead end
    let t = Math.random() * options.reduce((a, o) => a + o.w, 0);
    return options.find((o) => (t -= o.w) <= 0) || options[0];
  }

  // Take the planned road at the end of the current one.
  route(car) {
    const next = car.next || this.planNext(car);
    car.next = null;
    if (!next) return null;
    if (next.uturn) {
      car.dir = -car.dir;
      return next;
    }
    car.lane = next.lane;
    car.dir = next.dir;
    car.s = next.dir > 0 ? 0 : next.lane.line.length;
    return next;
  }

  // Is anything else inside junction j's box (traffic or the player)?
  boxBusy(j, me, player) {
    const r = j.r + 0.5;
    if (Math.hypot(player.x - j.x, player.z - j.z) < r) return true;
    for (const o of this.cars) if (o !== me && (o.inJ === j || Math.hypot(o.x - j.x, o.z - j.z) < r)) return true;
    return false;
  }

  // Is a vehicle crossing our path (not travelling parallel to us) inside junction j's box?
  crossBusy(j, me, fx, fz, player) {
    const r = j.r + 0.5;
    const crossing = (h) => Math.abs(Math.sin(h) * fx - Math.cos(h) * fz) < 0.7;
    if (Math.hypot(player.x - j.x, player.z - j.z) < r && crossing(player.heading ?? 0)) return true;
    for (const o of this.cars) if (o !== me && Math.hypot(o.x - j.x, o.z - j.z) < r && crossing(o.heading)) return true;
    return false;
  }

  // Would pulling out now cut up a vehicle that has priority? `filter(o)` picks the relevant traffic cars.
  // Approaching vehicles count when they'd reach the junction within the accepted gap.
  conflict(j, me, player, filter) {
    const check = (x, z, h, v) => {
      const fx = Math.sin(h);
      const fz = -Math.cos(h);
      const rx = j.x - x;
      const rz = j.z - z;
      const along = rx * fx + rz * fz;
      const lat = Math.abs(rx * -fz + rz * fx);
      if (along < -1 || along > 90 || lat > j.r + 4) return false; // not heading into this junction
      const dist = Math.max(0, along - j.r);
      if (v < 0.5) return dist < 4; // stopped right at the mouth of the junction
      return dist / v < GAP_S;
    };
    for (const o of this.cars) if (o !== me && filter(o) && check(o.x, o.z, o.heading, o.speed)) return true;
    if (Math.abs(player.speed) > 0.8 && check(player.x, player.z, player.heading, Math.abs(player.speed))) return true;
    return false;
  }

  // The car's approach arm at the junction it is heading into (null if none/irrelevant).
  armOf(o, j) {
    if (o.approachJ !== j) return null;
    return o.approachArm;
  }

  // Right of way: returns the distance to a virtual stopped obstacle at the stop line (Infinity when the
  // car may proceed). Sets car.waiting for the HUD/tests.
  control(car, fx, fz, player, now, remaining) {
    car.waiting = false;
    car.approachJ = null;
    // While turning through a junction the car is already on its new road: look ahead along it (plus
    // what's left of the curve), so a stop line just past the corner isn't discovered too late.
    let extra = 0;
    if (car.turn) {
      const T = car.turn;
      extra = T.len - T.d;
      const dx = T.p3[0] - T.p2[0];
      const dz = T.p3[1] - T.p2[1];
      const l = Math.hypot(dx, dz) || 1;
      fx = dx / l;
      fz = dz / l;
    }
    let jn = null;
    for (const e of car.lane.junctions || []) {
      const ds = (e.s - car.s) * car.dir;
      if (car.turn && ds <= 0.5) continue; // the junction we're turning through
      const d = ds + extra;
      if (d > -0.5 && d < 90 && (!jn || d < jn.d)) jn = { j: e.j, d };
    }
    car.jnD = jn ? jn.d : Infinity;
    if (car.cleared && car.cleared !== jn?.j) car.cleared = null;
    if (car.committed && car.committed !== jn?.j) car.committed = null;
    if (!jn) return Infinity;
    const j = jn.j;
    const toLine = jn.d - (j.r + 2.4 + car.v.length / 2); // front bumper short of the crosswalk
    const arm = approachArm(j, fx, fz);
    car.approachJ = j;
    car.approachArm = arm;
    if (toLine < -1 || car.cleared === j) return Infinity; // already in (or cleared into) the junction
    const atEnd = Math.abs(remaining + extra - jn.d) < 1.5; // the road ends here, so we're turning onto another
    const turningLeft = atEnd && car.next && car.next.side === 'L';
    const opposite = (o) => {
      const dot = Math.sin(o.heading) * fx + -Math.cos(o.heading) * fz;
      return dot < -0.7 && !(o.next && o.next.side === 'L' && o.approachJ === j); // oncoming, not also turning left
    };

    if (j.kind === 'signal') {
      const st = signalState(j, signalAxis(j, fx, fz), now / 1000);
      const canStop = toLine > (car.speed * car.speed) / (2 * 3.5);
      if (st !== 'green' && car.committed !== j) {
        // Stop if it can be done comfortably; on amber (or a red first seen too late to stop) a driver
        // who can't stop is committed and carries on through.
        if (canStop || (st === 'red' && toLine > (car.speed * car.speed) / (2 * 7))) {
          car.waiting = st === 'red' && toLine < 12;
          car.stopWhy = 'signal';
          return Math.max(0.05, toLine);
        }
        car.committed = j;
      }
      // Permissive left on green: wait at the line for a gap in oncoming traffic. And never enter while
      // someone is still crossing the box (amber runners, late turners).
      if (toLine < 8 && canStop && this.crossBusy(j, car, fx, fz, player)) {
        car.waiting = true;
        car.stopWhy = 'signal-box';
        return Math.max(0.05, toLine);
      }
      if (turningLeft && toLine < 8 && this.conflict(j, car, player, opposite)) {
        car.waiting = true;
        car.stopWhy = 'signal-left';
        return Math.max(0.05, toLine);
      }
      if (toLine < 2) car.cleared = car.inJ = j;
      return Infinity;
    }

    if (!arm) return Infinity;
    if (arm.ctl === 'main') {
      // Main road: no stop, but don't drive into someone crossing the box, and a left turn still
      // yields to oncoming traffic.
      if (toLine < 6 && toLine > (car.speed * car.speed) / (2 * 3.5) && this.crossBusy(j, car, fx, fz, player)) {
        car.waiting = true;
        car.stopWhy = 'main-box';
        return Math.max(0.05, toLine);
      }
      if (turningLeft && toLine < 8 && this.conflict(j, car, player, opposite)) {
        car.waiting = true;
        car.stopWhy = 'main-left';
        return Math.max(0.05, toLine);
      }
      if (toLine < 2) car.inJ = j; // reserve the box so side-road traffic waits for us
      return Infinity;
    }
    if (toLine > 30) return Infinity;

    // Stop sign (or all-way stop): come to a full stop at the line first. Yield: slow and look.
    const stopped = car.speed < 0.4 && toLine < 3.5;
    if (stopped && !j.waiters.has(car)) {
      j.waiters.set(car, now);
      car.waitJ = j;
    }
    const mustStop = arm.ctl === 'stop';
    if (mustStop && !j.waiters.has(car)) {
      car.stopWhy = 'stop-first';
      return Math.max(0.05, toLine);
    }
    if (!mustStop && toLine > 12) return Infinity; // yield: carry on until close to the line

    const since = j.waiters.get(car) ?? now;
    const impatient = now - since > IMPATIENT_S * 1000;
    // First-come-first-served between cars waiting at stop lines of the same junction.
    let first = true;
    for (const [o, t] of j.waiters) {
      if (o === car || !this.cars.includes(o)) continue;
      if (t < since - 50 || (Math.abs(t - since) <= 50 && o.id < car.id)) first = false;
    }
    let clear = !this.boxBusy(j, car, player) && (first || impatient);
    if (clear && j.kind === 'priority' && !impatient) {
      // gap acceptance against vehicles on the main road (and the player, whose priority we can't know)
      clear = !this.conflict(j, car, player, (o) => this.armOf(o, j)?.ctl === 'main');
    }
    if (clear && turningLeft && !impatient) clear = !this.conflict(j, car, player, opposite);
    if (clear) {
      car.cleared = car.inJ = j;
      j.waiters.delete(car);
      car.waitJ = null;
      return Infinity;
    }
    car.waiting = true;
    car.stopWhy = 'wait';
    return Math.max(0.05, toLine);
  }

  // Intelligent Driver Model acceleration for speed v, desired speed v0, and the most restrictive of the
  // leaders (gap s, leader speed vl along our heading).
  idmAccel(car, v, v0, leaders) {
    const { a, b, T, s0 } = car.idm;
    let free;
    if (v0 < 0.05) free = -b;
    else if (v <= v0) free = a * (1 - (v / v0) ** 4);
    else free = Math.max(-b, a * (1 - (v / v0) ** 4)); // above the desired speed: comfortable braking
    let acc = free;
    for (const L of leaders) {
      const ls0 = L.s0 ?? s0;
      const ss = ls0 + Math.max(0, v * T + (v * (v - L.vl)) / (2 * Math.sqrt(a * b)));
      let aL = free - a * (ss / Math.max(0.1, L.s)) ** 2;
      // A stop line doesn't move: brake no harder than the stopping distance actually needs.
      if (L.line && v > 0.5 && L.s > ls0 + 0.3) aL = Math.max(aL, (-1.15 * v * v) / (2 * (L.s - ls0)));
      acc = Math.min(acc, aL);
    }
    return Math.max(-9, Math.min(a, acc));
  }

  update(dt, player, peds, now) {
    if (this.cars.length < this.target && now - this.lastSpawn > 300) {
      this.lastSpawn = now;
      const n = this.cars.length < this.target / 2 ? 3 : 1;
      for (let i = 0; i < n; i++) this.spawn(player.x, player.z, now);
    }

    for (const car of [...this.cars]) {
      const dPlayer = Math.hypot(car.x - player.x, car.z - player.z);
      if (car.lane.tile.state !== 'ready' || dPlayer > DESPAWN) {
        this.remove(car);
        continue;
      }
      const fx = Math.sin(car.heading);
      const fz = -Math.cos(car.heading);

      let v0 = speedLimitMph(car.lane.cls) * MPH * car.temper;
      const remaining = car.dir > 0 ? car.lane.line.length - car.s : car.s;
      // Look ahead: plan the next road ~40 m out and brake smoothly for real turns (not straight joins):
      // the speed allowed at distance d before a corner taken at vTurn is sqrt(vTurn² + 2·b·d).
      if (!car.turn && remaining < 40) {
        if (car.next === undefined || car.next === null) car.next = this.planNext(car) ?? false;
        const angle = car.next ? car.next.angle : Math.PI;
        if (angle > 0.35) {
          const vTurn = angle > 2.1 ? 2.5 : Math.max(3, 7 - angle * 2.5); // sharper turn → slower
          v0 = Math.min(v0, Math.sqrt(vTurn * vTurn + 2 * car.idm.b * 0.6 * Math.max(0, remaining - 6)));
        }
      }
      if (car.turn) v0 = Math.min(v0, car.turn.vmax); // corner speed from the curve's radius

      // Leaders: whatever is ahead in our path, plus the stop line when we have to stop.
      const leaders = [];
      const consider = (ox, oz, halfLen, halfWid, vx, vz, s0, who) => {
        const rx = ox - car.x;
        const rz = oz - car.z;
        const along = rx * fx + rz * fz;
        const lat = Math.abs(rx * -fz + rz * fx);
        if (along > 0 && along < 60 && lat < halfWid + car.v.width / 2 + 0.3) {
          leaders.push({ s: along - halfLen - car.v.length / 2, vl: Math.max(-3, vx * fx + vz * fz), s0, who });
        }
      };
      for (const o of this.cars) {
        if (o === car || (car.ignore === o && now < car.ignoreUntil)) continue;
        consider(o.x, o.z, o.v.length / 2, o.v.width / 2, Math.sin(o.heading) * o.speed, -Math.cos(o.heading) * o.speed, undefined, o.id);
      }
      const ps = player.speed ?? 0;
      consider(player.x, player.z, player.length / 2, player.width / 2, Math.sin(player.heading ?? 0) * ps, -Math.cos(player.heading ?? 0) * ps, undefined, 'player');
      for (const p of peds) if (!p.down) consider(p.x, p.z, 0.4, 0.9, 0, 0, 2.5, 'ped');
      // A turning car checks its actual curved path for anything standing in it.
      if (car.turn) {
        const T = car.turn;
        for (let k = 1; k <= 4; k++) {
          const dd = T.d + k * 3;
          if (dd > T.len) break;
          const b = bezierAt(T, arcToT(T, dd));
          let h = this.hit(b.x, b.z, car.v.width / 2 - 0.2);
          if (h === car || (h && car.ignore === h && now < car.ignoreUntil)) h = null;
          const pl = Math.hypot(b.x - player.x, b.z - player.z) < player.width / 2 + car.v.width / 2;
          const ped = peds.some((q) => !q.down && Math.hypot(b.x - q.x, b.z - q.z) < car.v.width / 2 + 0.7);
          if (h || pl || ped) {
            leaders.push({ s: k * 3 - car.v.length / 2 - 0.5, vl: 0, who: h ? h.id : pl ? 'player' : 'ped' });
            break;
          }
        }
      }
      const stopAt = this.control(car, fx, fz, player, now, remaining);
      car.lineS = stopAt;
      if (stopAt < Infinity) leaders.push({ s: stopAt, vl: 0, s0: 0.6, line: true });
      // Crossing paths (side streets, turns through a junction): project both cars along their headings
      // and let the one that would reach the conflict point second hold back from it.
      for (const o of this.cars) {
        if (o === car || (car.speed < 0.3 && o.speed < 0.3)) continue;
        const dx = o.x - car.x;
        const dz = o.z - car.z;
        if (dx * dx + dz * dz > 900) continue;
        const gx = Math.sin(o.heading);
        const gz = -Math.cos(o.heading);
        const cr = fx * gz - fz * gx;
        if (Math.abs(cr) < 0.35) continue; // near-parallel: ordinary following handles it
        const a = (dx * gz - dz * gx) / cr; // our distance to the crossing point
        const b = (dx * fz - dz * fx) / cr; // theirs
        if (a < 0 || b < -2 || a > 30 || b > 30) continue;
        if (o.lineS < b - 1) continue; // they're stopping before it anyway
        const tMe = a / Math.max(car.speed, 0.5);
        const tO = Math.max(0, b) / Math.max(o.speed, 0.5);
        if (Math.min(tMe, tO) > 4) continue;
        if (tMe > tO + 0.3 || (Math.abs(tMe - tO) <= 0.3 && car.id > o.id)) {
          leaders.push({ s: a - car.v.length / 2 - o.v.width / 2 - 1.2, vl: 0, s0: 1, who: o.id, cross: true });
        }
      }
      car.leaders = leaders; // for debugging / QA

      // Deadlock breaker: two cars stopped nose to nose, each waiting for the other. After a few
      // seconds the one with the lower id edges past (the other keeps waiting).
      const nearest = leaders.reduce((m, L) => (!m || L.s < m.s ? L : m), null);
      if (car.speed < 0.2 && nearest?.who?.startsWith?.('NPC')) {
        car.stuck = (car.stuck || 0) + dt;
        const o = this.cars.find((c) => c.id === nearest.who);
        const mutual = o && o.speed < 0.2 && o.leaders?.some((L) => L.who === car.id && L.s < 6);
        if (car.stuck > 4 && mutual && car.id < o.id) {
          car.ignore = o;
          car.ignoreUntil = now + 4000;
          car.stuck = 0;
        }
      } else car.stuck = 0;
      if (car.ignore && now < car.ignoreUntil) {
        for (let i = leaders.length - 1; i >= 0; i--) if (leaders[i].who === car.ignore.id) leaders.splice(i, 1);
        v0 = Math.min(v0, 3);
      }

      // Stuck behind something that isn't going to move (the player parked in the lane, a wreck) away
      // from any junction: pull out round it when the other side of the road is clear.
      const cone = leaders.reduce((m, L) => (!L.line && !L.cross && (!m || L.s < m.s) ? L : m), null);
      if (!car.pass && !car.turn && car.speed < 0.3 && cone && cone.s < 8 && car.jnD > 30) {
        const o = cone.who === 'player' ? null : this.cars.find((c) => c.id === cone.who);
        const parkedPlayer = cone.who === 'player' && Math.abs(player.speed ?? 0) < 0.3;
        const wreck = o && (o.crashed > 0 || o.disabled);
        car.blockedT = parkedPlayer || wreck ? (car.blockedT || 0) + dt : 0;
        if (car.blockedT > 3) {
          const halfW = parkedPlayer ? player.width / 2 : o.v.width / 2;
          const target = -(car.v.width / 2 + halfW + 0.8);
          // oncoming traffic on the side we'd pull into
          const busy = this.cars.some((c) => {
            if (c === car || Math.sin(c.heading) * fx - Math.cos(c.heading) * fz > -0.7) return false;
            const rx = c.x - car.x;
            const rz = c.z - car.z;
            const along = rx * fx + rz * fz;
            const lat = rx * -fz + rz * fx;
            return along > -5 && along < 60 && lat < 1 && lat > target - 3;
          });
          if (!busy) car.pass = { who: cone.who, target, t0: now };
        }
      } else if (!car.pass) car.blockedT = 0;
      if (car.pass) {
        const P = car.pass;
        const ob = P.who === 'player' ? player : this.cars.find((c) => c.id === P.who);
        const behind = !ob || (ob.x - car.x) * fx + (ob.z - car.z) * fz < -(car.v.length / 2 + 4);
        if (behind || now - P.t0 > 20000 || car.turn) P.target = 0;
        const step = Math.max(-1.2 * dt, Math.min(1.2 * dt, P.target - (car.latOff || 0)));
        car.latOff = (car.latOff || 0) + step;
        car.latRate = dt > 0 ? step / dt : 0;
        if (P.target === 0 && Math.abs(car.latOff) < 0.02) {
          car.latOff = car.latRate = 0;
          car.pass = null;
        } else {
          v0 = Math.min(v0, Math.abs(car.latOff - P.target) > 0.3 ? 2 : 5);
          // Until we're out far enough the obstacle stays a leader (we may only creep up to it while
          // steering out); once clear of it, it no longer is.
          const out = Math.abs(car.latOff) > Math.abs(P.target) - 0.15;
          for (let i = leaders.length - 1; i >= 0; i--) {
            if (leaders[i].who !== P.who) continue;
            if (out) leaders.splice(i, 1);
            else leaders[i] = { ...leaders[i], s0: 0.8 };
          }
        }
      }

      let acc = this.idmAccel(car, car.speed, v0, leaders);
      if (car.crashed > 0) {
        car.crashed -= dt;
        acc = -9;
        if (car.crashed <= 0 && car.disabled) car.crashed = 1e9; // stays put
      }
      car.acc = acc;
      car.speed = Math.max(0, car.speed + acc * dt);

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
          const taken = this.route(car);
          if (!taken) {
            this.remove(car);
            continue;
          }
          // Enter the new road a few metres in, curving there from where we are now.
          const L = car.lane.line.length;
          const ahead = Math.min(9, L * 0.45);
          car.s = car.dir > 0 ? ahead : L - ahead;
          const to = this.pose(car);
          car.turn = makeTurn(from, to);
          car.turn.side = taken.side;
          p = { x: from.x, z: from.z, heading: from.h };
        } else {
          p = this.pose(car);
          // steering out / back in: point the nose along the sideways motion
          if (car.latRate) p.heading += Math.atan2(car.latRate, Math.max(car.speed, 1.5));
        }
      }
      car.x = p.x;
      car.z = p.z;
      if (car.inJ) {
        const dj = Math.hypot(car.x - car.inJ.x, car.z - car.inJ.z);
        if (dj < car.inJ.r) car.inJin = true;
        else if (car.inJin && dj > car.inJ.r + 3 && !car.turn) car.inJ = car.inJin = null;
      }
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
      car.v.tail.emissiveIntensity = acc < -0.6 || car.speed < 0.3 ? 2.6 : 0.5;
      // Indicators: hazards after a crash, otherwise signal the planned turn from ~40 m out.
      const blink = Math.floor(now / 380) % 2 ? 3 : 0;
      let side = car.turn ? car.turn.side : car.next && remaining < 40 ? car.next.side : null;
      if (car.crashed > 0) side = 'H';
      car.signal = side;
      car.v.amberL.emissiveIntensity = side === 'L' || side === 'H' ? blink : 0;
      car.v.amberR.emissiveIntensity = side === 'R' || side === 'H' ? blink : 0;
      car.damage.update(dt);
      if (car.damage.smoke > 0 && this.smoke && dPlayer < 150) {
        this.smoke.emit(g.localToWorld(_pos.set(0, 1.0, -car.v.length / 2 + 0.8)), car.damage.smoke, dt);
      }
    }
  }
}
