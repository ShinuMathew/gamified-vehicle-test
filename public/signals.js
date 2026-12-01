// Simulated vehicle signals: tire pressure / temperature (TPMS), fuel, battery voltage,
// coolant temperature, engine load and PTO state. update() returns any threshold alerts.
const WHEELS = ['fl', 'fr', 'rl', 'rr'];
const PLACARD_PSI = 35; // cold inflation pressure
const LOW_PSI = 28; // TPMS warning (≈ 20 % under placard)
const TANK_L = 60;
const AMBIENT_C = 20;

const approach = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-dt * rate));

export class VehicleSignals {
  constructor(saved = {}, tankL = TANK_L) {
    this.tankL = tankL;
    this.tires = Object.fromEntries(
      WHEELS.map((w) => [w, { cold: saved.tires?.[w] ?? PLACARD_PSI + (Math.random() - 0.5) * 1.2, temp: AMBIENT_C, leak: 0, low: false }]),
    );
    this.fuelL = Math.min(tankL, saved.fuelL ?? tankL * (0.4 + Math.random() * 0.5));
    this.battery = 12.6;
    this.coolant = AMBIENT_C;
    this.load = 0;
    this.pto = false;
    this.lowFuel = this.fuelL / tankL < 0.15;
    this.overheat = false;
  }

  toJSON() {
    return { fuelL: this.fuelL, tires: Object.fromEntries(WHEELS.map((w) => [w, this.tires[w].cold])) };
  }

  pressure(w) {
    const t = this.tires[w];
    return (t.cold * (t.temp + 273.15)) / (AMBIENT_C + 273.15);
  }

  // How hard under-inflated tyres pull the car sideways: -1 (left) .. +1 (right), 0 when balanced.
  // Deflation counts from 20 psi down to flat; flats on both sides cancel out.
  get pull() {
    const d = (w) => Math.max(0, Math.min(1, (20 - this.pressure(w)) / 20));
    return (d('fr') + d('rr') - d('fl') - d('rl')) / 2;
  }

  get anyFlat() {
    return WHEELS.some((w) => this.pressure(w) < 15);
  }

  get fuelPct() {
    return (this.fuelL / this.tankL) * 100;
  }

  puncture(wheel, psiPerSec = 1.5) {
    this.tires[wheel].leak = Math.max(this.tires[wheel].leak, psiPerSec);
  }

  slowLeak(wheel = WHEELS[Math.floor(Math.random() * 4)]) {
    this.puncture(wheel, 0.05);
    return wheel;
  }

  repairTires() {
    for (const w of WHEELS) Object.assign(this.tires[w], { cold: PLACARD_PSI, leak: 0, low: false });
  }

  refuel() {
    const added = this.tankL - this.fuelL;
    this.fuelL = this.tankL;
    this.lowFuel = false;
    return added;
  }

  // ctx: { ignition, speed (m/s), throttle (0..1), boost, latG, damage (0..100) }
  update(dt, ctx) {
    const events = [];
    const kph = Math.abs(ctx.speed) * 3.6;

    // Engine load and fuel burn (L/h): idle + PTO + road load.
    this.load = ctx.ignition ? Math.min(100, 12 + ctx.throttle * 70 + kph * 0.15 + (this.pto ? 35 : 0) + (ctx.boost ? 15 : 0)) : 0;
    const lph = (ctx.ignition ? 0.9 + (this.pto ? 3.2 : 0) + kph * 0.075 * (0.5 + 0.5 * ctx.throttle) + (ctx.boost ? 4 : 0) : 0) * (ctx.fuelFactor ?? 1);
    this.fuelL = Math.max(0, this.fuelL - (lph * dt) / 3600);
    if (!this.lowFuel && this.fuelPct < 15) {
      this.lowFuel = true;
      events.push({ type: 'low_fuel', data: { fuel_level_pct: Math.round(this.fuelPct * 10) / 10 } });
    }

    // Battery: alternator charging while running, slow drain when off.
    const vTarget = ctx.ignition ? 14.1 + (Math.random() - 0.5) * 0.15 - this.load * 0.003 : 12.55 - (this.pto ? 0.3 : 0);
    this.battery = approach(this.battery, vTarget, ctx.ignition ? 0.8 : 0.02, dt);

    // Coolant: warms to ~90 °C (faster than real life), runs hot with front-end damage.
    const cTarget = ctx.ignition ? 90 + this.load * 0.08 + (ctx.damage > 60 ? (ctx.damage - 60) * 0.9 : 0) : AMBIENT_C;
    this.coolant = approach(this.coolant, cTarget, ctx.ignition ? 0.02 : 0.004, dt);
    if (!this.overheat && this.coolant > 110) {
      this.overheat = true;
      events.push({ type: 'engine_overheat', data: { coolant_temp_c: Math.round(this.coolant) } });
    } else if (this.overheat && this.coolant < 100) this.overheat = false;

    // Tires: heat up with speed and cornering; pressure follows temperature; leaks bleed it off.
    for (const w of WHEELS) {
      const t = this.tires[w];
      const tTarget = AMBIENT_C + kph * 0.18 + Math.abs(ctx.latG) * 12;
      t.temp = approach(t.temp, tTarget, 1 / 90, dt);
      if (t.leak) t.cold = Math.max(0, t.cold - t.leak * dt);
      const psi = this.pressure(w);
      if (!t.low && psi < LOW_PSI) {
        t.low = true;
        events.push({ type: 'tire_pressure_low', data: { wheel: w, pressure_psi: Math.round(psi * 10) / 10, threshold_psi: LOW_PSI } });
      } else if (t.low && psi > LOW_PSI + 2) t.low = false;
    }
    return events;
  }

  snapshot() {
    const r1 = (n) => Math.round(n * 10) / 10;
    return {
      tire_pressure_psi: Object.fromEntries(WHEELS.map((w) => [w, r1(this.pressure(w))])),
      tire_temp_c: Object.fromEntries(WHEELS.map((w) => [w, Math.round(this.tires[w].temp)])),
      fuel_level_pct: r1(this.fuelPct),
      fuel_level_l: r1(this.fuelL),
      battery_voltage: Math.round(this.battery * 100) / 100,
      coolant_temp_c: Math.round(this.coolant),
      engine_load_pct: Math.round(this.load),
      pto_active: this.pto,
    };
  }
}
