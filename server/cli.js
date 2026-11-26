#!/usr/bin/env node
// gamified-vehicle-test — CLI for the Gamified Vehicle Test telemetry collector.
//
//   gamified-vehicle-test serve     start the collector + serve the game   (default)
//   gamified-vehicle-test tail      stream live telemetry from a running collector
//   gamified-vehicle-test vehicles  show the current state of every vehicle

import { parseArgs } from 'node:util';
import { createTelemetryServer } from './server.js';
import { makeFormatter, makeColors } from './format.js';

const HELP = `
gamified-vehicle-test — connected-vehicle telemetry collector for the Gamified Vehicle Test game

Usage
  node server/cli.js [serve] [options]     Start collector and host the game
  node server/cli.js tail [options]        Pull the live stream from a running collector
  node server/cli.js vehicles [options]    Print current state of all vehicles

serve options
  -p, --port <n>            Port to listen on                       (default 8787)
      --host <addr>         Interface to bind; 0.0.0.0 for LAN      (default 127.0.0.1)
  -o, --out <file>          Append every event to an NDJSON file
  -f, --forward <url>       POST each accepted batch (JSON array) to a URL; repeatable
      --format <mode>       pretty | json | quiet                   (default pretty)
      --location-every <n>  Print only every nth location event per vehicle (default 1)
  -t, --types <list>        Only print these event types (comma separated)
      --no-color            Disable ANSI colours

tail / vehicles options
  -u, --url <url>           Collector base URL                      (default http://127.0.0.1:8787)
  -v, --vehicle <id>        Only this vehicle
  -t, --types <list>        Only these event types (comma separated)
      --json                Print raw JSON lines instead of pretty output
      --no-color            Disable ANSI colours

Event types
  ignition_on, ignition_off, trip_start, trip_end, location, heartbeat,
  harsh_braking, harsh_acceleration, harsh_cornering, collision, speeding_start, speeding_end,
  long_idle_start, long_idle_end, pto_engaged, pto_disengaged, tire_pressure_low, low_fuel,
  engine_overheat, refuel, vehicle_repaired, vehicle_reset
`;

const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith('-') ? argv.shift() : 'serve';

function parse(options) {
  try {
    const v = parseArgs({ args: argv, options: { help: { type: 'boolean', short: 'h' }, ...options } }).values;
    v.color = colorDefault && !v['no-color'];
    return v;
  } catch (err) {
    console.error(err.message + '\n' + HELP);
    process.exit(2);
  }
}

const colorDefault = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

async function serve() {
  const o = parse({
    port: { type: 'string', short: 'p', default: process.env.PORT || '8787' },
    host: { type: 'string', default: '127.0.0.1' },
    out: { type: 'string', short: 'o' },
    forward: { type: 'string', short: 'f', multiple: true, default: [] },
    format: { type: 'string', default: 'pretty' },
    'location-every': { type: 'string', default: '1' },
    types: { type: 'string', short: 't' },
    'no-color': { type: 'boolean', default: false },
  });
  if (o.help) return console.log(HELP);
  if (!['pretty', 'json', 'quiet'].includes(o.format)) {
    console.error(`--format must be pretty, json or quiet`);
    process.exit(2);
  }

  const c = makeColors(o.color);
  const app = createTelemetryServer({
    port: Number(o.port),
    host: o.host,
    out: o.out,
    forward: o.forward,
    format: o.format,
    color: o.color && o.format === 'pretty',
    locationEvery: Math.max(1, Number(o['location-every']) || 1),
    printTypes: o.types ? new Set(o.types.split(',').map((s) => s.trim())) : null,
  });

  try {
    await app.start();
  } catch (err) {
    console.error(err.code === 'EADDRINUSE' ? `Port ${o.port} is already in use. Try --port <n>.` : err.message);
    process.exit(1);
  }

  const base = `http://${o.host === '0.0.0.0' ? 'localhost' : o.host}:${o.port}`;
  console.error(
    [
      '',
      c.bold(c.cyan('  Gamified Vehicle Test telemetry collector')),
      '',
      `  ${c.bold('Game')}         ${base}/            ${c.gray('open this in a browser and press I to start the engine')}`,
      `  ${c.bold('Ingest')}       POST ${base}/ingest`,
      `  ${c.bold('Live stream')}  ${base}/api/stream    ${c.gray('(SSE, ?vehicle=&type=)')}`,
      `  ${c.bold('Vehicles')}     ${base}/api/vehicles`,
      `  ${c.bold('Trips')}        ${base}/api/trips`,
      `  ${c.bold('Recent')}       ${base}/api/events?limit=100`,
      o.out ? `  ${c.bold('NDJSON')}       ${o.out}` : '',
      ...o.forward.map((f) => `  ${c.bold('Forward')}      ${f}`),
      '',
      c.gray('  Waiting for vehicles… (Ctrl+C to stop)'),
      '',
    ]
      .filter((l) => l !== '')
      .join('\n') + '\n',
  );

  let stopping = false;
  const shutdown = async () => {
    if (stopping) process.exit(0);
    stopping = true;
    console.error(app.summary());
    await app.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function tail() {
  const o = parse({
    url: { type: 'string', short: 'u', default: 'http://127.0.0.1:8787' },
    vehicle: { type: 'string', short: 'v' },
    types: { type: 'string', short: 't' },
    json: { type: 'boolean', default: false },
    'no-color': { type: 'boolean', default: false },
  });
  if (o.help) return console.log(HELP);

  const c = makeColors(o.color);
  const pretty = makeFormatter({ color: o.color });
  const url = new URL('/api/stream', o.url);
  if (o.vehicle) url.searchParams.set('vehicle', o.vehicle);
  if (o.types) url.searchParams.set('type', o.types);

  for (;;) {
    try {
      const res = await fetch(url, { headers: { accept: 'text/event-stream' } });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      console.error(c.green(`connected to ${url.href}`));
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const data = block
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          if (o.json) process.stdout.write(data + '\n');
          else {
            try {
              console.log(pretty(JSON.parse(data)));
            } catch {
              /* ignore malformed */
            }
          }
        }
      }
      throw new Error('stream closed');
    } catch (err) {
      console.error(c.yellow(`stream unavailable (${err.cause?.code || err.message}); retrying in 2s…`));
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function vehicles() {
  const o = parse({
    url: { type: 'string', short: 'u', default: 'http://127.0.0.1:8787' },
    vehicle: { type: 'string', short: 'v' },
    json: { type: 'boolean', default: false },
    'no-color': { type: 'boolean', default: false },
  });
  if (o.help) return console.log(HELP);
  const c = makeColors(o.color);
  let list;
  try {
    list = await (await fetch(new URL('/api/vehicles', o.url))).json();
  } catch (err) {
    console.error(`cannot reach collector at ${o.url}: ${err.cause?.code || err.message}`);
    process.exit(1);
  }
  if (o.vehicle) list = list.filter((v) => v.vehicle_id === o.vehicle);
  if (o.json) return console.log(JSON.stringify(list, null, 2));
  if (!list.length) return console.log('no vehicles yet');
  for (const v of list) {
    const status = v.online ? c.green('online') : c.gray('offline');
    const ign = v.ignition ? c.yellow('ignition ON') : c.gray('ignition off');
    console.log(`${c.bold(v.vehicle_id)}  ${status}  ${ign}  gear ${v.gear ?? '-'}`);
    console.log(`  position  ${v.location?.lat?.toFixed(6)}, ${v.location?.lon?.toFixed(6)}  hdg ${Math.round(v.location?.heading_deg ?? 0)}°  ${v.road?.name || ''}`);
    console.log(`  speed     ${v.speed?.mph ?? 0} mph   odometer ${v.odometer?.mi ?? '-'} mi`);
    console.log(`  gps       ${v.gps?.fix} ${v.gps?.satellites} sats hdop ${v.gps?.hdop}`);
    console.log(`  trip      ${v.trip_id || '-'}   trips completed ${v.trips_completed}   events ${v.events}`);
    console.log(`  last seen ${v.last_seen}`);
  }
}

const COMMANDS = { serve, tail, vehicles, help: () => console.log(HELP) };
if (!COMMANDS[command]) {
  console.error(`unknown command "${command}"\n${HELP}`);
  process.exit(2);
}
COMMANDS[command]();
