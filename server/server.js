// Telemetry collector: serves the game, ingests events, and fans them out
// to the console, an NDJSON file, SSE subscribers and optional webhooks.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFormatter, makeColors } from './format.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

const MAX_BODY = 5 * 1024 * 1024;
const RECENT_LIMIT = 5000;
const DEDUPE_LIMIT = 20000;
const ONLINE_WINDOW_MS = 45_000; // parked vehicles heartbeat every 30 s

export function createTelemetryServer(opts) {
  const {
    port = 8787,
    host = '127.0.0.1',
    out = null,
    forward = [],
    format = 'pretty',
    color = true,
    locationEvery = 1,
    printTypes = null, // Set of event types to print, or null for all
  } = opts;

  const c = makeColors(color);
  const pretty = makeFormatter({ color });
  const log = (...a) => console.error(...a); // diagnostics → stderr, events → stdout

  const vehicles = new Map();
  const trips = [];
  const recent = [];
  const seen = new Set();
  const seenOrder = [];
  const sseClients = new Set();
  const locationCounters = new Map();
  const forwardErrors = new Map();
  const stats = { received: 0, duplicates: 0, rejected: 0, started: Date.now() };

  const outStream = out ? fs.createWriteStream(out, { flags: 'a' }) : null;

  function remember(id) {
    seen.add(id);
    seenOrder.push(id);
    if (seenOrder.length > DEDUPE_LIMIT) seen.delete(seenOrder.shift());
  }

  function updateVehicle(ev) {
    const id = ev.vehicle_id;
    let v = vehicles.get(id);
    if (!v) {
      v = { vehicle_id: id, first_seen: ev.received_at, events: 0, trips_completed: 0, trip_id: null };
      vehicles.set(id, v);
      log(c.green(`+ new vehicle connected: ${id}`));
    }
    const d = ev.data || {};
    v.last_seen = ev.received_at;
    v.last_event_type = ev.event_type;
    v.last_event_at = ev.timestamp;
    v.events++;
    for (const k of ['location', 'speed', 'odometer', 'gps', 'road', 'gear', 'engine_rpm']) {
      if (d[k] !== undefined) v[k] = d[k];
    }
    if (typeof d.ignition === 'boolean') v.ignition = d.ignition;

    if (ev.event_type === 'trip_start') {
      v.trip_id = ev.trip_id;
      v.trip_started_at = ev.timestamp;
    } else if (ev.event_type === 'trip_end') {
      v.trip_id = null;
      v.trip_started_at = null;
      v.trips_completed++;
      trips.push({ vehicle_id: id, trip_id: ev.trip_id, reason: d.reason, ...(d.trip || {}) });
      if (trips.length > 1000) trips.shift();
    }
  }

  function shouldPrint(ev) {
    if (format === 'quiet') return false;
    if (printTypes && !printTypes.has(ev.event_type)) return false;
    if (ev.event_type === 'location' && locationEvery > 1) {
      const n = (locationCounters.get(ev.vehicle_id) || 0) + 1;
      locationCounters.set(ev.vehicle_id, n);
      return n % locationEvery === 1;
    }
    return true;
  }

  function broadcast(ev) {
    const payload = `id: ${ev.event_id || ''}\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const client of sseClients) {
      if (client.vehicle && client.vehicle !== ev.vehicle_id) continue;
      if (client.types && !client.types.has(ev.event_type)) continue;
      client.res.write(payload);
    }
  }

  function ingest(ev) {
    if (!ev || typeof ev !== 'object' || typeof ev.event_type !== 'string' || typeof ev.vehicle_id !== 'string') {
      stats.rejected++;
      return null;
    }
    if (ev.event_id) {
      if (seen.has(ev.event_id)) {
        stats.duplicates++;
        return null;
      }
      remember(ev.event_id);
    }
    ev.received_at = new Date().toISOString();
    stats.received++;

    updateVehicle(ev);
    recent.push(ev);
    if (recent.length > RECENT_LIMIT) recent.shift();
    if (outStream) outStream.write(JSON.stringify(ev) + '\n');
    broadcast(ev);

    if (shouldPrint(ev)) {
      if (format === 'json') process.stdout.write(JSON.stringify(ev) + '\n');
      else console.log(pretty(ev));
    }
    return ev;
  }

  async function forwardBatch(batch) {
    await Promise.all(
      forward.map(async (url) => {
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(batch),
            signal: AbortSignal.timeout(5000),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch (err) {
          const last = forwardErrors.get(url) || 0;
          if (Date.now() - last > 10_000) {
            forwardErrors.set(url, Date.now());
            log(c.red(`! forward to ${url} failed: ${err.message}`));
          }
        }
      }),
    );
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error('payload too large'), { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function json(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(body, null, 2));
  }

  function vehicleView(v) {
    return { ...v, online: Date.now() - Date.parse(v.last_seen) < ONLINE_WINDOW_MS };
  }

  function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.resolve(PUBLIC_DIR, '.' + rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-cache',
      });
      res.end(data);
    });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS).end();
      return;
    }

    try {
      if (req.method === 'POST' && p === '/ingest') {
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          return json(res, 400, { error: 'invalid JSON' });
        }
        const list = Array.isArray(body) ? body : [body];
        const accepted = list.map(ingest).filter(Boolean);
        if (accepted.length && forward.length) forwardBatch(accepted);
        return json(res, 202, { accepted: accepted.length, received: list.length });
      }

      if (req.method === 'GET' && p === '/api/health') {
        return json(res, 200, {
          ok: true,
          uptime_s: Math.round((Date.now() - stats.started) / 1000),
          ...stats,
          vehicles: vehicles.size,
          subscribers: sseClients.size,
        });
      }

      if (req.method === 'GET' && p === '/api/assets') {
        // Optional drop-in assets the game should use instead of its defaults.
        const car = fs.existsSync(path.join(PUBLIC_DIR, 'models', 'car.glb')) ? 'models/car.glb' : null;
        let people = [];
        try {
          people = fs
            .readdirSync(path.join(PUBLIC_DIR, 'models', 'people'))
            .filter((f) => /\.(glb|gltf|fbx)$/i.test(f))
            .map((f) => `models/people/${encodeURIComponent(f)}`);
        } catch {
          /* folder is optional */
        }
        return json(res, 200, { car_model: car, people });
      }

      if (req.method === 'GET' && p === '/api/vehicles') {
        return json(res, 200, [...vehicles.values()].map(vehicleView));
      }

      if (req.method === 'GET' && p.startsWith('/api/vehicles/')) {
        const v = vehicles.get(decodeURIComponent(p.slice('/api/vehicles/'.length)));
        return v ? json(res, 200, vehicleView(v)) : json(res, 404, { error: 'unknown vehicle' });
      }

      if (req.method === 'GET' && p === '/api/trips') {
        const vehicle = url.searchParams.get('vehicle');
        const active = [...vehicles.values()]
          .filter((v) => v.trip_id && (!vehicle || v.vehicle_id === vehicle))
          .map((v) => ({ vehicle_id: v.vehicle_id, trip_id: v.trip_id, started_at: v.trip_started_at, status: 'active' }));
        const done = trips.filter((t) => !vehicle || t.vehicle_id === vehicle).map((t) => ({ ...t, status: 'completed' }));
        return json(res, 200, { active, completed: done });
      }

      if (req.method === 'GET' && p === '/api/events') {
        const limit = Math.min(Number(url.searchParams.get('limit')) || 100, RECENT_LIMIT);
        const vehicle = url.searchParams.get('vehicle');
        const types = url.searchParams.get('type')?.split(',');
        const list = recent.filter(
          (e) => (!vehicle || e.vehicle_id === vehicle) && (!types || types.includes(e.event_type)),
        );
        return json(res, 200, list.slice(-limit));
      }

      if (req.method === 'GET' && p === '/api/stream') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          ...CORS,
        });
        res.write(': connected to gamified-vehicle-test stream\n\n');
        const types = url.searchParams.get('type');
        const client = {
          res,
          vehicle: url.searchParams.get('vehicle'),
          types: types ? new Set(types.split(',')) : null,
        };
        sseClients.add(client);
        const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
        req.on('close', () => {
          clearInterval(ping);
          sseClients.delete(client);
        });
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && !p.startsWith('/api/')) return serveStatic(req, res, p);

      json(res, 404, { error: 'not found' });
    } catch (err) {
      json(res, err.status || 500, { error: err.message });
    }
  });

  function summary() {
    const secs = Math.round((Date.now() - stats.started) / 1000);
    return [
      '',
      c.bold('Session summary'),
      `  uptime        ${secs}s`,
      `  events        ${stats.received} accepted, ${stats.duplicates} duplicates, ${stats.rejected} rejected`,
      `  vehicles      ${vehicles.size}`,
      `  trips ended   ${trips.length}`,
      out ? `  written to    ${path.resolve(out)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return {
    server,
    summary,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    stop() {
      for (const client of sseClients) client.res.end();
      outStream?.end();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
