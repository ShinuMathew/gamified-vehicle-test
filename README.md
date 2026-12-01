# Gamified Vehicle Test: connected-vehicle telemetry simulator

A 3D browser driving game on a live US map that streams realistic connected-vehicle telemetry
(trips, ignition, GPS, speed, odometer, driving events) to a CLI collector. Use it to seed and
test a vehicle-data platform with data you generate by actually driving.

- **World:** built live from OpenStreetMap vector tiles (OpenMapTiles schema, served by OpenFreeMap).
  Each tile is turned into a Three.js city with real road widths per road class, lane lines, double
  yellow centre lines, crosswalks and stop lines at intersections, sidewalks, buildings at their
  mapped heights with textured facades (glass towers, offices, brick, stucco), parks, water and
  street lights. Trees are procedurally generated with bark trunks, branches and leaf-cluster crowns,
  and cities in the south (LA, Miami, Phoenix and others) also get palms. Trees have level of detail:
  full detail with shadows within about 200 m, and lighter versions out to the haze. It also has sun shadows, sky reflections and distance haze. Tiles stream in
  around the car as you drive, so the map never ends.
  - Raised curbs line the sidewalks. Residential streets are a realistic width (about 10 m), with
    parked cars along both curbs. The parked cars are solid; only those within about 250 m are
    drawn.
  - Traffic lights stand at junctions where two or more tertiary-or-larger roads meet. Each has a
    two-phase cycle with amber and all-red, and the heads stand on the far side, US style.
  - Every other junction gets US right-of-way signs from the road hierarchy. Where a bigger
    through road meets smaller ones, the side roads get stop signs (yield signs for larger side
    roads). Where no road dominates, such as two residential streets, it's an all-way stop.
  - Vector tiles drop the vertices that streets share at many crossings, so junctions are recovered
    geometrically: where two at-grade roads cross, or one ends on another. This roughly doubles the
    junctions found in grid cities.
- **Driving feel:**
  - Grip-limited, progressive steering.
  - Engine braking when you lift off.
  - The body rolls in turns, dives under braking and squats under acceleration.
  - Skid marks and tire squeal on hard cornering, extreme braking or a boosted launch.
  - A steady camera, without per-frame shake.
- **Vehicle selection:** a showroom picker opens before every ride (and from **🚘 Change vehicle**
  while the engine is off). Choose from the Concept GT, a sedan, SUV, taxi, pickup, cargo van or 26 ft
  box truck, and pick a paint color. Each has its own acceleration, top speed, braking, grip,
  wheelbase, fuel tank and fuel burn. The pickup, van and box truck can run PTO. The cockpit sits
  where that vehicle's cab is. Telemetry reports the vehicle in `data.vehicle`, and a change of
  vehicle sends `vehicle_selected`. `?car=boxtruck` (etc.) preselects one.
- **Car:** the detailed [Car Concept](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept)
  glTF model. It has a modelled interior, so the cockpit camera sits in a real seat behind a steering
  wheel that turns with your input. The wheels spin and steer, and the brake lights work. The model
  (about 12 MB) streams from jsDelivr. A simple placeholder car is shown until the model loads, and
  stays if loading fails. There are three cameras: chase, cockpit and hood. Physics run in real units
  (m/s), and the cameras add a speed-based field of view and road vibration. The car stops at
  building walls and slows down off-road.
- **Traffic:** 10 NPC vehicles by default (`?traffic=N`): sedans, SUVs, pickups, vans, box trucks,
  buses and taxis in real-world paint colors. They drive the actual road network in the right-hand
  lane at the road's speed limit. The design follows open-source traffic simulators: the
  [movsim / traffic-simulation.de](https://github.com/movsim/traffic-simulation-de) models, and SUMO's
  right-of-way rules.
  - **Car following:** the Intelligent Driver Model (IDM). Each driver has its own acceleration,
    comfortable braking, time headway and standstill gap, and trucks and buses are slower and leave
    more room. Cars ahead, your car, pedestrians and stop lines are all leaders, so cars queue,
    close up and pull away naturally.
  - **Signals:** cars stop for red, and for amber when they can stop comfortably. A driver who can't
    stop in time carries on through. Left turns on green wait for a gap in oncoming traffic.
  - **Stop and yield signs:** cars come to a full stop, then pull out when nothing on the main road
    would reach the junction within about 4.5 s.
  - **All-way stops:** cars stop, then go in arrival order.
  - **Junction box:** no one enters while a crossing vehicle is still in it, and a car that has been
    given the junction reserves it until it has left.
  - **Crossing paths** are resolved by who reaches the conflict point first.
  - **Blocked lanes:** a car stuck behind your parked car or a wreck pulls around it once the other
    side of the road is clear.
  - **Turn signals:** cars blink ahead of planned turns, and show hazard lights after a crash.
  - **Turns:** smooth curves through junctions, with the next road chosen early and corner speed
    set by the turn radius.
- **Vehicle models:** traffic, parked cars and the player's built-in vehicles share procedural bodies
  lofted through cross-sections: rounded corners, wheel arches cut into the sills, a narrower
  glasshouse with A/B/C pillars, windscreen and rear window, clear-coat paint, mirrors, grille,
  wrap-round lamps, door shut lines and handles, plates, rocker cladding and five-spoke alloys. Each
  is about 8k triangles in 20 meshes. Parked cars are instanced, four meshes per body type.
- **Parked cars:** about 1 kerb space in 5 is taken. Some block faces have no parking at all.
- **Pedestrians:** animated people walk the sidewalks near you (16 by default, `?peds=N` to
  change). Michelle wears 8 recoloured outfits; the armoured Soldier rig only appears as the odd
  hi-vis road worker, with the visor hidden. Builds and heights vary. You can add your own Mixamo
  characters in `public/models/people/`; this is the way to get truly realistic people, since no
  freely licensed realistic rigged humans are on a public CDN.
  - About 30% walk in pairs, side by side at the same pace.
  - People occasionally stop on the pavement for a few seconds (phone, shop window).
  - Walking pace varies, and people step aside for someone coming the other way.
  - They appear at least 35 m away, so nobody pops into view next to you.
  - They turn around at the end of a block.
  - At junctions they wait at the kerb. At signals they cross on the walk phase (parallel traffic
    green). Elsewhere they cross when no vehicle (traffic or yours) is about to arrive.
  - About a third of them cross the main road on the crosswalk.
  - Traffic stops for people in the road, including when turning. They don't dodge your car.
- **Collisions and damage:** buildings, tree trunks, light poles, traffic vehicles and pedestrians
  are all solid.
  - Crashes dent the bodywork where you hit. The metal folds in over about 0.4 s, and the glass
    cracks as it finishes. The damage percentage counts at once.
  - Engine smoke starts about 2.5 s after damage passes 35%, then thickens over 3 s.
  - Hard side impacts can puncture a tire. A flat makes the car pull to that side and limits its
    speed.
  - Damage above 60% puts the car into limp mode.
  - Traffic vehicles you hit stop with their hazard lights on. If badly damaged they stay disabled
    and smoking.
  - Hitting a pedestrian is physical. They're thrown up and forward, tumble over the hood, bounce,
    and slide to a stop. At 40 mph that's about 20–24 m, in line with crash studies.
  - Pedestrian injury depends on impact speed:
    - **Under 15 mph (minor):** they get up after about 3 s and limp on.
    - **15–30 mph (moderate):** they get up after about 10 s, limping badly.
    - **Over 30 mph (severe):** they stay down.

    The collision event reports `injury_severity`. Nothing graphic is shown (no blood or wounds).
  - Your car is damaged too: a bumper dent, a hood dent above 18 mph, and a cracked windshield above
    25 mph. A person barely slows the car down. Traffic stops for anyone lying in the road.
- **Driver assistance (ADAS):** simulated sensors read the game world.
  - **Forward collision warning (FCW):** a flashing BRAKE! banner and chime when something in your
    predicted path is closing too fast. Triggers when time-to-collision is under 2.4 s and stopping
    would need more than 3 m/s². Covers traffic, pedestrians, parked cars, trees, poles and walls.
  - **Automatic emergency braking (AEB):** brakes at full force when time-to-collision drops under
    1.15 s and you haven't braked enough, then holds the car for a moment after stopping.
  - **Adaptive cruise control (ACC):** `K` sets cruise at your speed (at least 15 mph), and `+` / `−`
    change it by 5 mph. It follows the vehicle ahead with a 1.6 s time gap, stops behind it and
    pulls away with it. Pressing `W` overrides it; braking, AEB or ignition off cancel it.
  - **Lane departure warning (LDW):** above 20 mph, crossing a centre line, lane line or road edge
    without the indicator on flashes that side of the screen and chimes. It stays quiet near
    junctions and while you're steering.
  - **Blind-spot monitoring (BSM):** shows amber for a vehicle alongside or just behind in the next
    lane, and turns red with a chime if you indicate towards it.
  - **Indicators:** `Z` / `X` for left / right and `H` for hazards. They blink on the car and in the
    HUD, and cancel themselves after the turn.
  - **🛡 Driver assist** turns FCW, AEB, LDW and BSM on or off (remembered per browser; `?adas=0`
    starts with it off). ACC works either way.
- **Trip report:** switching the ignition off (or jumping to another place) opens a report of the
  trip just finished:
  - start and end time, duration, distance, average and max speed, start and end road, odometer,
    fuel used, idle and PTO time, damage at the end, and a simple safety score;
  - the route drawn on the map from the trip's GPS samples, with start and end markers and every
    event pinned where it happened;
  - per-type counts, and a timeline of every event in the trip with time, detail, road and speed
    (click one to fly the map to it).

  **⬇ Download report** saves a self-contained HTML file: a map snapshot, the tables, and the full
  report JSON embedded as `#trip-data`. **Download JSON** saves just the data. **📄 Last trip
  report** reopens the most recent one (kept per vehicle in `localStorage`). The report is built
  from the same events the collector receives.
- **Your own car model:** save a `.glb` as `public/models/car.glb` and reload. The game scales it to
  4.8 m, puts it on the ground and finds its wheels and steering wheel by name. See
  `public/models/README.md`.
- **Minimap:** a live MapLibre map that rotates with your heading.
- **Collector:** a Node.js CLI with no npm dependencies. It hosts the game, takes in the events and
  prints them. It can also write NDJSON, forward to webhooks, and serve REST and SSE APIs.

Project docs: [docs/SESSION_CONTEXT.md](docs/SESSION_CONTEXT.md) covers how the POC was built,
the decisions behind it and known issues. [docs/PROJECT_PLAN.md](docs/PROJECT_PLAN.md) is the
expansion plan (draft).

## Quick start

```bash
node server/cli.js            # or: npm start
```

Open **http://127.0.0.1:8787/**, press **I** to start the engine and drive. Events appear in the
terminal as they happen.

| Key | Action |
| --- | --- |
| `I` | Ignition on / off. Ignition on starts a trip, ignition off ends it. |
| `W` / `↑` | Accelerate (stays under the harsh threshold) |
| `Shift` + `W` | Boost (causes `harsh_acceleration`) |
| `S` / `↓` | Brake, or reverse when stopped |
| `A` `D` / `←` `→` | Steer |
| `Space` | Hard brake (causes `harsh_braking`) |
| `C` | Cycle camera: chase → cockpit (interior) → hood |
| Mouse drag / touch drag | Chase view: orbit around the car (up and down too). Cockpit and hood views: look around |
| Scroll wheel | Chase view: zoom out and in. Cockpit and hood views: zoom the field of view |
| `Q` / `E` | Orbit left / right (in the cockpit, turn your head) |
| `B` (hold) | Look back |
| `V` or double-click | Reset the view |
| `P` | Power take-off on / off (engine running and stopped only; pickup, van and box truck) |
| `R` | Repair the vehicle and reinflate the tires (when stopped) |
| `F` | Refuel to full (when stopped) |
| `T` | Simulate a slow leak in a random tire |
| `M` | Engine sound on / off |
| `Z` / `X` | Left / right indicator (self-cancels after the turn) |
| `H` | Hazard lights |
| `K` | Adaptive cruise control on / off |
| `+` / `−` | Cruise set speed ±5 mph |

**Camera angle:** the angle you set is relative to the car, so it holds while you drive and turn.
The chase camera won't go inside buildings. It pulls in, and if it's still blocked it rises above
the car. Switching camera with `C` re-centres the cockpit and hood views.

**Start over:** the **↺ Reset vehicle** button in the top-right panel ends the current trip
cleanly and sends a `vehicle_reset` event. It then forgets this vehicle's saved odometer, position,
fuel and tires, and reloads at the default start. You get a new vehicle ID unless the URL names one
with `?vehicle=`. Other vehicles saved in the same browser are left alone.

Use the top-right panel to jump to a preset city or search any US address, city or ZIP. The car snaps
into the right-hand lane of the nearest real street. On a one-way street it faces the legal
direction of travel.

A desktop browser with WebGL2 is all you need. The first city takes a few seconds to build. After
that, new tiles load in the background as you drive.

## Collector CLI

```bash
node server/cli.js serve [options]      # start collector + host the game (default command)
node server/cli.js tail [options]       # pull the live stream from a running collector
node server/cli.js vehicles [options]   # print the current state of every vehicle
```

Common recipes:

```bash
# Save everything to a file and print only the discrete events
node server/cli.js --out telemetry.ndjson --types ignition_on,ignition_off,trip_start,trip_end

# Pipe raw JSON (one event per line) into another tool
node server/cli.js --format json | jq .

# Forward every batch to your platform's ingest endpoint (repeatable)
node server/cli.js --forward https://your-platform.example.com/ingest

# Allow phones or other machines on your LAN to drive
node server/cli.js --host 0.0.0.0

# From a second terminal: follow one vehicle's live stream
node server/cli.js tail --vehicle 1CVXXXXXXXXXXXXXX
```

| Option | Default | Meaning |
| --- | --- | --- |
| `-p, --port` | `8787` | Listen port |
| `--host` | `127.0.0.1` | Bind address (`0.0.0.0` for LAN) |
| `-o, --out` | – | Append every event to an NDJSON file |
| `-f, --forward` | – | POST each accepted batch (JSON array) to a URL. Repeatable. |
| `--format` | `pretty` | `pretty`, `json` (stdout NDJSON) or `quiet` |
| `--location-every` | `1` | Print only every nth `location` event (all events are still stored and forwarded) |
| `-t, --types` | all | Comma-separated event types to print |
| `--no-color` | – | Plain output |

Event output goes to stdout. Banners and diagnostics go to stderr, so `--format json` is safe to pipe.

### HTTP API

| Endpoint | Description |
| --- | --- |
| `POST /ingest` | Ingest one event or an array of events. Duplicates (by `event_id`) are dropped. |
| `GET /api/stream?vehicle=&type=` | Live Server-Sent Events stream, one JSON event per message |
| `GET /api/vehicles` / `/api/vehicles/:id` | Latest state per vehicle, including `online` |
| `GET /api/trips?vehicle=` | Active and completed trips with summaries |
| `GET /api/events?limit=&vehicle=&type=` | Most recent events (up to 5,000 kept in memory) |
| `GET /api/health` | Counters |
| `GET /api/assets` | Lists the optional drop-in assets the game should load |

CORS is open, so a browser dashboard can read these endpoints directly.

## Telemetry schema

Every event uses the same envelope, and every event's `data` includes a full vehicle snapshot:

```json
{
  "event_id": "d6a03e5c-…",
  "event_type": "location",
  "vehicle_id": "1CVBZPPDKK6P1BY38",
  "trip_id": "80fa7e2d-…",
  "seq": 27,
  "timestamp": "2026-11-26T13:04:46.059Z",
  "received_at": "2026-11-26T13:04:46.684Z",
  "data": {
    "location": { "lat": 37.7899977, "lon": -122.4002252, "heading_deg": 99, "accuracy_m": 3.2 },
    "speed":    { "mps": 13.4, "kph": 48.2, "mph": 30.0 },
    "odometer": { "km": 37708.49, "mi": 23430.97 },
    "ignition": true,
    "gear": "D",
    "engine_rpm": 2450,
    "gps":  { "fix": "3D", "satellites": 10, "hdop": 1.32, "accuracy_m": 3.2, "signal_dbhz": 43 },
    "road": { "on_road": true, "name": "Market Street", "class": "primary", "speed_limit_mph": 40 },
    "signals": {
      "tire_pressure_psi": { "fl": 35.6, "fr": 35.4, "rl": 35.9, "rr": 35.1 },
      "tire_temp_c": { "fl": 27, "fr": 27, "rl": 26, "rr": 27 },
      "fuel_level_pct": 47.6, "fuel_level_l": 28.6,
      "battery_voltage": 14.05, "coolant_temp_c": 88, "engine_load_pct": 31,
      "pto_active": false
    },
    "vehicle_health": { "damage_pct": 0, "airbag_deployed": false },
    "vehicle": { "type": "boxtruck", "model": "Box truck", "class": "medium_duty_truck", "fuel_tank_l": 190, "pto_capable": true },
    "adas": {
      "enabled": true, "acc_active": true, "acc_set_speed_mph": 30, "acc_following": true,
      "lead_distance_m": 21.4, "time_gap_s": 2.6, "aeb_active": false, "turn_signal": null
    }
  }
}
```

**Signal simulation:**
- **Tires:** pressure follows tire temperature (the ideal gas law), which rises with speed and
  cornering. Leaks and punctures bleed pressure off.
- **Fuel:** burn rate depends on idle, load, speed, PTO use and the vehicle type (a box truck burns
  about 2.6× a sedan), from that vehicle's tank (55–190 L). The level is saved per vehicle.
- **Battery:** about 14 V with the alternator charging, about 12.6 V at rest.
- **Coolant:** warms to about 90 °C, and runs hot when the front of the car is badly damaged.
- **Speed limits:** OpenStreetMap vector tiles don't include posted limits, so the default US limit
  for the road class is used: motorway 65, trunk 55, primary 40, secondary 35, tertiary 30,
  residential 25, service 15, ramps 35.

| `event_type` | When | Extra fields in `data` |
| --- | --- | --- |
| `ignition_on` | `I` pressed while off | – |
| `trip_start` | Right after `ignition_on` | `trip.start_time`, `trip.start_location` |
| `location` | Every 1 s while ignition is on (`?interval=ms` changes this) | – |
| `harsh_braking` / `harsh_acceleration` | Longitudinal accel ≥ 0.4 g (4 s cooldown) | `accel_mps2`, `g_force` |
| `harsh_cornering` | Lateral accel ≥ 0.4 g above 11 mph (4 s cooldown) | `direction` (left / right), `lateral_accel_mps2`, `g_force` |
| `collision` | Car hits something at > 2 m/s | `object` (building / tree / pole / vehicle / pedestrian), `impact_speed_mph`, `severity`, `damage_location` (e.g. `front-left`), `airbag_deployed`, `other_vehicle` {id, type, damage_pct} or `pedestrian` {profile, knocked_down, injury_severity} |
| `speeding_start` | More than 5 mph over the posted limit for 5 s | `speed_limit_mph`, `over_limit_mph` |
| `speeding_end` | Back within 2 mph of the limit for 3 s | `speed_limit_mph`, `max_speed_mph`, `max_over_limit_mph`, `duration_s` |
| `long_idle_start` | Engine on, stationary, no PTO for 120 s (`?idle=sec` changes this) | `idle_threshold_s`, `idle_duration_s` |
| `long_idle_end` | Vehicle moves, PTO engages or ignition goes off | `idle_duration_s`, `fuel_used_l` |
| `pto_engaged` / `pto_disengaged` | `P` key. The PTO also disengages automatically if the vehicle moves or the ignition goes off | `reason`, `duration_s` (on disengage) |
| `tire_pressure_low` | A tire drops below 28 psi | `wheel` (fl / fr / rl / rr), `pressure_psi`, `threshold_psi` |
| `low_fuel` | Fuel below 15% | `fuel_level_pct` |
| `engine_overheat` | Coolant above 110 °C | `coolant_temp_c` |
| `red_light_violation` | Entering a signalized junction while your direction is red (above about 4.5 mph) | `signal_state` |
| `stop_sign_violation` | Entering a junction from a stop-sign approach without slowing below 5 mph in the last ~15 m | `min_speed_mph`, `junction_type` (`priority` / `allway`) |
| `forward_collision_warning` | FCW alert (3 s cooldown) | `ttc_s`, `distance_m`, `relative_speed_mph`, `target` (vehicle type, `pedestrian`, `parked_vehicle`, `tree`, `pole`, `building`) |
| `automatic_emergency_braking` | AEB engages, then again when it releases | `phase` (`engaged` / `released`); engaged: `ttc_s`, `distance_m`, `speed_mph`, `target`; released: `initial_speed_mph`, `final_speed_mph`, `duration_s` |
| `lane_departure_warning` | Crossing a line above 20 mph without the indicator (5 s cooldown per side) | `side`, `line` (`centre_line` / `lane_line` / `road_edge`), `lateral_speed_mps`, `road_class` |
| `blind_spot_warning` | Indicating towards a vehicle in the blind spot (4 s cooldown) | `side`, `vehicle`, `other_vehicle_id`, `turn_signal_on` |
| `adaptive_cruise_control` | ACC engaged, set speed changed or disengaged | `state`, `set_speed_mph`, `reason` (`driver`, `driver_brake`, `aeb`, `ignition_off`) |
| `adas_settings_changed` | **🛡 Driver assist** toggled | `enabled` |
| `vehicle_selected` | Starting a ride in a different vehicle than last time | – (see `vehicle`) |
| `refuel` / `vehicle_repaired` | `F` / `R` keys | `fuel_added_l`, `fuel_before_pct` / `damage_repaired_pct` |
| `vehicle_reset` | **Reset vehicle** button, after the `trip_end` (`reason: vehicle_reset`) and `ignition_off` | – |
| `trip_end` | Ignition off, teleport (`relocated`) or tab closed (`app_closed`) | `reason`, `trip` summary (below) |
| `ignition_off` | Right after `trip_end` | – |
| `heartbeat` | Every 30 s while parked | – |

`trip_end.data.trip` contains `start_time`, `end_time`, `start_location`, `end_location`,
`duration_s`, `distance_km`, `distance_mi`, `start_odometer_km`, `end_odometer_km`,
`avg_speed_mph`, `max_speed_mph`, `harsh_braking_count`, `harsh_acceleration_count`,
`harsh_cornering_count`, `collision_count`, `red_light_violation_count`, `stop_sign_violation_count`,
`forward_collision_warning_count`, `automatic_emergency_braking_count`, `lane_departure_warning_count`,
`blind_spot_warning_count`, `speeding_count`, `speeding_duration_s`, `idle_duration_s`,
`pto_duration_s` and `fuel_used_l`.

**GPS realism:** reported positions carry a correlated error that scales with HDOP. Satellite count
drifts between 9 and 14. About once every 3 minutes the signal degrades for 4 to 12 s (3 to 5
satellites, `2D` fix, HDOP above 4), similar to an urban canyon. The HUD and the telemetry both show
the GPS-reported position.

## Vehicles and fleets

- Each browser profile gets a persistent VIN-style `vehicle_id`. The odometer and last position are
  kept in `localStorage`, so you can keep driving the same car between sessions.
- To run several cars at once, open extra tabs with `?vehicle=<ID>`, for example
  `http://127.0.0.1:8787/?vehicle=FLEET-002`.
- Other URL parameters: `?car=sedan|suv|taxi|pickup|van|boxtruck|concept` preselects a vehicle.
  `?lat=..&lon=..&heading=..` sets the start position. `?adas=0` starts with driver assist off. `?peds=N` and
  `?traffic=N` set the number of pedestrians and traffic vehicles (0 turns them off). `?idle=60` sets
  the long-idle threshold in seconds. `?carYaw=180` and `?carLength=4.6` adjust a drop-in car model. `?interval=500` sets
  the location sample rate in ms. `?server=http://host:port` sends telemetry to a collector on a
  different host.

## Layout

```
server/cli.js        CLI entry point (serve, tail, vehicles)
server/server.js     HTTP collector: ingest, state, NDJSON, SSE, webhooks, static hosting
server/format.js     Pretty terminal formatting
public/index.html    Game shell and HUD
public/game.js       Renderer, cameras, physics, trip and ignition logic, GPS model, telemetry wiring
public/world.js      Vector-tile streaming → roads, markings, buildings, parks, props; spatial queries
public/textures.js   Procedural asphalt, concrete, grass and facade textures
public/car.js        Car: bundled glTF model, drop-in model auto-fit, fallback car and cockpit
public/trees.js      Procedural trees (broadleaf and palm) with level-of-detail rendering
public/peds.js       Pedestrians: costumes, drop-in characters, sidewalks, crosswalks, knockdowns, retargeting
public/traffic.js    Traffic AI: IDM car following, right of way (signals, stop/yield, all-way), turn signals
public/vehicles.js   Lofted vehicle bodies (sedan, SUV, pickup, van, box truck, bus, taxi) for traffic, parked cars and the player
public/tripreport.js Trip recorder and end-of-trip report (map, timeline, HTML / JSON download)
public/adas.js       Driver assistance: FCW, AEB, ACC, lane departure and blind-spot monitoring
public/damage.js     Crash deformation, cracked glass, engine smoke
public/skids.js      Tyre skid marks
public/signals.js    TPMS, fuel, battery, coolant, engine load and PTO simulation
public/models/people/  Optional drop-in Mixamo characters
public/models/       Optional drop-in car model (car.glb)
public/telemetry.js  Batched telemetry client (1 s flush, retry queue, sendBeacon on close)
```

Map data © OpenStreetMap contributors. Vector tiles by OpenFreeMap (OpenMapTiles schema).

Car model: "Car Concept" from the Khronos glTF Sample Assets, licensed
[CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/). It is based on a public-domain model by
Unity Fan. Khronos logos and trademarks are not covered by that license, so the game hides the
steering-wheel emblem and the licence plate, and replaces the tyre sidewall texture at load time.
The game also swaps the glass material for plain transparency and re-pivots the wheels.

Pedestrian models: "Michelle" and "Soldier" (hi-vis workers only) from the [three.js examples](https://github.com/mrdoob/three.js/tree/r160/examples/models/gltf).
Both are originally from Adobe Mixamo, whose characters and animations are free to use in personal
and commercial projects. Michelle uses Soldier's walk and idle animations, retargeted at load time. The costume variants are
made in the browser by recoloring their textures. Address search uses the public
Nominatim API, so it only runs when you search, and you should keep it to light use.
