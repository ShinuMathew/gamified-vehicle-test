// Advanced driver-assistance systems (ADAS) for the player's vehicle, with simulated sensors that read
// the game world instead of cameras and radar:
//   FCW  forward collision warning   – something in the predicted path is closing too fast
//   AEB  automatic emergency braking – the driver hasn't reacted and a collision is imminent
//   ACC  adaptive cruise control     – holds a set speed and a time gap to the vehicle ahead (stop & go)
//   LDW  lane departure warning      – the car drifts over a lane line without the indicator on
//   BSM  blind-spot monitoring       – a vehicle alongside in the next lane (warns if indicating into it)
// update() returns telemetry events; the game reads the state for its HUD and the brake/throttle overrides.
import { drivableHalfWidth } from './world.js';

const MPH = 0.44704;
const FCW_TTC = 2.4; // s: warn when time-to-collision drops below this…
const FCW_DECEL = 3.0; // …and stopping in time would need more than this (m/s²)
const AEB_TTC = 1.15;
const AEB_DECEL = 5.0;
const LDW_MIN = 20 * MPH; // lane departure warnings above 20 mph
const ACC = { a: 1.6, b: 2.4, T: 1.6, s0: 4 }; // IDM-style following: accel, comfy decel, time gap, standstill gap

export class Adas {
  constructor({ world, traffic, peds, enabled = true }) {
    this.world = world;
    this.traffic = traffic;
    this.peds = peds;
    this.enabled = enabled; // FCW, AEB, LDW, BSM (ACC is switched on its own)
    this.acc = { on: false, set: 0, following: false, gap: null, timeGap: null, accel: 0 };
    this.lead = null; // { dist, closing, speed, type, ttc }
    this.fcw = false;
    this.aeb = null; // { since, fromSpeed, target, ttc, dist }
    this.ldw = { left: false, right: false, lat: null, seg: null, rate: 0, until: 0 };
    this.bsm = { left: null, right: null };
    this.signal = null; // 'L' | 'R' | null (the player's indicator)
    this.cool = new Map(); // event type → time it may fire again
  }

  can(type, now, gapMs) {
    if ((this.cool.get(type) ?? 0) > now) return false;
    this.cool.set(type, now + gapMs);
    return true;
  }

  // Nearest thing in the predicted path ahead. Path curvature comes from the current yaw rate.
  // p: { x, z, heading (rad), speed (m/s), yawRate (rad/s, + = left), halfLength, width }
  scan(p) {
    const fx = Math.sin(p.heading);
    const fz = -Math.cos(p.heading);
    const v = Math.max(0, p.speed);
    const kappa = v > 1 ? p.yawRate / v : 0; // 1/m, + = curving left
    const pathLat = (a) => (-kappa * a * a) / 2; // right-positive lateral offset of the path at distance a
    const half = p.width / 2;
    let best = null;
    const consider = (dist, tSpeed, type, extra) => {
      if (dist < -0.5) return;
      const closing = v - tSpeed;
      const ttc = closing > 0.3 ? Math.max(0, dist) / closing : Infinity;
      if (!best || dist < best.dist) best = { dist: Math.max(0, dist), closing, speed: tSpeed, ttc, type, ...extra };
    };
    // Vehicles: their speed along our heading counts (a crossing car mostly doesn't move away from us).
    for (const c of this.traffic.cars) {
      const dx = c.x - p.x;
      const dz = c.z - p.z;
      const along = dx * fx + dz * fz;
      if (along < 0 || along > 90) continue;
      const lat = dx * -fz + dz * fx;
      const ch = Math.cos(c.heading - p.heading);
      const sh = Math.abs(Math.sin(c.heading - p.heading));
      const tHalfW = (c.v.width / 2) * Math.abs(ch) + (c.v.length / 2) * sh; // footprint across our path
      const tHalfL = (c.v.length / 2) * Math.abs(ch) + (c.v.width / 2) * sh;
      if (Math.abs(lat - pathLat(along)) > half + tHalfW + 0.25) continue;
      consider(along - p.halfLength - tHalfL, c.speed * ch, 'vehicle', { vehicle: c.v.type, id: c.id });
    }
    // People already in our corridor (or stepping into it).
    for (const q of this.peds.peds) {
      if (q.down) continue;
      const dx = q.x - p.x;
      const dz = q.z - p.z;
      const along = dx * fx + dz * fz;
      if (along < 0 || along > 45) continue;
      const lat = dx * -fz + dz * fx;
      if (Math.abs(lat - pathLat(along)) > half + 0.6) continue;
      consider(along - p.halfLength - 0.3, 0, 'pedestrian');
    }
    // Parked cars, trees, poles and walls: march along the path (short range: these never move).
    const range = Math.min(32, 6 + v * 2.2);
    for (let a = 1; a <= range; a += 1) {
      const s = p.halfLength + a;
      const lat0 = pathLat(s);
      let hit = null;
      for (const o of [-half + 0.15, 0, half - 0.15]) {
        const lat = lat0 + o;
        hit = this.world.hitObstacle(p.x + fx * s - fz * lat, p.z + fz * s + fx * lat, 0);
        if (hit) break;
      }
      if (hit) {
        consider(a, 0, hit);
        break;
      }
    }
    return best;
  }

  // Lane geometry around the car: signed offset from the road centre-line (right of travel positive),
  // and the lane lines on either side of it.
  laneInfo(p) {
    const near = this.world.nearestRoad(p.x, p.z, 12);
    if (!near || near.d > near.seg.hw + 0.5) return null;
    const s = near.seg;
    let dx = s.bx - s.ax;
    let dz = s.bz - s.az;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const fx = Math.sin(p.heading);
    const fz = -Math.cos(p.heading);
    const align = dx * fx + dz * fz;
    if (Math.abs(align) < 0.94) return null; // turning or crossing the road: no lane to keep
    if (align < 0) {
      dx = -dx;
      dz = -dz;
    }
    const lat = (p.x - s.ax) * -dz + (p.z - s.az) * dx;
    const lines = [];
    const eff = drivableHalfWidth(s.hw, s.parking);
    if (s.oneway) {
      const lanes = Math.max(1, Math.round((2 * eff) / 3.6));
      for (let k = 0; k <= lanes; k++) lines.push(-eff + (k * 2 * eff) / lanes);
    } else {
      const lanes = Math.max(1, Math.floor(s.hw / 3.4));
      lines.push(-eff, 0, eff);
      for (let k = 1; k < lanes; k++) lines.push((k * s.hw) / lanes, (-k * s.hw) / lanes);
    }
    lines.sort((a, b) => a - b);
    return { seg: s, lat, lines, cls: s.cls };
  }

  // Indicator from the driver (null to cancel). Self-cancels once a turn is done.
  setSignal(side, heading) {
    this.signal = side;
    this.signalHeading = heading;
  }

  // p: player state (see scan) plus { brake, throttle, steer (−1..1, + = left), onRoad, ignition }.
  // Returns telemetry events [{ type, data }].
  update(dt, p, now) {
    const events = [];
    const v = p.speed;
    const mph = v / MPH;

    // Indicator self-cancel after the turn.
    if (this.signal && this.signal !== 'H') {
      let dh = p.heading - this.signalHeading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      if (Math.abs(dh) > 0.7 && Math.abs(p.steer) < 0.12) this.signal = null;
    }

    const lead = p.ignition && v > -0.1 ? this.scan(p) : null;
    this.lead = lead;
    const need = lead && lead.closing > 0 ? (lead.closing * lead.closing) / (2 * Math.max(0.3, lead.dist - 1)) : 0;

    // FCW with hysteresis.
    if (this.enabled && lead && v > 4) {
      const warn = lead.ttc < FCW_TTC && need > FCW_DECEL;
      if (warn && !this.fcw) {
        this.fcw = true;
        if (this.can('forward_collision_warning', now, 3000)) {
          events.push({
            type: 'forward_collision_warning',
            data: { ttc_s: round(lead.ttc, 2), distance_m: round(lead.dist, 1), relative_speed_mph: round(lead.closing / MPH, 1), target: lead.vehicle ?? lead.type },
          });
        }
      } else if (this.fcw && (lead.ttc > FCW_TTC + 0.8 || need < FCW_DECEL * 0.5)) this.fcw = false;
    } else this.fcw = false;

    // AEB: brake hard when a collision is imminent and the driver isn't already braking hard enough.
    if (this.aeb) {
      const done = v < 0.15 || !lead || lead.closing < 0.2 || lead.dist > 25;
      if (done) {
        events.push({
          type: 'automatic_emergency_braking',
          data: {
            phase: 'released',
            initial_speed_mph: round(this.aeb.fromSpeed / MPH, 1),
            final_speed_mph: round(v / MPH, 1),
            duration_s: round((now - this.aeb.since) / 1000, 2),
            target: this.aeb.target,
          },
        });
        this.aeb = null;
        if (v < 0.15) this.holdUntil = now + 1200; // keep the brakes on a moment after stopping
      }
    } else if (this.enabled && lead && v > 2 && lead.ttc < AEB_TTC && need > AEB_DECEL && !(p.hardBrake && need < 8)) {
      this.aeb = { since: now, fromSpeed: v, target: lead.vehicle ?? lead.type, ttc: lead.ttc, dist: lead.dist };
      events.push({
        type: 'automatic_emergency_braking',
        data: { phase: 'engaged', ttc_s: round(lead.ttc, 2), distance_m: round(lead.dist, 1), speed_mph: round(mph, 1), target: this.aeb.target },
      });
      if (this.acc.on) events.push(this.accOff('aeb'));
    }

    // ACC: IDM towards the set speed, following the vehicle ahead.
    const a = this.acc;
    if (a.on && (p.brake > 0.05 || p.hardBrake || !p.ignition || v < -0.5)) events.push(this.accOff(p.ignition ? 'driver_brake' : 'ignition_off'));
    if (a.on) {
      const v0 = Math.max(1, a.set * MPH);
      let acc = ACC.a * (1 - (Math.max(0, v) / v0) ** 4);
      const L = lead && lead.type === 'vehicle' && lead.dist < 120 ? lead : null;
      a.following = Boolean(L && L.dist < Math.max(30, v * 3.5));
      if (L) {
        const dv = v - L.speed;
        const sStar = ACC.s0 + Math.max(0, v * ACC.T + (v * dv) / (2 * Math.sqrt(ACC.a * ACC.b)));
        acc -= ACC.a * (sStar / Math.max(0.5, L.dist)) ** 2;
      }
      a.accel = Math.max(-4, Math.min(1.8, acc));
      a.gap = L ? L.dist : null;
      a.timeGap = L && v > 0.5 ? L.dist / v : null;
    }

    // LDW: crossing a lane line with no indicator, steady steering, away from junctions.
    const lane = p.onRoad && v > 1 ? this.laneInfo(p) : null;
    if (lane && this.ldw.seg === lane.seg && this.ldw.lat !== null) this.ldw.rate += ((lane.lat - this.ldw.lat) / dt - this.ldw.rate) * Math.min(1, dt * 6);
    else this.ldw.rate = 0;
    this.ldw.seg = lane?.seg ?? null;
    this.ldw.lat = lane?.lat ?? null;
    this.ldw.left = this.ldw.right = false;
    if (this.enabled && lane && v > LDW_MIN && Math.abs(p.steer) < 0.3) {
      const half = p.width / 2;
      const left = Math.max(...lane.lines.filter((l) => l < lane.lat - 0.2), -Infinity);
      const right = Math.min(...lane.lines.filter((l) => l > lane.lat + 0.2), Infinity);
      const overL = Number.isFinite(left) && lane.lat - half < left - 0.1 && this.ldw.rate < -0.12;
      const overR = Number.isFinite(right) && lane.lat + half > right + 0.1 && this.ldw.rate > 0.12;
      // (the world's *Near queries return whole grid cells, so check the real distance)
      const close = (j) => Math.hypot(j.x - p.x, j.z - p.z) < j.r + 12;
      const junction = this.world.signalsNear(p.x, p.z, 30).some(close) || this.world.controlsNear(p.x, p.z, 30).some(close);
      for (const [side, over, line] of [['left', overL, left], ['right', overR, right]]) {
        if (!over || junction || this.signal === side[0].toUpperCase() || this.signal === 'H') continue;
        this.ldw[side] = true;
        if (this.can(`ldw_${side}`, now, 5000)) {
          events.push({
            type: 'lane_departure_warning',
            data: {
              side,
              line: line === 0 && !lane.seg.oneway ? 'centre_line' : Math.abs(line) >= drivableHalfWidth(lane.seg.hw, lane.seg.parking) - 0.01 ? 'road_edge' : 'lane_line',
              lateral_speed_mps: round(Math.abs(this.ldw.rate), 2),
              road_class: lane.cls,
            },
          });
        }
      }
    }

    // BSM: vehicles travelling our way, alongside or just behind, in the next lane.
    this.bsm.left = this.bsm.right = null;
    if (this.enabled && p.ignition && v > 2) {
      const fx = Math.sin(p.heading);
      const fz = -Math.cos(p.heading);
      for (const c of this.traffic.cars) {
        if (Math.cos(c.heading - p.heading) < 0.7) continue;
        const dx = c.x - p.x;
        const dz = c.z - p.z;
        const along = dx * fx + dz * fz;
        const lat = dx * -fz + dz * fx;
        if (along > p.halfLength - 1 || along < -(p.halfLength + 4 + c.v.length / 2)) continue;
        if (Math.abs(lat) < 1.4 || Math.abs(lat) > 4.6) continue;
        this.bsm[lat < 0 ? 'left' : 'right'] = c;
      }
      for (const side of ['left', 'right']) {
        const c = this.bsm[side];
        if (c && this.signal === side[0].toUpperCase() && this.can(`bsm_${side}`, now, 4000)) {
          events.push({ type: 'blind_spot_warning', data: { side, vehicle: c.v.type, other_vehicle_id: c.id, turn_signal_on: true } });
        }
      }
    }
    return events;
  }

  // Longitudinal command from ADAS for this frame: { accel (m/s², signed along travel), hold } or null.
  command(now, driverThrottle) {
    if (this.aeb) return { accel: -9, source: 'aeb' };
    if ((this.holdUntil ?? 0) > now) return { accel: -9, source: 'aeb' };
    if (this.acc.on && !driverThrottle) return { accel: this.acc.accel, source: 'acc' };
    return null;
  }

  toggleAcc(speed) {
    if (this.acc.on) return this.accOff('driver');
    this.acc.on = true;
    this.acc.set = Math.max(15, Math.round(Math.max(0, speed) / MPH / 5) * 5);
    return { type: 'adaptive_cruise_control', data: { state: 'engaged', set_speed_mph: this.acc.set } };
  }

  adjustAcc(delta) {
    if (!this.acc.on) return null;
    this.acc.set = Math.max(15, Math.min(85, this.acc.set + delta));
    return { type: 'adaptive_cruise_control', data: { state: 'set_speed_changed', set_speed_mph: this.acc.set } };
  }

  accOff(reason) {
    this.acc.on = false;
    this.acc.following = false;
    return { type: 'adaptive_cruise_control', data: { state: 'disengaged', reason, set_speed_mph: this.acc.set } };
  }

  snapshot() {
    const L = this.lead;
    return {
      enabled: this.enabled,
      acc_active: this.acc.on,
      acc_set_speed_mph: this.acc.on ? this.acc.set : null,
      acc_following: this.acc.on && this.acc.following,
      lead_distance_m: L && L.type === 'vehicle' && L.dist < 120 ? round(L.dist, 1) : null,
      time_gap_s: this.acc.on && this.acc.timeGap !== null ? round(this.acc.timeGap, 2) : null,
      aeb_active: Boolean(this.aeb),
      turn_signal: { L: 'left', R: 'right', H: 'hazard' }[this.signal] ?? null,
    };
  }
}

function round(n, d) {
  return Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null;
}
