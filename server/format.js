// Pretty console formatting for telemetry events.

const CODES = {
  dim: 2, bold: 1, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, gray: 90,
};

export function makeColors(enabled) {
  const c = {};
  for (const [name, code] of Object.entries(CODES)) {
    c[name] = (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  }
  return c;
}

const fmtNum = (n, digits = 1) =>
  typeof n === 'number' && Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '–';

const pad = (s, n) => String(s).padEnd(n);

function clock(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '??:??:??';
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function duration(sec) {
  if (typeof sec !== 'number') return '–';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return (h ? `${h}h ` : '') + `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

export function makeFormatter({ color = true } = {}) {
  const c = makeColors(color);

  const TYPE_STYLE = {
    trip_start: (s) => c.bold(c.green(s)),
    trip_end: (s) => c.bold(c.magenta(s)),
    ignition_on: (s) => c.bold(c.yellow(s)),
    ignition_off: (s) => c.yellow(s),
    location: (s) => c.cyan(s),
    heartbeat: (s) => c.gray(s),
    harsh_braking: (s) => c.bold(c.red(s)),
    harsh_acceleration: (s) => c.bold(c.red(s)),
    collision: (s) => c.bold(c.red(s)),
    harsh_cornering: (s) => c.bold(c.red(s)),
    speeding_start: (s) => c.bold(c.red(s)),
    speeding_end: (s) => c.red(s),
    long_idle_start: (s) => c.bold(c.yellow(s)),
    long_idle_end: (s) => c.yellow(s),
    pto_engaged: (s) => c.bold(c.blue(s)),
    pto_disengaged: (s) => c.blue(s),
    tire_pressure_low: (s) => c.bold(c.yellow(s)),
    low_fuel: (s) => c.bold(c.yellow(s)),
    engine_overheat: (s) => c.bold(c.red(s)),
    refuel: (s) => c.green(s),
    vehicle_repaired: (s) => c.green(s),
    vehicle_reset: (s) => c.bold(c.magenta(s)),
    red_light_violation: (s) => c.bold(c.red(s)),
    stop_sign_violation: (s) => c.bold(c.red(s)),
    vehicle_selected: (s) => c.bold(c.cyan(s)),
    forward_collision_warning: (s) => c.bold(c.red(s)),
    automatic_emergency_braking: (s) => c.bold(c.red(s)),
    lane_departure_warning: (s) => c.bold(c.yellow(s)),
    blind_spot_warning: (s) => c.bold(c.yellow(s)),
    adaptive_cruise_control: (s) => c.blue(s),
    adas_settings_changed: (s) => c.blue(s),
  };

  const ICON = {
    trip_start: '▶', trip_end: '■', ignition_on: '⚡', ignition_off: '○',
    location: '•', heartbeat: '♡', harsh_braking: '!', harsh_acceleration: '!', collision: '✖',
    harsh_cornering: '↻', speeding_start: '▲', speeding_end: '▽', long_idle_start: '⏱', long_idle_end: '⏱',
    pto_engaged: '⚙', pto_disengaged: '⚙', tire_pressure_low: '◎', low_fuel: '⛽', engine_overheat: '♨',
    refuel: '⛽', vehicle_repaired: '✓', vehicle_reset: '↺', red_light_violation: '🚦',
    stop_sign_violation: '🛑', vehicle_selected: '🚘', forward_collision_warning: '⚠', automatic_emergency_braking: '⛔',
    lane_departure_warning: '↔', blind_spot_warning: '◩', adaptive_cruise_control: '⏩', adas_settings_changed: '🛡',
  };

  function locationPart(d) {
    const loc = d.location || {};
    const sp = d.speed || {};
    const odo = d.odometer || {};
    const gps = d.gps || {};
    const lat = typeof loc.lat === 'number' ? loc.lat.toFixed(6) : '–';
    const lon = typeof loc.lon === 'number' ? loc.lon.toFixed(6) : '–';
    const hdg = typeof loc.heading_deg === 'number' ? String(Math.round(loc.heading_deg)).padStart(3, '0') : '–';
    const gpsStr = `${gps.fix ?? '?'} ${gps.satellites ?? '?'}sat hdop ${fmtNum(gps.hdop)}`;
    const gpsCol = gps.fix === '3D' ? c.gray(gpsStr) : c.yellow(gpsStr);
    const road = d.road?.on_road === false ? c.yellow('off-road') : c.gray(d.road?.name || '');
    return [
      `${lat},${lon} hdg ${hdg}°`,
      `${fmtNum(sp.mph).padStart(5)} mph`,
      `odo ${fmtNum(odo.mi)} mi`,
      gpsCol,
      road,
    ].join(c.gray(' │ '));
  }

  const pad33 = ' '.repeat(33);

  return function format(ev) {
    const d = ev.data || {};
    const type = ev.event_type;
    const style = TYPE_STYLE[type] || ((s) => s);
    const vid = String(ev.vehicle_id || '?');
    const head = [
      c.gray(clock(ev.timestamp)),
      c.blue(pad(vid.length > 10 ? '…' + vid.slice(-9) : vid, 10)),
      style(pad(`${ICON[type] || '·'} ${String(type).toUpperCase()}`, 20)),
    ].join(' ');

    let line = `${head} ${locationPart(d)}`;

    if (type === 'trip_start') {
      line += `\n${' '.repeat(33)}${c.green('trip')} ${ev.trip_id}`;
    } else if (type === 'trip_end' && d.trip) {
      const t = d.trip;
      line +=
        `\n${' '.repeat(33)}${c.magenta('trip')} ${ev.trip_id}  reason=${d.reason || '-'}` +
        `\n${' '.repeat(33)}distance ${c.bold(fmtNum(t.distance_mi, 2) + ' mi')} · duration ${c.bold(duration(t.duration_s))}` +
        ` · avg ${fmtNum(t.avg_speed_mph)} mph · max ${fmtNum(t.max_speed_mph)} mph` +
        ` · harsh brake ${t.harsh_braking_count ?? 0} · harsh accel ${t.harsh_acceleration_count ?? 0} · harsh corner ${t.harsh_cornering_count ?? 0}` +
        `\n${pad33}collisions ${t.collision_count ?? 0} · speeding ${t.speeding_count ?? 0}× (${duration(t.speeding_duration_s)}) · idle ${duration(t.idle_duration_s)}` +
        ` · PTO ${duration(t.pto_duration_s)} · fuel used ${fmtNum(t.fuel_used_l, 2)} L` +
        `\n${pad33}ADAS: FCW ${t.forward_collision_warning_count ?? 0} · AEB ${t.automatic_emergency_braking_count ?? 0}` +
        ` · lane departure ${t.lane_departure_warning_count ?? 0} · blind spot ${t.blind_spot_warning_count ?? 0}`;
    } else if (type === 'harsh_braking' || type === 'harsh_acceleration') {
      line += `\n${' '.repeat(33)}${c.red(`${fmtNum(d.g_force, 2)} g (${fmtNum(d.accel_mps2, 2)} m/s²)`)}`;
    } else if (type === 'collision') {
      const who = d.other_vehicle
        ? `${d.other_vehicle.type} ${d.other_vehicle.id}`
        : d.pedestrian
          ? `pedestrian (${d.pedestrian.profile}${d.pedestrian.knocked_down ? ', knocked down' : ''}${d.pedestrian.injury_severity ? `, ${d.pedestrian.injury_severity} injury` : ''})`
          : d.object || 'object';
      line +=
        `\n${pad33}${c.red(`hit ${who} at ${fmtNum(d.impact_speed_mph)} mph · severity ${d.severity}`)}` +
        ` · ${d.damage_location || ''} · damage ${d.vehicle_health?.damage_pct ?? '?'}%${d.airbag_deployed ? c.bold(c.red(' · AIRBAG')) : ''}`;
    } else if (type === 'harsh_cornering') {
      line += `\n${pad33}${c.red(`${d.direction} turn · ${fmtNum(d.g_force, 2)} g lateral`)}`;
    } else if (type === 'speeding_start') {
      line += `\n${pad33}${c.red(`limit ${d.speed_limit_mph} mph · ${fmtNum(d.over_limit_mph)} mph over`)}`;
    } else if (type === 'speeding_end') {
      line += `\n${pad33}limit ${d.speed_limit_mph} mph · max ${fmtNum(d.max_speed_mph)} mph (+${fmtNum(d.max_over_limit_mph)}) · ${duration(d.duration_s)}`;
    } else if (type === 'long_idle_start') {
      line += `\n${pad33}idling ${duration(d.idle_duration_s)} (threshold ${d.idle_threshold_s}s)`;
    } else if (type === 'long_idle_end') {
      line += `\n${pad33}idled ${duration(d.idle_duration_s)} · fuel used ${fmtNum(d.fuel_used_l, 3)} L`;
    } else if (type === 'pto_disengaged') {
      line += `\n${pad33}PTO ran ${duration(d.duration_s)} · reason ${d.reason}`;
    } else if (type === 'tire_pressure_low') {
      line += `\n${pad33}${c.yellow(`${String(d.wheel).toUpperCase()} tyre ${fmtNum(d.pressure_psi)} psi (threshold ${d.threshold_psi})`)}`;
    } else if (type === 'low_fuel') {
      line += `\n${pad33}${c.yellow(`fuel ${fmtNum(d.fuel_level_pct)}%`)}`;
    } else if (type === 'engine_overheat') {
      line += `\n${pad33}${c.red(`coolant ${d.coolant_temp_c} °C`)}`;
    } else if (type === 'forward_collision_warning') {
      line += `\n${pad33}${c.red(`${d.target} ${fmtNum(d.distance_m)} m ahead · TTC ${fmtNum(d.ttc_s, 2)} s · closing ${fmtNum(d.relative_speed_mph)} mph`)}`;
    } else if (type === 'automatic_emergency_braking') {
      line +=
        d.phase === 'engaged'
          ? `\n${pad33}${c.red(`engaged for ${d.target} ${fmtNum(d.distance_m)} m ahead · TTC ${fmtNum(d.ttc_s, 2)} s at ${fmtNum(d.speed_mph)} mph`)}`
          : `\n${pad33}released · ${fmtNum(d.initial_speed_mph)} → ${fmtNum(d.final_speed_mph)} mph in ${fmtNum(d.duration_s, 2)} s`;
    } else if (type === 'lane_departure_warning') {
      line += `\n${pad33}${c.yellow(`${d.side} over the ${String(d.line).replace('_', ' ')} · ${fmtNum(d.lateral_speed_mps, 2)} m/s sideways`)}`;
    } else if (type === 'blind_spot_warning') {
      line += `\n${pad33}${c.yellow(`${d.vehicle} in the ${d.side} blind spot while indicating`)}`;
    } else if (type === 'adaptive_cruise_control') {
      line += `\n${pad33}${d.state}${d.reason ? ` (${d.reason})` : ''} · set ${d.set_speed_mph} mph`;
    } else if (type === 'refuel') {
      line += `\n${pad33}added ${fmtNum(d.fuel_added_l)} L (was ${fmtNum(d.fuel_before_pct)}%)`;
    }
    return line;
  };
}
