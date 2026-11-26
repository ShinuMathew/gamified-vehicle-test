import * as THREE from 'three';
import { Car } from './car.js';
import { World, speedLimitMph, laneCenterOffset, signalState, signalAxis } from './world.js';
import { setMaxAnisotropy, getTextures } from './textures.js';
import { TelemetryClient, uuid } from './telemetry.js';
import { Pedestrians } from './peds.js';
import { TreeField } from './trees.js';
import { Traffic } from './traffic.js';
import { ParkedField } from './vehicles.js';
import { DamageModel, Smoke } from './damage.js';
import { VehicleSignals } from './signals.js';
import { SkidMarks } from './skids.js';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);

const PRESETS = [
  { name: 'San Francisco, CA — Market St', lat: 37.78937, lon: -122.40109, heading: 52 },
  { name: 'New York, NY — 5th Ave', lat: 40.75395, lon: -73.98048, heading: 29 },
  { name: 'Los Angeles, CA — Wilshire Blvd', lat: 34.06222, lon: -118.35195, heading: 270 },
  { name: 'Chicago, IL — Michigan Ave', lat: 41.89151, lon: -87.62424, heading: 0 },
  { name: 'Las Vegas, NV — The Strip', lat: 36.11475, lon: -115.17284, heading: 0 },
  { name: 'Seattle, WA — 4th Ave', lat: 47.60873, lon: -122.336, heading: 322 },
  { name: 'Austin, TX — Congress Ave', lat: 30.26722, lon: -97.74305, heading: 0 },
  { name: 'Miami, FL — Biscayne Blvd', lat: 25.78075, lon: -80.1878, heading: 0 },
  { name: 'Detroit, MI — Woodward Ave', lat: 42.3395, lon: -83.0531, heading: 330 },
  { name: 'Washington, DC — Pennsylvania Ave', lat: 38.8935, lon: -77.0252, heading: 290 },
];

const SAMPLE_MS = Math.max(200, Number(params.get('interval')) || 1000); // location sample period
const HEARTBEAT_MS = 30_000;
const MPS_TO_MPH = 2.236936;
const MPS_TO_KPH = 3.6;
const M_PER_DEG = 111_320;
const CAMERA_MODES = ['chase', 'cockpit', 'hood'];
const CAMERA_LABEL = { chase: 'Chase', cockpit: 'Cockpit', hood: 'Hood' };

const P = {
  maxFwd: 62, // m/s (~139 mph)
  maxRev: 8,
  offroadMax: 9,
  accel: 3.6, // normal throttle peak, m/s² (just under the 0.4 g harsh threshold)
  boost: 6.2, // Shift
  brakeTarget: 3.5, // S brake total decel, m/s²
  hardBrake: 8.5, // Space
  rolling: 0.3,
  aero: 0.0009,
  wheelbase: 2.84,
  harshG: 0.4,
};

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------
const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
};

function makeVin() {
  const chars = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789';
  let s = '1CV';
  while (s.length < 17) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

const vehicleId =
  params.get('vehicle') ||
  store.get('cv_vehicle_id', null) ||
  (() => {
    const v = makeVin();
    store.set('cv_vehicle_id', v);
    return v;
  })();

const validPos = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 85 && Math.abs(p.lon) <= 180;
const savedPos = validPos(store.get(`cv_pos_${vehicleId}`, null)) ? store.get(`cv_pos_${vehicleId}`, null) : null;
const start =
  params.has('lat') && params.has('lon')
    ? { lat: Number(params.get('lat')), lon: Number(params.get('lon')), heading: Number(params.get('heading')) || 0 }
    : savedPos || PRESETS[0];

// ---------------------------------------------------------------------------
// Vehicle state
// ---------------------------------------------------------------------------
const state = {
  lat: start.lat,
  lon: start.lon,
  heading: start.heading || 0,
  speed: 0, // m/s, negative = reverse
  accel: 0, // smoothed longitudinal accel m/s²
  yawRate: 0, // rad/s
  throttle: 0,
  brake: 0,
  steer: 0,
  wheelSpin: 0,
  braking: false,
  ignition: false,
  onRoad: true,
  roadName: '',
  roadClass: '',
  odometerM: store.get(`cv_odo_${vehicleId}`, null) ?? Math.round((8000 + Math.random() * 52000) * 1000),
  rpm: 0,
};

let trip = null;

const signals = new VehicleSignals(store.get(`cv_sig_${vehicleId}`, {}));
const IDLE_THRESHOLD_S = Math.max(10, Number(params.get('idle')) || 120); // long-idle alert after this
const SPEEDING_TOLERANCE_MPH = 5;
const SPEEDING_MIN_S = 5;
let playerDamage = null; // DamageModel, created once the car model is loaded
let airbagDeployed = false;

const gps = {
  sats: 11,
  hdop: 0.9,
  fix: '3D',
  signal: 42,
  degradedUntil: 0,
  nN: 0, // correlated position error, metres north / east
  nE: 0,
  get accuracy() {
    return +(this.hdop * 2.4).toFixed(1);
  },
  // speed (m/s): below 0.5 m/s the receiver's static-hold filter pins the reported position, as real
  // automotive GNSS modules do, so a parked car doesn't wander. Satellites/HDOP still vary.
  step(now, speed = 1) {
    if (now > this.degradedUntil && Math.random() < 0.006) this.degradedUntil = now + 4000 + Math.random() * 8000;
    const degraded = now < this.degradedUntil;
    const target = degraded ? 3 + Math.floor(Math.random() * 3) : 9 + Math.floor(Math.random() * 5);
    this.sats = Math.max(0, Math.min(14, this.sats + Math.sign(target - this.sats) * (Math.random() < 0.6 ? 1 : 0)));
    this.fix = this.sats >= 4 ? '3D' : this.sats === 3 ? '2D' : 'none';
    this.hdop = +((0.6 + (14 - this.sats) * 0.14 + Math.random() * 0.2) * (degraded ? 2.6 : 1)).toFixed(2);
    this.signal = Math.round(28 + this.sats * 1.2 + Math.random() * 4);
    if (speed < 0.5) return; // static hold
    const g = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.4;
    this.nN = this.nN * 0.7 + g() * this.accuracy * 0.3;
    this.nE = this.nE * 0.7 + g() * this.accuracy * 0.3;
  },
  report(lat, lon) {
    return {
      lat: lat + this.nN / M_PER_DEG,
      lon: lon + this.nE / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)),
    };
  },
};

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------
const collector = params.get('server')
  ? new URL('/ingest', params.get('server')).href
  : location.protocol.startsWith('http')
    ? `${location.origin}/ingest`
    : null;
const telem = new TelemetryClient({ endpoint: collector, vehicleId });

const r = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

function gear() {
  if (!state.ignition) return 'P';
  if (state.speed < -0.2) return 'R';
  if (Math.abs(state.speed) < 0.2 && state.throttle === 0) return 'N';
  return 'D';
}

function snapshot() {
  const pos = gps.report(state.lat, state.lon);
  const v = Math.abs(state.speed);
  return {
    location: { lat: r(pos.lat, 7), lon: r(pos.lon, 7), heading_deg: r(state.heading, 1), accuracy_m: gps.accuracy },
    speed: { mps: r(v, 2), kph: r(v * MPS_TO_KPH, 1), mph: r(v * MPS_TO_MPH, 1) },
    odometer: { km: r(state.odometerM / 1000, 2), mi: r(state.odometerM / 1609.344, 2) },
    ignition: state.ignition,
    gear: gear(),
    engine_rpm: state.ignition ? Math.round(state.rpm) : 0,
    gps: { fix: gps.fix, satellites: gps.sats, hdop: gps.hdop, accuracy_m: gps.accuracy, signal_dbhz: gps.signal },
    road: {
      on_road: state.onRoad,
      name: state.roadName || null,
      class: state.roadClass || null,
      speed_limit_mph: state.onRoad ? speedLimitMph(state.roadClass) : null,
    },
    signals: signals.snapshot(),
    vehicle_health: { damage_pct: Math.round(playerDamage?.damage ?? 0), airbag_deployed: airbagDeployed },
  };
}

function startTrip() {
  const snap = snapshot();
  trip = {
    id: uuid(),
    startedAt: Date.now(),
    startIso: new Date().toISOString(),
    startLoc: { lat: snap.location.lat, lon: snap.location.lon },
    startOdoM: state.odometerM,
    distanceM: 0,
    maxSpeed: 0,
    harshBrake: 0,
    harshAccel: 0,
    harshCorner: 0,
    collisions: 0,
    speeding: 0,
    speedingS: 0,
    idleS: 0,
    ptoS: 0,
    fuelStartL: signals.fuelL,
  };
  telem.emit('trip_start', { ...snap, trip: { start_time: trip.startIso, start_location: trip.startLoc } }, trip.id);
}

function endTrip(reason) {
  if (!trip) return;
  const snap = snapshot();
  const dur = (Date.now() - trip.startedAt) / 1000;
  const avg = dur > 0 ? trip.distanceM / dur : 0;
  telem.emit(
    'trip_end',
    {
      ...snap,
      reason,
      trip: {
        start_time: trip.startIso,
        end_time: new Date().toISOString(),
        start_location: trip.startLoc,
        end_location: { lat: snap.location.lat, lon: snap.location.lon },
        duration_s: r(dur, 1),
        distance_km: r(trip.distanceM / 1000, 3),
        distance_mi: r(trip.distanceM / 1609.344, 3),
        start_odometer_km: r(trip.startOdoM / 1000, 2),
        end_odometer_km: r(state.odometerM / 1000, 2),
        avg_speed_mph: r(avg * MPS_TO_MPH, 1),
        max_speed_mph: r(trip.maxSpeed * MPS_TO_MPH, 1),
        harsh_braking_count: trip.harshBrake,
        harsh_acceleration_count: trip.harshAccel,
        harsh_cornering_count: trip.harshCorner,
        collision_count: trip.collisions,
        red_light_violation_count: trip.redLights || 0,
        speeding_count: trip.speeding,
        speeding_duration_s: r(trip.speedingS, 1),
        idle_duration_s: r(trip.idleS, 1),
        pto_duration_s: r(trip.ptoS, 1),
        fuel_used_l: r(Math.max(0, trip.fuelStartL - signals.fuelL), 3),
      },
    },
    trip.id,
  );
  trip = null;
}

function setIgnition(on) {
  if (on === state.ignition) return;
  if (!on && Math.abs(state.speed) > 1) {
    toast('Stop the vehicle before switching the ignition off');
    return;
  }
  initAudio();
  if (on) {
    state.ignition = true;
    telem.emit('ignition_on', snapshot());
    startTrip();
    toast('Engine started — trip started');
  } else {
    endTrip('ignition_off');
    state.ignition = false;
    state.speed = 0;
    telem.emit('ignition_off', snapshot());
    toast('Engine off — trip ended');
  }
  telem.flush();
}

let lastHarsh = 0;
function checkHarsh(now) {
  const g = state.accel / 9.81;
  if (now - lastHarsh < 4000 || Math.abs(state.speed) < 3) return;
  const type = g <= -P.harshG ? 'harsh_braking' : g >= P.harshG ? 'harsh_acceleration' : null;
  if (!type) return;
  lastHarsh = now;
  if (trip) type === 'harsh_braking' ? trip.harshBrake++ : trip.harshAccel++;
  telem.emit(type, { ...snapshot(), accel_mps2: r(state.accel, 2), g_force: r(g, 3) }, trip?.id ?? null);
}

let lastCorner = 0;
function checkCornering(now) {
  const latG = (state.speed * state.yawRate) / 9.81;
  state.latG = latG;
  if (Math.abs(latG) < P.harshG || Math.abs(state.speed) < 5 || now - lastCorner < 4000) return;
  lastCorner = now;
  if (trip) trip.harshCorner++;
  telem.emit(
    'harsh_cornering',
    { ...snapshot(), direction: latG > 0 ? 'left' : 'right', lateral_accel_mps2: r(Math.abs(latG) * 9.81, 2), g_force: r(Math.abs(latG), 3) },
    trip?.id ?? null,
  );
}

// hit: { object, side (lateral offset of the probe, m), front (true if moving forward), car?, ped? }
let lastCollision = 0;
function onCollision(v, hit) {
  const now = performance.now();
  if (Math.abs(v) < 2 || now - lastCollision < 1500) return;
  lastCollision = now;
  lastHarsh = now; // the impact itself shouldn't also count as harsh braking
  lastCorner = now;
  const mph = Math.abs(v) * MPS_TO_MPH;
  const isPed = hit.object === 'pedestrian';
  // A person is soft compared with a wall or a car: smaller dents for the same speed.
  const severity = Math.min(1, Math.max(0.08, Math.abs(v) / 24)) * (isPed ? 0.45 : 1);
  const end = hit.front ? 'front' : 'rear';
  const side = hit.side < -0.4 ? 'left' : hit.side > 0.4 ? 'right' : 'center';

  // Dent the body where it hit; hard side hits can puncture the tyre on that corner.
  if (playerDamage) {
    const z = hit.front ? -car.halfLength + 0.1 : car.halfLength - 0.1;
    playerDamage.hit(new THREE.Vector3(hit.side, 0.65, z), new THREE.Vector3(-hit.side * 0.3, 0, hit.front ? 1 : -1).normalize(), severity);
  }
  if (isPed && playerDamage && hit.front && mph > 18) {
    // the body rides up: dents the bonnet, and the windscreen cracks at higher speed
    playerDamage.hit(new THREE.Vector3(hit.side * 0.6, 1.0, -car.halfLength + 1.3), new THREE.Vector3(0, -1, 0.35).normalize(), Math.min(0.6, mph / 70));
    if (mph > 25) playerDamage.crackGlass(Math.min(1, mph / 45));
  }
  if (!isPed && !hit.scrape && mph > 27 && side !== 'center') signals.puncture(`${hit.front ? 'f' : 'r'}${side === 'left' ? 'l' : 'r'}`);
  const airbag = hit.front && mph > 20 && hit.object !== 'pedestrian'; // airbags fire on solid frontal impacts
  if (airbag) airbagDeployed = true;

  if (trip) trip.collisions++;
  const extra = {};
  if (hit.car) extra.other_vehicle = { id: hit.car.id, type: hit.car.v.type, damage_pct: Math.round(hit.car.damage.damage) };
  if (hit.ped) extra.pedestrian = { profile: hit.ped.profile, knocked_down: hit.knocked, injury_severity: hit.injury };
  telem.emit(
    'collision',
    {
      ...snapshot(),
      object: hit.object,
      impact_speed_mph: r(mph, 1),
      severity: mph > 30 ? 'high' : mph > 12 ? 'medium' : 'low',
      damage_location: `${end}-${side}`,
      airbag_deployed: airbag,
      ...extra,
    },
    trip?.id ?? null,
  );
  toast(`💥 Hit a ${hit.object === 'vehicle' ? hit.car.v.type : hit.object.replace('_', ' ')} at ${Math.round(mph)} mph${airbag ? ' — airbag deployed' : ''}`);
  shake = Math.min(1, mph / 35);
}

// Speeding, long idling, PTO and signal alerts.
let speeding = null; // { start, maxMph, limit, overS, underS }
let idleS = 0;
let idleAlert = null; // { start, fuelL }
let ptoStart = 0;
function checkEvents(dt, now) {
  const mph = Math.abs(state.speed) * MPS_TO_MPH;
  const tripId = trip?.id ?? null;

  // Speeding against the posted limit for the road class.
  const limit = state.onRoad && state.ignition ? speedLimitMph(state.roadClass) : null;
  const over = limit ? mph - limit : -Infinity;
  if (!speeding) {
    speedingCandidate = over > SPEEDING_TOLERANCE_MPH ? speedingCandidate + dt : 0;
    if (speedingCandidate >= SPEEDING_MIN_S) {
      speeding = { start: Date.now(), maxMph: mph, limit, underS: 0 };
      if (trip) trip.speeding++;
      telem.emit('speeding_start', { ...snapshot(), speed_limit_mph: limit, over_limit_mph: r(over, 1) }, tripId);
    }
  } else {
    speeding.maxMph = Math.max(speeding.maxMph, mph);
    if (trip) trip.speedingS += dt;
    speeding.underS = over > 2 ? 0 : speeding.underS + dt;
    if (speeding.underS > 3 || !state.ignition) {
      telem.emit(
        'speeding_end',
        {
          ...snapshot(),
          speed_limit_mph: speeding.limit,
          max_speed_mph: r(speeding.maxMph, 1),
          max_over_limit_mph: r(speeding.maxMph - speeding.limit, 1),
          duration_s: r((Date.now() - speeding.start) / 1000, 1),
        },
        tripId,
      );
      speeding = null;
      speedingCandidate = 0;
    }
  }

  // Long idling: engine running, stationary, PTO not in use.
  const idling = state.ignition && Math.abs(state.speed) < 0.3 && !signals.pto;
  if (idling) {
    idleS += dt;
    if (trip) trip.idleS += dt;
    if (!idleAlert && idleS >= IDLE_THRESHOLD_S) {
      idleAlert = { start: Date.now() - idleS * 1000, fuelL: signals.fuelL };
      telem.emit('long_idle_start', { ...snapshot(), idle_threshold_s: IDLE_THRESHOLD_S, idle_duration_s: r(idleS, 1) }, tripId);
    }
  } else {
    if (idleAlert) {
      telem.emit(
        'long_idle_end',
        { ...snapshot(), idle_duration_s: r((Date.now() - idleAlert.start) / 1000, 1), fuel_used_l: r(idleAlert.fuelL - signals.fuelL, 3) },
        tripId,
      );
      idleAlert = null;
    }
    idleS = 0;
  }

  // PTO interlock: disengages if the vehicle starts moving.
  if (signals.pto) {
    if (trip) trip.ptoS += dt;
    if (Math.abs(state.speed) > 2 || !state.ignition) setPto(false, Math.abs(state.speed) > 2 ? 'vehicle_moving' : 'ignition_off');
  }

  for (const ev of signals.update(dt, {
    ignition: state.ignition,
    speed: state.speed,
    throttle: state.throttle,
    boost: held('ShiftLeft', 'ShiftRight'),
    latG: state.latG || 0,
    damage: playerDamage?.damage ?? 0,
  })) {
    telem.emit(ev.type, { ...snapshot(), ...ev.data }, tripId);
    toast(
      {
        low_fuel: '⛽ Low fuel — press F to refuel',
        tire_pressure_low: `⚠️ Low tyre pressure (${ev.data.wheel?.toUpperCase()}) — press R to repair`,
        engine_overheat: '🌡️ Engine overheating',
      }[ev.type] || ev.type,
    );
  }
}
let speedingCandidate = 0;

function setPto(on, reason = 'driver') {
  if (on === signals.pto) return;
  if (on && (!state.ignition || Math.abs(state.speed) > 0.5)) {
    toast('PTO needs the engine running and the vehicle stopped');
    return;
  }
  signals.pto = on;
  if (on) {
    ptoStart = Date.now();
    telem.emit('pto_engaged', snapshot(), trip?.id ?? null);
    toast('PTO engaged');
  } else {
    telem.emit('pto_disengaged', { ...snapshot(), reason, duration_s: r((Date.now() - ptoStart) / 1000, 1) }, trip?.id ?? null);
    toast(reason === 'driver' ? 'PTO disengaged' : `PTO disengaged (${reason.replace('_', ' ')})`);
  }
}

function service(kind) {
  if (Math.abs(state.speed) > 0.5) return toast('Stop the vehicle first');
  if (kind === 'repair') {
    const before = Math.round(playerDamage?.damage ?? 0);
    playerDamage?.repair();
    signals.repairTires();
    airbagDeployed = false;
    telem.emit('vehicle_repaired', { ...snapshot(), damage_repaired_pct: before }, trip?.id ?? null);
    toast('🔧 Vehicle repaired, tyres reinflated');
  } else if (kind === 'refuel') {
    const before = signals.fuelPct;
    const added = signals.refuel();
    telem.emit('refuel', { ...snapshot(), fuel_added_l: r(added, 2), fuel_before_pct: r(before, 1) }, trip?.id ?? null);
    toast(`⛽ Refuelled ${added.toFixed(1)} L`);
  } else if (kind === 'leak') {
    const w = signals.slowLeak();
    toast(`Simulating a slow leak in the ${w.toUpperCase()} tyre`);
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
const keys = new Set();
const isTyping = () => ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);

addEventListener('keydown', (e) => {
  if (isTyping()) return;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'KeyI') setIgnition(!state.ignition);
  if (e.code === 'KeyM') toggleMute();
  if (e.code === 'KeyC') cycleCamera();
  if (e.code === 'KeyP') setPto(!signals.pto);
  if (e.code === 'KeyR') service('repair');
  if (e.code === 'KeyF') service('refuel');
  if (e.code === 'KeyT') service('leak');
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

const held = (...codes) => codes.some((c) => keys.has(c));

// ---------------------------------------------------------------------------
// 3D scene
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
$('scene').appendChild(renderer.domElement);
setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

const scene = new THREE.Scene();
const HORIZON = new THREE.Color(0xc9d6e2);
scene.fog = new THREE.Fog(HORIZON, 180, 1150);

// Sky dome whose horizon matches the fog colour exactly, so the city fades into the haze.
const skyMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: false,
  fog: false,
  uniforms: {
    top: { value: new THREE.Color(0x3f78bf) },
    horizon: { value: HORIZON },
    bottom: { value: new THREE.Color(0x9a9a92) },
    sunDir: { value: new THREE.Vector3() },
  },
  vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; uniform vec3 sunDir; varying vec3 vDir;
    void main(){
      float h = vDir.y;
      vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.55)) : mix(horizon, bottom, pow(-h, 0.4));
      float sun = max(dot(normalize(vDir), sunDir), 0.0);
      c += vec3(1.0, 0.9, 0.7) * (pow(sun, 600.0) * 4.0 + pow(sun, 12.0) * 0.18);
      gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(2500, 32, 16), skyMat);
sky.renderOrder = -1;
scene.add(sky);

const SUN_DIR = new THREE.Vector3(-0.45, 0.72, 0.52).normalize();
skyMat.uniforms.sunDir.value.copy(SUN_DIR);

// Reflections (glass towers, paint) come from the sky itself.
{
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), skyMat));
  scene.environment = pmrem.fromScene(envScene, 0.02).texture;
  scene.environmentIntensity = 0.8;
}

scene.add(new THREE.HemisphereLight(0xdce8f5, 0x7d7465, 0.9));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 1, far: 600 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.05;
scene.add(sun, sun.target);

// Ground plane (follows the car on an 8 m grid so the texture stays world-locked).
const groundTex = getTextures().ground.clone();
groundTex.repeat.set(6000 / 8, 6000 / 8);
groundTex.needsUpdate = true;
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(6000, 6000),
  new THREE.MeshStandardMaterial({ map: groundTex, roughness: 1, depthWrite: false }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
ground.renderOrder = 0;
scene.add(ground);

const car = new Car();
scene.add(car.group);
// Use a drop-in model at public/models/car.glb when present, otherwise the bundled concept car.
const assets = fetch('api/assets')
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}));
assets
  .then((a) => a.car_model || undefined)
  .then((url) =>
    car.loadModel(
      url,
      (e) => {
        if (e.total) $('model-status').textContent = `Loading car model… ${Math.round((e.loaded / e.total) * 100)}%`;
      },
      { yawDeg: Number(params.get('carYaw')) || 0, length: Number(params.get('carLength')) || 4.8 },
    ),
  )
  .then(() => $('model-status').remove())
  .catch((err) => {
    console.warn('car model failed to load; keeping the simple car', err);
    $('model-status').remove();
  })
  .then(() => {
    // Deformable body for crash damage (wheels, glass and interior stay intact).
    const isPart = (o, re) => {
      for (let p = o; p && p !== car.group; p = p.parent) if (re.test(p.name)) return true;
      return false;
    };
    const body = car.model || car.exterior;
    const under = (o) => {
      for (let p = o; p; p = p.parent) if (p === body) return true;
      return false;
    };
    const isGlass = (m) => Boolean(m.material?.transparent) || /glass|window/i.test(m.material?.name || '');
    playerDamage = new DamageModel(car.group, {
      include: (m) => under(m) && !isGlass(m) && !isPart(m, /wheel|tire|tyre|interior|steer|engine/i),
      glass: (m) => under(m) && isGlass(m),
    });
  });

const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.08, 3000);
let cameraMode = CAMERA_MODES.includes(store.get('cv_camera', 'chase')) ? store.get('cv_camera', 'chase') : 'chase';
car.setView(cameraMode);

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

function cycleCamera() {
  cameraMode = CAMERA_MODES[(CAMERA_MODES.indexOf(cameraMode) + 1) % CAMERA_MODES.length];
  car.setView(cameraMode);
  store.set('cv_camera', cameraMode);
  chaseInit = false;
  view.lookYaw = view.lookPitch = 0;
  view.zoom = 1;
  toast(`Camera: ${CAMERA_LABEL[cameraMode]}`);
}
// Start over: close the trip cleanly, forget this car, reload at the default start.
$('reset-btn').addEventListener('click', async () => {
  $('reset-btn').blur();
  const named = params.has('vehicle');
  const what = named
    ? `${vehicleId} starts over: new odometer, fuel and tyres, at the default location.`
    : 'You get a brand-new vehicle (new ID, odometer, fuel and tyres) at the default location.';
  if (!confirm(`Reset the vehicle?\n\nThis ends the current trip. ${what}`)) return;
  resetting = true;
  if (state.ignition) {
    endTrip('vehicle_reset');
    state.ignition = false;
    state.speed = 0;
    telem.emit('ignition_off', snapshot());
  }
  telem.emit('vehicle_reset', snapshot());
  await Promise.race([telem.flush(), new Promise((r) => setTimeout(r, 1500))]);
  try {
    // only this vehicle's saved state — other vehicles (e.g. in other tabs) are left alone
    for (const k of ['pos', 'odo', 'sig']) localStorage.removeItem(`cv_${k}_${vehicleId}`);
    if (!named) localStorage.removeItem('cv_vehicle_id');
  } catch {
    /* storage unavailable */
  }
  // keep a ?vehicle= name if one was given (it starts fresh), drop the start position
  const keep = new URLSearchParams();
  for (const k of ['vehicle', 'server', 'peds', 'traffic', 'idle', 'interval']) if (params.has(k)) keep.set(k, params.get(k));
  location.href = location.pathname + (keep.toString() ? `?${keep}` : '');
});

$('camera-btn').addEventListener('click', () => {
  cycleCamera();
  $('camera-btn').blur();
});

const world = new World(scene);
const treeField = new TreeField(scene);
const parkedField = new ParkedField(scene);
const peds = new Pedestrians(scene, world, { count: params.has('peds') ? Number(params.get('peds')) : 40 });
assets.then((a) => peds.load(a.people || [])).catch((err) => console.warn('pedestrians unavailable', err));
const smoke = new Smoke(scene);
const skids = new SkidMarks(scene);
let skidIntensity = 0;

// Lay rubber when the tyres slide: hard cornering (> ~0.5 g), hard braking, or a boosted launch.
function updateSkids() {
  const v = Math.abs(state.speed);
  const latG = Math.abs(state.speed * (state.yawRate || 0)) / 9.81;
  const corner = v > 5 ? Math.max(0, (latG - 0.5) / 0.25) : 0;
  const braking = v > 6 && state.accel < -7.5 ? Math.min(1, (-state.accel - 7.5) / 2) : 0; // ABS: only the hardest stops mark
  const launch = state.throttle > 0.8 && held('ShiftLeft', 'ShiftRight') && v > 1 && v < 10 ? 0.7 : 0;
  skidIntensity = Math.min(1, Math.max(corner, braking, launch));
  const h = (state.heading * Math.PI) / 180;
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  const wheels = [
    ['fl', -0.82, 1.45], ['fr', 0.82, 1.45], ['rl', -0.82, -1.35], ['rr', 0.82, -1.35],
  ];
  for (const [id, lat, lon] of wheels) {
    const front = lon > 0;
    const on = skidIntensity > 0.05 && (!front || braking > 0 || corner > 0.5);
    if (!on) {
      skids.lift(id);
      continue;
    }
    skids.add(id, localX + fx * lon - fz * lat, localZ + fz * lon + fx * lat);
  }
}
const traffic = new Traffic(scene, world, { count: params.has('traffic') ? Number(params.get('traffic')) : 16, smoke });
window.cvDrive = { state, telem, gps, world, scene, camera, peds, traffic, signals }; // handy for debugging from the console

// ---------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------
const approach = (cur, target, step) => (cur < target ? Math.min(target, cur + step) : Math.max(target, cur - step));
let localX = 0;
let localZ = 0;

function updatePhysics(dt, worldReady) {
  const up = held('KeyW', 'ArrowUp');
  const down = held('KeyS', 'ArrowDown');
  const left = held('KeyA', 'ArrowLeft');
  const right = held('KeyD', 'ArrowRight');
  const hard = held('Space');
  const boost = held('ShiftLeft', 'ShiftRight');
  const drive = state.ignition && worldReady && signals.fuelL > 0;
  if (state.ignition && signals.fuelL <= 0 && up) outOfFuelHint();

  state.throttle = approach(state.throttle, up && drive ? 1 : 0, dt * (up ? 1.5 : 5));
  state.brake = approach(state.brake, down ? 1 : 0, dt * (down ? 2.5 : 6));
  // Steering is driver input only. Tyre faults show up in the HUD and telemetry (and cap speed) but never
  // steer the car, so it always tracks straight.
  const steerTarget = (left ? 1 : 0) - (right ? 1 : 0);
  // Progressive steering: input builds gradually (slower at speed) so a tap is a small correction and a
  // held key is a full turn; letting go re-centres quickly.
  const spd = Math.abs(state.speed);
  const steerRate = steerTarget ? 1.1 + 2.2 / (1 + spd / 10) : 4;
  state.steer = THREE.MathUtils.clamp(approach(state.steer, steerTarget, dt * steerRate), -1, 1);

  const v = state.speed;
  const dir = Math.sign(v);
  const speedAbs = Math.abs(v);
  // Heavy damage or a flat tyre limits speed (limp mode).
  const dmg = playerDamage?.damage ?? 0;
  let vmax = state.onRoad ? P.maxFwd : P.offroadMax;
  if (dmg > 85) vmax = Math.min(vmax, 9);
  else if (dmg > 60) vmax = Math.min(vmax, 18);
  if (signals.anyFlat) vmax = Math.min(vmax, 20);
  const resist = speedAbs > 0.05 ? P.rolling + P.aero * v * v : 0;
  let a = -dir * resist;

  if (v > 0.3) {
    a += (boost ? P.boost : P.accel) * state.throttle * Math.max(0, 1 - v / vmax);
    if (state.brake) a -= Math.max(0.6, P.brakeTarget - resist) * state.brake;
  } else if (v < -0.3) {
    if (state.brake && drive) a -= P.accel * 0.6 * state.brake * Math.max(0, 1 - -v / P.maxRev);
    if (state.throttle) a += Math.max(0.6, P.brakeTarget - resist) * state.throttle;
  } else {
    if (state.throttle) a += (boost ? P.boost : P.accel) * state.throttle;
    else if (state.brake && drive) a -= P.accel * 0.6 * state.brake;
  }
  // Engine braking: lifting off in gear slows the car (about 30 mph → 0 in ~11 s), on top of rolling
  // resistance and drag. Only with the engine running and no pedal pressed.
  if (drive && !state.throttle && !state.brake && !hard && speedAbs > 0.3) a -= dir * Math.min(1.2, 0.4 + 0.03 * speedAbs);
  if (hard && speedAbs > 0.05) a -= dir * P.hardBrake;
  if (speedAbs > vmax) a -= dir * 2.5; // scrub speed gently when leaving the road

  let nv = v + a * dt;
  if ((v > 0 && nv < 0) || (v < 0 && nv > 0)) nv = 0;
  // Static friction: without throttle (or S held to reverse from a stop) a slow car settles to rest
  // instead of creeping forever below the rolling-resistance threshold.
  const reversing = state.brake > 0 && drive && v <= 0.3;
  if (!state.throttle && !reversing && Math.abs(nv) < 0.25) nv = 0;

  // Bicycle-model steering; less lock at speed, more with the hard brake.
  // Grip-limited steering: full input never asks the tyres for more than ~0.5 g sideways (0.75 g with
  // the hand/hard brake for tighter turns). At walking pace the wheels can reach full lock (~34°).
  const latMax = (hard ? 0.8 : 0.6) * 9.81;
  const steerMax = speedAbs > 0.5 ? Math.min(0.6, Math.atan((P.wheelbase * latMax) / (speedAbs * speedAbs))) : 0.6;
  state.steerAngle = state.steer * steerMax; // road-wheel angle (rad) — what the front wheels show
  const yaw = (nv * Math.tan(state.steerAngle)) / P.wheelbase;
  state.yawRate = yaw;
  state.heading = (((state.heading - ((yaw * 180) / Math.PI) * dt) % 360) + 360) % 360;

  let dist = nv * dt;
  const h = (state.heading * Math.PI) / 180;
  const fx = Math.sin(h);
  const fz = -Math.cos(h);

  // Bumper probes (centre and both corners) stop the car at walls, trees, poles and people.
  if (worldReady && Math.abs(dist) > 1e-6) {
    const reach = Math.sign(nv) * car.halfLength + dist;
    const sgn = Math.sign(nv);
    let hit = null;
    for (const o of [-0.97, -0.5, 0, 0.5, 0.97]) { // across the full body width
      const px = localX + fx * reach - fz * o;
      const pz = localZ + fz * reach + fx * o;
      const base = { side: o, front: nv > 0 };
      const obj = world.hitObstacle(px, pz, 0.45);
      if (obj) hit = { ...base, object: obj };
      const tc = !hit && traffic.hit(px, pz);
      if (tc) {
        hit = { ...base, object: 'vehicle', car: tc };
        if (Math.abs(nv) > 2) traffic.crash(tc, px, pz, fx * sgn, fz * sgn, Math.min(1, Math.abs(nv) / 24));
      }
      const ph = !hit && peds.hit(px, pz, 0.45, { speed: Math.abs(nv), dx: fx * sgn, dz: fz * sgn });
      if (ph) hit = { ...base, object: 'pedestrian', ped: ph.ped, knocked: ph.knocked, injury: ph.injury };
      if (hit) break;
    }
    if (hit) {
      onCollision(nv, hit);
      if (hit.object === 'pedestrian' && hit.knocked) {
        nv *= 0.93; // a ~75 kg person barely slows a ~1.6 t car
      } else {
        nv = Math.abs(nv) > 2 ? -0.15 * nv : 0; // bounce off hard hits, stop dead on a gentle push
        dist = 0;
      }
    }

    // Side panels: block any move that would push a flank point into a building (scraping along a
    // wall, or the body swinging in while turning). Moves that get out of a building are allowed.
    if (dist !== 0) {
      const nx = localX + fx * dist;
      const nz = localZ + fz * dist;
      for (const lon of [-car.halfLength * 0.6, car.halfLength * 0.6]) {
        for (const lat of [-1.0, 1.0]) {
          const wasIn = world.hitObstacle(localX + fx * lon - fz * lat, localZ + fz * lon + fx * lat, 0) === 'building';
          const willBe = world.hitObstacle(nx + fx * lon - fz * lat, nz + fz * lon + fx * lat, 0) === 'building';
          if (willBe && !wasIn) {
            onCollision(nv, { object: 'building', side: lat, front: lon > 0, scrape: true });
            nv = 0;
            dist = 0;
          }
        }
      }
    }
  }

  state.accel += ((nv - v) / dt - state.accel) * (1 - Math.exp(-dt * 6));
  if (dist === 0 && Math.abs(nv) > 0) state.accel = 0;
  state.speed = nv;
  state.braking = (state.brake > 0.05 && v > 0.3) || (hard && speedAbs > 0.3);

  state.lat += (dist * Math.cos(h)) / M_PER_DEG;
  state.lon += (dist * Math.sin(h)) / (M_PER_DEG * Math.cos((state.lat * Math.PI) / 180));
  state.odometerM += Math.abs(dist);
  state.wheelSpin += dist / 0.34;
  if (trip) {
    trip.distanceM += Math.abs(dist);
    trip.maxSpeed = Math.max(trip.maxSpeed, Math.abs(nv));
  }

  // Simulated 6-speed gearbox for RPM / engine sound.
  const g = Math.min(5, Math.floor(speedAbs / 10));
  const within = (speedAbs - g * 10) / 10;
  state.rpm = state.ignition ? 800 + (g === 0 ? within * 4200 : 1800 + within * 3600) * (0.55 + 0.45 * state.throttle) : 0;
  if (signals.pto && state.ignition) state.rpm = 1250 + Math.sin(performance.now() / 300) * 15; // PTO holds a fixed engine speed
}

// Red-light running: entering a signalised junction while your direction has red.
const insideJunctions = new Set();
function checkSignals(now) {
  const h = (state.heading * Math.PI) / 180;
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  for (const j of world.signalsNear(localX, localZ, 30)) {
    const inside = Math.hypot(localX - j.x, localZ - j.z) < j.r;
    if (inside && !insideJunctions.has(j)) {
      insideJunctions.add(j);
      const st = signalState(j, signalAxis(j, fx, fz), now / 1000);
      if (st === 'red' && state.ignition && Math.abs(state.speed) > 2) {
        telem.emit('red_light_violation', { ...snapshot(), signal_state: st }, trip?.id ?? null);
        if (trip) trip.redLights = (trip.redLights || 0) + 1;
        toast('🚦 Ran a red light');
      }
    } else if (!inside && insideJunctions.has(j)) insideJunctions.delete(j);
  }
}

let lastFuelHint = 0;
function outOfFuelHint() {
  if (performance.now() - lastFuelHint < 4000) return;
  lastFuelHint = performance.now();
  toast('⛽ Out of fuel — press F to refuel');
}

// ---------------------------------------------------------------------------
// Roads: detection and snapping
// ---------------------------------------------------------------------------
const SNAP_RANK = { motorway: 3, trunk: 3, primary: 2, secondary: 2, tertiary: 1, minor: 1 };

function detectRoad() {
  const near = world.nearestRoad(localX, localZ, 30);
  state.onRoad = Boolean(near && near.d <= near.seg.hw + 1.2);
  state.roadClass = state.onRoad ? near.seg.cls : '';
  state.roadName = state.onRoad ? world.roadName(localX, localZ, near.seg.cls) : '';
}

// Put the car in the right-hand lane of the nearest real street.
function snapToRoad() {
  const best = world.nearestRoad(localX, localZ, 250, (d, s) => (s.cls === 'service' ? d + 40 : d - (SNAP_RANK[s.cls] || 0) * 15));
  if (!best) return false;
  const s = best.seg;
  let hdg = ((Math.atan2(s.bx - s.ax, -(s.bz - s.az)) * 180) / Math.PI + 360) % 360;
  if (Math.abs(((hdg - state.heading + 540) % 360) - 180) > 90) hdg = (hdg + 180) % 360;
  if (s.oneway) {
    // keep the direction of travel the road was drawn in
    hdg = ((Math.atan2(s.bx - s.ax, -(s.bz - s.az)) * 180) / Math.PI + 360) % 360;
  }
  const h = (hdg * Math.PI) / 180;
  const lane = laneCenterOffset(s.hw, s.oneway, s.parking);
  const x = best.px + Math.cos(h) * lane;
  const z = best.pz + Math.sin(h) * lane;
  [state.lat, state.lon] = world.toLatLon(x, z);
  state.heading = hdg;
  chaseInit = false;
  return true;
}

let snapPending = false;

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------
let chaseInit = false;
const camPos = new THREE.Vector3();
const camLook = new THREE.Vector3();
let shake = 0;

// ---------------------------------------------------------------------------
// Camera control: drag to orbit / look around, wheel to zoom, Q/E orbit, B look back, V reset
// ---------------------------------------------------------------------------
const UP = new THREE.Vector3(0, 1, 0);
const VIEW_DEFAULT = { yaw: 0, pitch: 0.17, dist: 6.6, lookYaw: 0, lookPitch: 0, zoom: 1 };
const view = { ...VIEW_DEFAULT, dragging: false, lastInput: 0 };

function resetView(announce = true) {
  Object.assign(view, VIEW_DEFAULT);
  if (announce) toast('View reset');
}

{
  const canvas = renderer.domElement;
  canvas.style.touchAction = 'none';
  canvas.style.cursor = 'grab';
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    view.dragging = true;
    view.lastInput = performance.now();
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!view.dragging) return;
    view.lastInput = performance.now();
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (cameraMode === 'chase') {
      view.yaw -= dx * 0.006;
      view.pitch = THREE.MathUtils.clamp(view.pitch + dy * 0.004, 0.02, 1.35);
    } else {
      view.lookYaw = THREE.MathUtils.clamp(view.lookYaw - dx * 0.004, -2.6, 2.6);
      view.lookPitch = THREE.MathUtils.clamp(view.lookPitch - dy * 0.004, -0.7, 0.6);
    }
  });
  const end = (e) => {
    view.dragging = false;
    canvas.style.cursor = 'grab';
    if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const f = Math.exp(e.deltaY * 0.0012);
      if (cameraMode === 'chase') view.dist = THREE.MathUtils.clamp(view.dist * f, 3, 30);
      else view.zoom = THREE.MathUtils.clamp(view.zoom * f, 0.45, 1.2);
    },
    { passive: false },
  );
  canvas.addEventListener('dblclick', () => resetView());
  addEventListener('keydown', (e) => {
    if (!isTyping() && e.code === 'KeyV' && !e.repeat) resetView();
  });
}

function updateCamera(dt, now) {
  const h = (state.heading * Math.PI) / 180;
  const fwd = new THREE.Vector3(Math.sin(h), 0, -Math.cos(h));
  const speed = Math.abs(state.speed);
  const carPos = car.group.position;
  shake = Math.max(0, shake - dt * 2);
  // Smooth (not per-frame random) motion: crash shake decays quickly; a faint road texture is felt only
  // from inside the car.
  const tt = now / 1000;
  const wobble = (a, b) => Math.sin(tt * a) * 0.6 + Math.sin(tt * b + 1.7) * 0.4;
  const crash = shake * 0.06;
  const road = cameraMode === 'chase' ? 0 : 0.0018 * Math.min(1, speed / 25);

  // Keyboard orbit (Q/E) and look-back (hold B).
  const orbitKeys = (held('KeyE') ? 1 : 0) - (held('KeyQ') ? 1 : 0);
  if (orbitKeys || view.dragging) view.lastInput = now;
  // While driving, a camera you've swung round drifts back behind the car ~2.5 s after you let go,
  // so the view doesn't stay skewed. Parked, it stays exactly where you put it (V resets instantly).
  if (speed > 3 && now - view.lastInput > 2500) {
    const settle = Math.exp(-dt * 1.2);
    view.yaw = Math.atan2(Math.sin(view.yaw), Math.cos(view.yaw)) * settle;
    view.lookYaw *= settle;
    view.lookPitch *= settle;
  }
  if (orbitKeys) {
    if (cameraMode === 'chase') view.yaw += orbitKeys * dt * 1.6;
    else view.lookYaw = THREE.MathUtils.clamp(view.lookYaw - orbitKeys * dt * 1.6, -2.6, 2.6);
  }
  const lookBack = held('KeyB') ? Math.PI : 0;

  if (cameraMode === 'chase') {
    // Orbit camera: yaw/pitch/distance are relative to the car, so the angle holds while driving.
    const yaw = view.yaw + lookBack;
    let dist = view.dist + speed * 0.035;
    const back = fwd.clone().negate().applyAxisAngle(UP, yaw);
    const lookAhead = Math.max(0, Math.cos(yaw)) * 5;
    const look = carPos.clone().addScaledVector(fwd, lookAhead).add(new THREE.Vector3(0, 1.1, 0));
    let lift = 0;
    const place = (d) =>
      carPos
        .clone()
        .addScaledVector(back, d * Math.cos(view.pitch))
        .add(new THREE.Vector3(0, 1.2 + d * Math.sin(view.pitch) + speed * 0.01 + lift, 0));
    // Don't end up inside a building: pull in (never closer than the car allows), then rise above it.
    const blocked = (p) => world.hitObstacle(p.x, p.z, 0.6) === 'building';
    let want = place(dist);
    for (let i = 0; i < 6 && dist > 3.8 && blocked(want); i++) want = place((dist = Math.max(3.8, dist * 0.8)));
    for (let i = 0; i < 6 && blocked(want); i++) {
      lift += 1.5;
      want = place(dist);
    }
    if (!chaseInit) {
      camPos.copy(want);
      camLook.copy(look);
      chaseInit = true;
    }
    const k = 1 - Math.exp(-dt * (view.dragging || orbitKeys || lookBack ? 18 : 5));
    camPos.lerp(want, k);
    camPos.y = Math.max(0.4, camPos.y);
    camLook.lerp(look, 1 - Math.exp(-dt * 9));
    camera.position.copy(camPos);
    camera.position.y += crash * wobble(31, 47);
    camera.position.x += crash * wobble(37, 23);
    camera.lookAt(camLook);
    camera.fov = 62 + Math.min(16, speed * 0.32);
  } else {
    // Cockpit / hood: rigidly attached to the car with a little head motion from g-forces.
    const lateral = THREE.MathUtils.clamp(-state.yawRate * state.speed * 0.006, -0.06, 0.06);
    const pitch = THREE.MathUtils.clamp(state.accel * 0.006, -0.05, 0.04);
    const eye = cameraMode === 'cockpit' ? car.driverEye.clone() : new THREE.Vector3(0, 1.3, -1.25);
    eye.x += lateral + (road + crash) * wobble(29, 41);
    eye.y += (road + crash) * wobble(43, 61);
    car.group.updateMatrixWorld();
    camera.position.copy(car.group.localToWorld(eye));
    camera.quaternion.copy(car.group.quaternion);
    camera.rotateY(view.lookYaw + lookBack); // free look (head turn)
    camera.rotateX((car.model && cameraMode === 'cockpit' ? -0.04 : -0.07) + pitch + view.lookPitch);
    camera.rotateZ(lateral * 0.6);
    camera.fov = (cameraMode === 'cockpit' ? 72 : 66) + Math.min(10, speed * 0.18);
  }
  // Keep a sensible horizontal field of view on tall/narrow windows.
  const minHfov = cameraMode === 'chase' ? 75 : 95;
  const vForH = (2 * Math.atan(Math.tan((minHfov * Math.PI) / 360) / camera.aspect) * 180) / Math.PI;
  camera.fov = Math.min(105, Math.max(camera.fov, vForH));
  if (cameraMode !== 'chase') camera.fov *= view.zoom; // wheel zoom inside the car
  window.cvDrive?.cameraHook?.(camera, car.group); // test hook: lets QA scripts frame shots
  camera.updateProjectionMatrix();
  sky.position.copy(camera.position);

  // Shadow camera follows the car.
  sun.position.copy(carPos).addScaledVector(SUN_DIR, 250);
  sun.target.position.copy(carPos);
  ground.position.set(Math.round(carPos.x / 8) * 8, 0, Math.round(carPos.z / 8) * 8);
}

// ---------------------------------------------------------------------------
// Minimap (live MapLibre map)
// ---------------------------------------------------------------------------
let minimap = null;
try {
  minimap = new maplibregl.Map({
    container: 'minimap',
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [state.lon, state.lat],
    zoom: 16,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
  });
} catch (err) {
  console.warn('minimap unavailable', err);
}

// ---------------------------------------------------------------------------
// Teleport / search
// ---------------------------------------------------------------------------
function rebuildWorldAt(lat, lon) {
  world.setOrigin(lat, lon);
  world.update(lat, lon);
  snapPending = true;
  $('loading').classList.remove('hidden');
}

function teleport(lat, lon, heading, label) {
  const wasDriving = Boolean(trip);
  if (trip) endTrip('relocated');
  Object.assign(state, { lat, lon, heading, speed: 0, accel: 0 });
  peds.clear();
  traffic.clear();
  skids.clear();
  rebuildWorldAt(lat, lon);
  if (wasDriving) startTrip();
  savePosition();
  toast(`Now driving in ${label}`);
  document.activeElement?.blur();
}

const presetSel = $('preset');
presetSel.innerHTML =
  '<option value="">Jump to a city…</option>' + PRESETS.map((p, i) => `<option value="${i}">${p.name}</option>`).join('');
presetSel.addEventListener('change', () => {
  const p = PRESETS[presetSel.value];
  if (p) teleport(p.lat, p.lon, p.heading, p.name.split(' — ')[0]);
  presetSel.value = '';
});

$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search-input').value.trim();
  if (!q) return;
  toast('Searching…');
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`;
    const [hit] = await (await fetch(url, { headers: { accept: 'application/json' } })).json();
    if (!hit) return toast(`No US match for “${q}”`);
    teleport(Number(hit.lat), Number(hit.lon), state.heading, hit.display_name.split(',').slice(0, 2).join(','));
    $('search-input').value = '';
  } catch (err) {
    toast(`Search failed: ${err.message}`);
  }
});

let resetting = false;
function savePosition() {
  if (resetting) return; // don't write the old car back after a reset
  store.set(`cv_pos_${vehicleId}`, { lat: state.lat, lon: state.lon, heading: state.heading });
  store.set(`cv_odo_${vehicleId}`, Math.round(state.odometerM));
  store.set(`cv_sig_${vehicleId}`, signals.toJSON());
}

// Close the trip cleanly if the tab is closed while driving.
addEventListener('pagehide', () => {
  if (resetting) return;
  if (state.ignition) {
    endTrip('app_closed');
    state.ignition = false;
    state.speed = 0;
    telem.emit('ignition_off', snapshot());
  }
  savePosition();
  telem.beacon();
});

// ---------------------------------------------------------------------------
// Engine sound
// ---------------------------------------------------------------------------
let audio = null;
let muted = store.get('cv_muted', false);
function initAudio() {
  if (audio) return;
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc2.type = 'square';
    filter.type = 'lowpass';
    filter.frequency.value = 700;
    gain.gain.value = 0;
    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain).connect(ctx.destination);
    osc.start();
    osc2.start();
    // Tyre squeal: band-passed noise, faded in while the tyres slide.
    const noise = ctx.createBufferSource();
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noise.buffer = buf;
    noise.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1500;
    band.Q.value = 6;
    const squeal = ctx.createGain();
    squeal.gain.value = 0;
    noise.connect(band).connect(squeal).connect(ctx.destination);
    noise.start();
    audio = { ctx, osc, osc2, gain, squeal, band };
  } catch {
    /* no audio */
  }
}
function toggleMute() {
  muted = !muted;
  store.set('cv_muted', muted);
  toast(muted ? 'Engine sound off' : 'Engine sound on');
}
function updateAudio() {
  if (!audio) return;
  const t = audio.ctx.currentTime;
  const f = 30 + state.rpm / 45;
  audio.osc.frequency.setTargetAtTime(f, t, 0.05);
  audio.osc2.frequency.setTargetAtTime(f / 2, t, 0.05);
  audio.gain.gain.setTargetAtTime(state.ignition && !muted ? 0.035 + 0.04 * state.throttle : 0, t, 0.1);
  audio.squeal.gain.setTargetAtTime(muted ? 0 : skidIntensity * 0.06, t, 0.05);
  audio.band.frequency.setTargetAtTime(1300 + skidIntensity * 600, t, 0.1);
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
$('vin').textContent = vehicleId;

const LOG_CLASS = {
  trip_start: 'trip', trip_end: 'trip', ignition_on: 'ign', ignition_off: 'ign', pto_engaged: 'ign', pto_disengaged: 'ign',
  harsh_braking: 'harsh', harsh_acceleration: 'harsh', harsh_cornering: 'harsh', collision: 'harsh', speeding_start: 'harsh', red_light_violation: 'harsh',
  long_idle_start: 'warn', tire_pressure_low: 'warn', low_fuel: 'warn', engine_overheat: 'warn',
};
telem.onEvent((ev) => {
  if (ev.event_type === 'location' || ev.event_type === 'heartbeat') return;
  const li = document.createElement('li');
  li.className = LOG_CLASS[ev.event_type] || '';
  li.innerHTML = `${ev.timestamp.slice(11, 19)} <b>${ev.event_type}</b> ${ev.trip_id ? ev.trip_id.slice(0, 8) : ''}`;
  const log = $('event-log');
  log.prepend(li);
  while (log.children.length > 8) log.lastChild.remove();
});

function updateHud() {
  const mph = Math.abs(state.speed) * MPS_TO_MPH;
  $('speed').textContent = Math.round(mph);
  $('gear').textContent = gear();
  $('rpm-fill').style.width = `${Math.min(100, (state.rpm / 7000) * 100)}%`;
  $('rpm-label').textContent = `${Math.round(state.rpm).toLocaleString()} RPM`;
  $('speedo').classList.toggle('dim', cameraMode === 'cockpit' && !car.model);

  const ign = $('ignition');
  ign.textContent = state.ignition ? 'ON' : 'OFF';
  ign.className = `pill ${state.ignition ? 'on' : 'off'}`;
  $('start-hint').classList.toggle('hidden', state.ignition || !$('loading').classList.contains('hidden'));

  $('trip').textContent = trip ? trip.id.slice(0, 8) : '—';
  $('trip-dist').textContent = trip ? `${(trip.distanceM / 1609.344).toFixed(2)} mi` : '—';
  $('trip-time').textContent = trip ? fmtDur((Date.now() - trip.startedAt) / 1000) : '—';
  $('odo').textContent = `${(state.odometerM / 1609.344).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mi`;

  const pos = gps.report(state.lat, state.lon);
  $('gps-fix').innerHTML = `<span class="pill ${gps.fix === '3D' ? 'on' : 'warn'}">${gps.fix}</span> ${gps.sats} sats · HDOP ${gps.hdop}`;
  $('latlon').textContent = `${pos.lat.toFixed(6)}, ${pos.lon.toFixed(6)}`;
  $('heading').textContent = `${Math.round(state.heading)}°`;
  $('road').innerHTML = state.onRoad ? state.roadName || 'Unnamed road' : '<span class="pill warn">OFF-ROAD</span>';

  // Speed limit sign, speeding highlight
  const limit = state.onRoad ? speedLimitMph(state.roadClass) : null;
  $('limit-sign').classList.toggle('hidden', !limit);
  if (limit) $('limit-value').textContent = limit;
  $('speedo').classList.toggle('over', Boolean(limit && mph > limit + SPEEDING_TOLERANCE_MPH));

  // Vehicle signals
  const sig = signals.snapshot();
  const tp = sig.tire_pressure_psi;
  const tyre = (w) => `<span class="${tp[w] < 28 ? 'bad' : ''}">${Math.round(tp[w])}</span>`;
  $('tires').innerHTML = `${tyre('fl')} ${tyre('fr')} / ${tyre('rl')} ${tyre('rr')} psi`;
  $('fuel').innerHTML = `<span class="${sig.fuel_level_pct < 15 ? 'bad' : ''}">${sig.fuel_level_pct.toFixed(0)}%</span> · ${sig.fuel_level_l.toFixed(1)} L`;
  $('engine').innerHTML = `<span class="${sig.coolant_temp_c > 105 ? 'bad' : ''}">${sig.coolant_temp_c}°C</span> · ${sig.battery_voltage.toFixed(1)} V · ${sig.engine_load_pct}%`;
  const dmg = Math.round(playerDamage?.damage ?? 0);
  $('damage').innerHTML = `<span class="${dmg > 60 ? 'bad' : dmg > 25 ? 'warnc' : ''}">${dmg}%</span>${airbagDeployed ? ' · airbag' : ''}`;
  const pto = $('pto');
  pto.textContent = signals.pto ? 'ENGAGED' : 'off';
  pto.className = `pill ${signals.pto ? 'warn' : 'off'}`;
  const warnings = [];
  const flats = Object.entries(sig.tire_pressure_psi).filter(([, p]) => p < 15).map(([w]) => w.toUpperCase());
  if (flats.length) warnings.push(`Flat tyre ${flats.join(', ')}: speed limited · press R`);
  else if (Object.values(sig.tire_pressure_psi).some((p) => p < 28)) warnings.push('Low tyre pressure · press R');
  if (dmg > 60) warnings.push(`Damage ${dmg}%: limp mode · press R`);
  if (sig.fuel_level_pct < 15) warnings.push('Low fuel · press F');
  if (sig.coolant_temp_c > 105) warnings.push('Engine overheating');
  const alertsEl = $('alerts');
  alertsEl.innerHTML = warnings.map((w) => `<div>⚠ ${w}</div>`).join('');
  alertsEl.classList.toggle('hidden', !warnings.length);
  $('idle').textContent = idleS > 1 ? `${Math.floor(idleS)} s${idleAlert ? ' ⚠' : ''}` : '—';
  $('camera-btn').textContent = `📷 ${CAMERA_LABEL[cameraMode]} (C)`;

  const link = $('link');
  if (!collector) {
    link.textContent = 'not configured';
    link.className = 'pill warn';
  } else {
    link.textContent = telem.connected ? 'live' : telem.lastError ? 'offline' : 'connecting';
    link.className = `pill ${telem.connected ? 'on' : 'off'}`;
  }
  $('sent').textContent = telem.sent.toLocaleString();
  $('queued').textContent = telem.queue.length.toLocaleString();
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let lastFrame = performance.now();
let lastSample = 0;
let lastHeartbeat = 0;
let lastRoadCheck = 0;
let lastWorldUpdate = 0;
let lastTreeUpdate = 0;
let lastSignalUpdate = 0;
let lastHud = 0;
let lastSave = 0;

let lastGood = null;
function frame(now) {
  // Only ever simulate forward in time: a non-increasing timestamp (clock hiccup, manual stepping) just
  // re-renders. A negative dt would run the input smoothing backwards and blow the state up.
  const raw = (now - lastFrame) / 1000;
  if (!(raw > 0)) {
    renderer.render(scene, camera);
    return;
  }
  const dt = Math.min(0.05, raw);
  lastFrame = now;
  // Never let a corrupted vehicle state reach the physics or telemetry: fall back to the last good one.
  if (![state.lat, state.lon, state.speed, state.heading, state.steer, state.accel].every(Number.isFinite)) {
    if (lastGood) Object.assign(state, lastGood);
    else Object.assign(state, { speed: 0, accel: 0, steer: 0, steerAngle: 0, yawRate: 0 });
  } else {
    lastGood = { lat: state.lat, lon: state.lon, heading: state.heading, speed: state.speed, accel: state.accel, steer: state.steer, steerAngle: state.steerAngle, yawRate: state.yawRate };
  }

  const ready = world.isReady(state.lat, state.lon);
  if (ready && snapPending) {
    [localX, localZ] = world.toLocal(state.lat, state.lon);
    snapToRoad();
    snapPending = false;
    savePosition();
  }
  if (ready && !$('loading').classList.contains('hidden')) $('loading').classList.add('hidden');

  [localX, localZ] = world.toLocal(state.lat, state.lon);
  updatePhysics(dt, ready && !snapPending);
  [localX, localZ] = world.toLocal(state.lat, state.lon);
  checkHarsh(now);
  checkCornering(now);
  checkEvents(dt, now);
  if (ready) checkSignals(now);

  car.group.position.set(localX, 0, localZ);
  car.update(state, dt);
  updateSkids();
  car.updateCluster(Math.abs(state.speed) * MPS_TO_MPH, state.rpm, gear(), now);
  peds.update(dt, localX, localZ, state.speed, state.heading, now);
  traffic.update(dt, { x: localX, z: localZ, length: car.halfLength * 2, width: 2.0 }, peds.peds, now);
  if ((playerDamage?.damage ?? 0) > 35 || signals.overheat) {
    smoke.emit(car.group.localToWorld(new THREE.Vector3(0, 1.0, -car.halfLength + 0.9)), Math.min(1, (playerDamage?.damage ?? 50) / 100), dt);
  }
  smoke.update(dt);
  updateCamera(dt, now);
  renderer.render(scene, camera);

  if (minimap) minimap.jumpTo({ center: [state.lon, state.lat], bearing: state.heading });

  if (ready && now - lastRoadCheck > 150) {
    lastRoadCheck = now;
    detectRoad();
  }
  if (now - lastSignalUpdate > 200) {
    lastSignalUpdate = now;
    world.updateSignals(now / 1000);
  }
  if (now - lastTreeUpdate > 500) {
    lastTreeUpdate = now;
    treeField.update(world.trees(), localX, localZ);
    parkedField.update(world.parked(), localX, localZ);
  }
  if (now - lastWorldUpdate > 1000) {
    lastWorldUpdate = now;
    world.update(state.lat, state.lon);
    if (world.loading) $('loading-text').textContent = `Building the city around you… ${world.loading} tile(s) left`;
  }
  if (now - lastSample >= SAMPLE_MS) {
    lastSample = now;
    gps.step(now, Math.abs(state.speed));
    if (state.ignition) telem.emit('location', snapshot(), trip?.id ?? null);
    else if (now - lastHeartbeat >= HEARTBEAT_MS) {
      lastHeartbeat = now;
      telem.emit('heartbeat', snapshot());
    }
  }
  if (now - lastHud > 100) {
    lastHud = now;
    updateHud();
    updateAudio();
  }
  if (now - lastSave > 2000) {
    lastSave = now;
    savePosition();
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
try {
  await world.init();
} catch (err) {
  $('loading-text').textContent = `Could not reach the map tile service (${err.message}). Check your connection and reload.`;
  throw err;
}
rebuildWorldAt(state.lat, state.lon);
snapPending = !savedPos || params.has('lat');
renderer.setAnimationLoop(frame);
window.cvDrive.step = frame; // lets tests advance the game when the browser throttles animation frames
