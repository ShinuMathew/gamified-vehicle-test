// Trip report: records every telemetry event of a trip (and the GPS path from its location samples),
// then shows a report when the trip ends: times, totals, a map of the route with the events pinned on
// it, and a timeline. The report can be downloaded as a self-contained HTML file (map snapshot, tables
// and the raw report JSON embedded).
// How each event type reads in the report: icon, label, severity, and a one-line detail.
const EVENT_INFO = {
  trip_start: ['▶', 'Trip started', 'info', () => ''],
  trip_end: ['■', 'Trip ended', 'info', (d) => `reason: ${String(d.reason || '').replace(/_/g, ' ')}`],
  harsh_braking: ['⚠', 'Harsh braking', 'bad', (d) => `${d.g_force} g`],
  harsh_acceleration: ['⚠', 'Harsh acceleration', 'bad', (d) => `${d.g_force} g`],
  harsh_cornering: ['↻', 'Harsh cornering', 'bad', (d) => `${d.direction} · ${d.g_force} g`],
  collision: ['💥', 'Collision', 'bad', (d) => `${d.other_vehicle ? d.other_vehicle.type : d.pedestrian ? 'pedestrian' : String(d.object).replace(/_/g, ' ')} at ${d.impact_speed_mph} mph · ${d.severity} · ${d.damage_location}${d.airbag_deployed ? ' · airbag' : ''}`],
  speeding_start: ['▲', 'Speeding', 'bad', (d) => `${d.over_limit_mph} mph over the ${d.speed_limit_mph} mph limit`],
  speeding_end: ['▽', 'Speeding ended', 'warn', (d) => `max ${d.max_speed_mph} mph for ${Math.round(d.duration_s)} s`],
  long_idle_start: ['⏱', 'Long idle', 'warn', (d) => `${Math.round(d.idle_duration_s)} s idling`],
  long_idle_end: ['⏱', 'Idle ended', 'info', (d) => `${Math.round(d.idle_duration_s)} s · ${d.fuel_used_l} L`],
  pto_engaged: ['⚙', 'PTO engaged', 'info', () => ''],
  pto_disengaged: ['⚙', 'PTO disengaged', 'info', (d) => `${Math.round(d.duration_s || 0)} s · ${d.reason || ''}`],
  tire_pressure_low: ['◎', 'Low tyre pressure', 'warn', (d) => `${String(d.wheel).toUpperCase()} ${d.pressure_psi} psi`],
  low_fuel: ['⛽', 'Low fuel', 'warn', (d) => `${d.fuel_level_pct}%`],
  engine_overheat: ['♨', 'Engine overheat', 'bad', (d) => `${d.coolant_temp_c} °C`],
  red_light_violation: ['🚦', 'Ran a red light', 'bad', () => ''],
  stop_sign_violation: ['🛑', 'Ran a stop sign', 'bad', (d) => `min ${d.min_speed_mph} mph`],
  refuel: ['⛽', 'Refuelled', 'info', (d) => `+${d.fuel_added_l} L`],
  vehicle_repaired: ['✓', 'Repaired', 'info', (d) => `${d.damage_repaired_pct}% damage repaired`],
  forward_collision_warning: ['⚠', 'Forward collision warning', 'bad', (d) => `${d.target} ${d.distance_m} m ahead · TTC ${d.ttc_s} s`],
  automatic_emergency_braking: ['⛔', 'Emergency braking', 'bad', (d) =>
    d.phase === 'engaged' ? `engaged for ${d.target} · TTC ${d.ttc_s} s at ${d.speed_mph} mph` : `released · ${d.initial_speed_mph} → ${d.final_speed_mph} mph`],
  lane_departure_warning: ['↔', 'Lane departure', 'warn', (d) => `${d.side} · ${String(d.line).replace(/_/g, ' ')}`],
  blind_spot_warning: ['◩', 'Blind-spot warning', 'warn', (d) => `${d.vehicle} on the ${d.side}`],
  adaptive_cruise_control: ['⏩', 'Adaptive cruise', 'info', (d) => `${d.state.replace(/_/g, ' ')}${d.reason ? ` (${d.reason.replace(/_/g, ' ')})` : ''} · ${d.set_speed_mph} mph`],
  adas_settings_changed: ['🛡', 'Driver assist', 'info', (d) => (d.enabled ? 'on' : 'off')],
};
const info = (type) => EVENT_INFO[type] || ['•', type.replace(/_/g, ' '), 'info', () => ''];
const detailOf = (type, d) => {
  try {
    return info(type)[3](d) || '';
  } catch {
    return '';
  }
};

const MAX_POINTS = 20000;
const MAX_EVENTS = 2000;

export class TripRecorder {
  constructor() {
    this.cur = null;
  }

  // Feed every telemetry event; only those carrying the current trip's id are kept.
  record(ev) {
    if (ev.event_type === 'trip_start') this.cur = { id: ev.trip_id, start: ev, path: [], events: [] };
    const c = this.cur;
    if (!c || ev.trip_id !== c.id) return null;
    const d = ev.data || {};
    const loc = d.location;
    if (loc && c.path.length < MAX_POINTS) {
      const mph = d.speed?.mph ?? 0;
      const last = c.path[c.path.length - 1];
      if (!last || last[0] !== loc.lon || last[1] !== loc.lat) c.path.push([loc.lon, loc.lat, Date.parse(ev.timestamp), mph]);
    }
    if (ev.event_type !== 'location' && ev.event_type !== 'heartbeat' && c.events.length < MAX_EVENTS) {
      c.events.push({
        time: ev.timestamp,
        type: ev.event_type,
        lat: loc?.lat ?? null,
        lon: loc?.lon ?? null,
        speed_mph: d.speed?.mph ?? null,
        road: d.road?.name ?? null,
        detail: detailOf(ev.event_type, d),
        data: strip(d),
      });
    }
    if (ev.event_type === 'trip_end') {
      this.cur = null;
      return buildReport(c, ev);
    }
    return null;
  }
}

// Event-specific fields only (the per-event vehicle snapshot is summarised elsewhere in the report).
function strip(d) {
  const skip = new Set(['location', 'speed', 'odometer', 'gps', 'signals', 'road', 'vehicle', 'vehicle_health', 'adas', 'ignition', 'gear', 'engine_rpm', 'trip']);
  return Object.fromEntries(Object.entries(d).filter(([k]) => !skip.has(k)));
}

function buildReport(c, end) {
  const s = c.start.data;
  const e = end.data;
  const t = e.trip || {};
  const counts = {};
  for (const ev of c.events) if (!['trip_start', 'trip_end'].includes(ev.type)) counts[ev.type] = (counts[ev.type] || 0) + 1;
  return {
    report_version: 1,
    trip_id: c.id,
    vehicle_id: end.vehicle_id,
    vehicle: e.vehicle || s.vehicle || null,
    start_time: t.start_time || c.start.timestamp,
    end_time: t.end_time || end.timestamp,
    end_reason: e.reason,
    start: { lat: s.location?.lat, lon: s.location?.lon, road: s.road?.name ?? null, odometer_mi: s.odometer?.mi },
    end: { lat: e.location?.lat, lon: e.location?.lon, road: e.road?.name ?? null, odometer_mi: e.odometer?.mi },
    summary: t,
    final_state: {
      fuel_level_pct: e.signals?.fuel_level_pct,
      damage_pct: e.vehicle_health?.damage_pct,
      airbag_deployed: e.vehicle_health?.airbag_deployed,
      tire_pressure_psi: e.signals?.tire_pressure_psi,
    },
    event_counts: counts,
    events: c.events,
    path: c.path,
  };
}

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTime = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });
const dur = (s) => {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
};
const n = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');
const SEV_COLOUR = { bad: '#ff5468', warn: '#ffb020', info: '#6fd3ff' };

function statsRows(r) {
  const t = r.summary;
  return [
    ['Start', `${dateTime(r.start_time)}`],
    ['End', `${dateTime(r.end_time)}`],
    ['Duration', dur(t.duration_s)],
    ['Distance', `${n(t.distance_mi, 2)} mi (${n(t.distance_km, 2)} km)`],
    ['Average / max speed', `${n(t.avg_speed_mph)} / ${n(t.max_speed_mph)} mph`],
    ['From', r.start.road || `${n(r.start.lat, 5)}, ${n(r.start.lon, 5)}`],
    ['To', r.end.road || `${n(r.end.lat, 5)}, ${n(r.end.lon, 5)}`],
    ['Odometer', `${n(t.start_odometer_km / 1.609344, 1)} → ${n(t.end_odometer_km / 1.609344, 1)} mi`],
    ['Fuel used', `${n(t.fuel_used_l, 2)} L · ${n(r.final_state.fuel_level_pct, 0)}% left`],
    ['Idle / PTO', `${dur(t.idle_duration_s)} / ${dur(t.pto_duration_s)}`],
    ['Damage at end', `${r.final_state.damage_pct ?? 0}%${r.final_state.airbag_deployed ? ' · airbag deployed' : ''}`],
    ['Ended by', String(r.end_reason || '').replace(/_/g, ' ')],
  ];
}

function countChips(r) {
  const t = r.summary;
  return [
    ['Harsh braking', t.harsh_braking_count], ['Harsh accel', t.harsh_acceleration_count], ['Harsh corner', t.harsh_cornering_count],
    ['Collisions', t.collision_count], ['Speeding', t.speeding_count], ['Red lights', t.red_light_violation_count],
    ['Stop signs', t.stop_sign_violation_count], ['FCW', t.forward_collision_warning_count], ['AEB', t.automatic_emergency_braking_count],
    ['Lane dep.', t.lane_departure_warning_count], ['Blind spot', t.blind_spot_warning_count],
  ].map(([k, v]) => [k, v ?? 0]);
}

// Safety score: 100 minus weighted incidents per mile driven (rough, for a quick read).
function score(r) {
  const t = r.summary;
  const pen = 4 * (t.harsh_braking_count || 0) + 4 * (t.harsh_acceleration_count || 0) + 3 * (t.harsh_cornering_count || 0) +
    25 * (t.collision_count || 0) + 6 * (t.speeding_count || 0) + 15 * (t.red_light_violation_count || 0) +
    10 * (t.stop_sign_violation_count || 0) + 5 * (t.forward_collision_warning_count || 0) + 10 * (t.automatic_emergency_braking_count || 0) +
    3 * (t.lane_departure_warning_count || 0);
  const miles = Math.max(1, t.distance_mi || 0);
  return Math.max(0, Math.round(100 - pen / Math.sqrt(miles)));
}

function timelineHtml(r) {
  return r.events
    .map((ev, i) => {
      const [icon, label, sev] = info(ev.type);
      const where = ev.road ? esc(ev.road) : ev.lat !== null ? `${n(ev.lat, 5)}, ${n(ev.lon, 5)}` : '';
      return `<li class="sev-${sev}" data-i="${i}"><span class="tr-time">${clock(ev.time)}</span><span class="tr-ic">${icon}</span>
        <span class="tr-what"><b>${esc(label)}</b>${ev.detail ? ` <em>${esc(ev.detail)}</em>` : ''}<small>${where}${ev.speed_mph !== null ? ` · ${n(ev.speed_mph, 0)} mph` : ''}</small></span></li>`;
    })
    .join('');
}

const geo = (r) => ({
  path: { type: 'Feature', geometry: { type: 'LineString', coordinates: r.path.map((p) => [p[0], p[1]]) }, properties: {} },
  events: {
    type: 'FeatureCollection',
    features: r.events
      .map((ev, i) => (ev.lat === null ? null : { type: 'Feature', geometry: { type: 'Point', coordinates: [ev.lon, ev.lat] }, properties: { i, colour: SEV_COLOUR[info(ev.type)[2]], label: info(ev.type)[1] } }))
      .filter(Boolean),
  },
});

// Opens the report overlay. Returns { close }.
export function showTripReport(r, { mapStyle, onClose } = {}) {
  document.getElementById('trip-report')?.remove();
  const el = document.createElement('div');
  el.id = 'trip-report';
  const sc = score(r);
  el.innerHTML = `
    <div class="tr-panel" role="dialog" aria-label="Trip report">
      <header>
        <div><div class="tr-kicker">Trip report · ${esc(r.vehicle?.model || '')} · ${esc(r.vehicle_id)}</div>
          <h2>${dateTime(r.start_time)} → ${clock(r.end_time)}</h2>
          <div class="tr-sub">Trip ${esc(r.trip_id.slice(0, 8))} · ${dur(r.summary.duration_s)} · ${n(r.summary.distance_mi, 2)} mi · ${r.events.length} events</div></div>
        <div class="tr-score ${sc >= 85 ? 'good' : sc >= 60 ? 'ok' : 'poor'}"><b>${sc}</b><small>safety score</small></div>
      </header>
      <div class="tr-body">
        <div class="tr-left">
          <div id="tr-map"></div>
          <div class="tr-chips">${countChips(r).map(([k, v]) => `<span class="${v ? 'hit' : ''}"><b>${v}</b>${k}</span>`).join('')}</div>
          <table class="tr-stats">${statsRows(r).map(([k, v]) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`).join('')}</table>
        </div>
        <div class="tr-right"><h3>Timeline</h3><ol class="tr-timeline">${timelineHtml(r)}</ol></div>
      </div>
      <footer>
        <span class="tr-hint">Click an event to find it on the map · Esc closes</span>
        <button type="button" data-act="json">Download JSON</button>
        <button type="button" data-act="html" class="primary">⬇ Download report</button>
        <button type="button" data-act="close">Close</button>
      </footer>
    </div>`;
  document.body.appendChild(el);

  let map = null;
  const g = geo(r);
  try {
    if (r.path.length && window.maplibregl) {
      map = new maplibregl.Map({ container: 'tr-map', style: mapStyle, attributionControl: { compact: true }, preserveDrawingBuffer: true, fadeDuration: 0 });
      const lons = r.path.map((p) => p[0]);
      const lats = r.path.map((p) => p[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 50, maxZoom: 17, duration: 0 });
      map.on('load', () => {
        map.addSource('tr-path', { type: 'geojson', data: g.path });
        map.addLayer({ id: 'tr-path-casing', type: 'line', source: 'tr-path', paint: { 'line-color': '#0b1520', 'line-width': 8, 'line-opacity': 0.6 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
        map.addLayer({ id: 'tr-path', type: 'line', source: 'tr-path', paint: { 'line-color': '#ff7a2f', 'line-width': 4.5 }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
        map.addSource('tr-events', { type: 'geojson', data: g.events });
        map.addLayer({ id: 'tr-events', type: 'circle', source: 'tr-events', paint: { 'circle-radius': 6, 'circle-color': ['get', 'colour'], 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
        map.on('click', 'tr-events', (e) => select(e.features[0].properties.i));
      });
      const first = r.path[0];
      const last = r.path[r.path.length - 1];
      new maplibregl.Marker({ color: '#3ee07a' }).setLngLat([first[0], first[1]]).addTo(map);
      new maplibregl.Marker({ color: '#ff5468' }).setLngLat([last[0], last[1]]).addTo(map);
    } else {
      el.querySelector('#tr-map').innerHTML = svgPath(r, 640, 360);
    }
  } catch (err) {
    console.warn('trip map unavailable', err);
    el.querySelector('#tr-map').innerHTML = svgPath(r, 640, 360);
  }

  const items = [...el.querySelectorAll('.tr-timeline li')];
  function select(i) {
    items.forEach((li) => li.classList.toggle('sel', Number(li.dataset.i) === Number(i)));
    const li = items[i];
    li?.scrollIntoView({ block: 'nearest' });
    const ev = r.events[i];
    if (map && ev?.lat !== null) map.flyTo({ center: [ev.lon, ev.lat], zoom: Math.max(map.getZoom(), 17), duration: 600 });
  }
  items.forEach((li) => li.addEventListener('click', () => select(li.dataset.i)));

  const close = () => {
    map?.remove();
    el.remove();
    removeEventListener('keydown', onKey, true);
    onClose?.();
  };
  const onKey = (e) => {
    e.stopImmediatePropagation(); // the game doesn't drive while the report is open
    if (e.code === 'Escape') close();
  };
  addEventListener('keydown', onKey, true);
  el.addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'close') close();
    if (act === 'json') download(`${fileBase(r)}.json`, JSON.stringify(r, null, 2), 'application/json');
    if (act === 'html') {
      let png = null;
      try {
        if (map?.loaded()) png = map.getCanvas().toDataURL('image/png');
      } catch {
        png = null; // tainted canvas: the file falls back to the SVG route
      }
      download(`${fileBase(r)}.html`, reportHtml(r, png), 'text/html');
    }
    if (e.target === el) close();
  });
  return { close, map };
}

const fileBase = (r) => `trip-${r.start_time.slice(0, 19).replace(/[:T]/g, '-')}-${r.trip_id.slice(0, 8)}`;

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

// Route drawn as SVG (equirectangular, north up) with event dots: used offline and in downloads.
function svgPath(r, W, H) {
  if (!r.path.length) return '<p class="tr-empty">No GPS samples were recorded for this trip.</p>';
  const lons = r.path.map((p) => p[0]);
  const lats = r.path.map((p) => p[1]);
  const k = Math.cos(((Math.min(...lats) + Math.max(...lats)) / 2) * (Math.PI / 180));
  const x0 = Math.min(...lons);
  const y1 = Math.max(...lats);
  const w = Math.max(1e-6, (Math.max(...lons) - x0) * k);
  const h = Math.max(1e-6, y1 - Math.min(...lats));
  const s = Math.min((W - 40) / w, (H - 40) / h);
  const ox = (W - w * s) / 2;
  const oy = (H - h * s) / 2;
  const P = (lon, lat) => [ox + (lon - x0) * k * s, oy + (y1 - lat) * s];
  const d = r.path.map((p, i) => `${i ? 'L' : 'M'}${P(p[0], p[1]).map((v) => v.toFixed(1)).join(' ')}`).join(' ');
  const dots = r.events
    .filter((ev) => ev.lat !== null)
    .map((ev) => {
      const [x, y] = P(ev.lon, ev.lat);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${SEV_COLOUR[info(ev.type)[2]]}" stroke="#fff" stroke-width="1.5"><title>${esc(info(ev.type)[1])} ${clock(ev.time)}</title></circle>`;
    })
    .join('');
  const [sx, sy] = P(r.path[0][0], r.path[0][1]);
  const [ex, ey] = P(r.path[r.path.length - 1][0], r.path[r.path.length - 1][1]);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Trip route"><rect width="${W}" height="${H}" fill="#14202c"/>
    <path d="${d}" fill="none" stroke="#ff7a2f" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>${dots}
    <circle cx="${sx}" cy="${sy}" r="7" fill="#3ee07a" stroke="#fff" stroke-width="2"/><circle cx="${ex}" cy="${ey}" r="7" fill="#ff5468" stroke="#fff" stroke-width="2"/></svg>`;
}

// Self-contained HTML report (works offline; light and dark).
export function reportHtml(r, mapPng) {
  const sc = score(r);
  const rows = r.events
    .map((ev) => {
      const [icon, label, sev] = info(ev.type);
      return `<tr class="sev-${sev}"><td>${clock(ev.time)}</td><td>${icon} ${esc(label)}</td><td>${esc(ev.detail)}</td><td>${esc(ev.road || '')}</td><td>${ev.speed_mph !== null ? n(ev.speed_mph, 0) : ''}</td><td class="mono">${ev.lat !== null ? `${n(ev.lat, 6)}, ${n(ev.lon, 6)}` : ''}</td></tr>`;
    })
    .join('');
  const counts = Object.entries(r.event_counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<li><b>${v}</b> ${esc(info(k)[1])}</li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Trip report ${esc(r.trip_id.slice(0, 8))}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--text:#14181f;--muted:#5b6573;--line:#e3e6ea;--accent:#e0601c;--bad:#c62839;--warn:#a86a00;--info:#1f6fa8}
@media (prefers-color-scheme:dark){:root{--bg:#0d1218;--card:#151c25;--text:#e8eef5;--muted:#8a97a8;--line:#25303d;--accent:#ff7a2f;--bad:#ff6b7d;--warn:#ffb84d;--info:#6fd3ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 48px}h1{font-size:24px;margin:4px 0}h2{font-size:16px;margin:28px 0 10px}
.kicker{color:var(--accent);font-weight:700;font-size:12px;letter-spacing:.08em;text-transform:uppercase}.muted{color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:16px}
.grid .card b{display:block;font-size:22px}.grid .card span{color:var(--muted);font-size:12px}
.map img,.map svg{width:100%;border-radius:10px;display:block}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px}.mono{font-family:ui-monospace,Menlo,monospace;font-size:12px}
.sev-bad td:nth-child(2){color:var(--bad);font-weight:600}.sev-warn td:nth-child(2){color:var(--warn);font-weight:600}
.counts{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:0}.counts li{background:var(--card);border:1px solid var(--line);border-radius:999px;padding:4px 12px}
.overflow{overflow-x:auto}footer{margin-top:28px;color:var(--muted);font-size:12px}
@media print{body{background:#fff}.card{break-inside:avoid}}
</style></head><body><main>
<div class="kicker">Trip report · ${esc(r.vehicle?.model || '')} (${esc(r.vehicle?.class || '')}) · ${esc(r.vehicle_id)}</div>
<h1>${dateTime(r.start_time)} → ${dateTime(r.end_time)}</h1>
<div class="muted">Trip ${esc(r.trip_id)} · ended by ${esc(String(r.end_reason || '').replace(/_/g, ' '))}</div>
<div class="grid">
<div class="card"><b>${sc}</b><span>Safety score (0–100)</span></div>
<div class="card"><b>${dur(r.summary.duration_s)}</b><span>Duration</span></div>
<div class="card"><b>${n(r.summary.distance_mi, 2)} mi</b><span>Distance</span></div>
<div class="card"><b>${n(r.summary.avg_speed_mph)} / ${n(r.summary.max_speed_mph)}</b><span>Avg / max mph</span></div>
<div class="card"><b>${n(r.summary.fuel_used_l, 2)} L</b><span>Fuel used</span></div>
<div class="card"><b>${r.events.length}</b><span>Events</span></div>
</div>
<h2>Route</h2><div class="card map">${mapPng ? `<img src="${mapPng}" alt="Map of the trip route">` : svgPath(r, 900, 480)}
<p class="muted" style="margin:8px 0 0">Green: start (${esc(r.start.road || '')}) · Red: end (${esc(r.end.road || '')}) · ${r.path.length} GPS samples${mapPng ? ' · map © OpenStreetMap contributors, OpenFreeMap' : ''}</p></div>
<h2>Summary</h2><div class="card overflow"><table>${statsRows(r).map(([k, v]) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`).join('')}</table></div>
<h2>Event counts</h2><ul class="counts">${countChips(r).map(([k, v]) => `<li><b>${v}</b> ${k}</li>`).join('')}</ul>
${counts ? `<h2>All event types in this trip</h2><ul class="counts">${counts}</ul>` : ''}
<h2>Timeline</h2><div class="card overflow"><table><thead><tr><th>Time</th><th>Event</th><th>Detail</th><th>Road</th><th>mph</th><th>Position</th></tr></thead><tbody>${rows}</tbody></table></div>
<footer>Generated by Gamified Vehicle Test. The full report (including every GPS sample) is embedded in this file as JSON (#trip-data).</footer>
</main><script type="application/json" id="trip-data">${JSON.stringify(r).replace(/</g, '\\u003c')}</script></body></html>`;
}

