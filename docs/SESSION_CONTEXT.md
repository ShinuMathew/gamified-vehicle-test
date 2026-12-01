# Gamified Vehicle Test POC: session context

The project was called "CV Drive" during the POC. Internal identifiers keep the old prefix: the
`cv_` browser-storage keys (renaming them would wipe saved vehicles), the `window.cvDrive` debug
handle and the `1CV…` VIN prefix.

This is a handover record of how the proof of concept was built: what exists, why it is the way it
is, what was verified, and what is still open. Read it before extending the project. The
user-facing manual is [README.md](../README.md), and the forward plan is
[PROJECT_PLAN.md](PROJECT_PLAN.md).

## 1. Goal

The goal was a browser game where you drive a car anywhere on a real US map, with no end, and every
drive produces realistic **connected-vehicle (CV) telemetry** for a CV data-intelligence platform.
A **CLI collector** receives that telemetry and serves it. Asked-for signals:

- trip start and end
- ignition on and off
- continuous location with GPS quality
- speed
- odometer

The scope grew in later iterations to cover:

- **Driving events:** harsh braking, acceleration and cornering, speeding against the road's speed
  limit, long idling and power take-off (PTO).
- **Crashes and diagnostics:** crashes with damage, tire pressure (TPMS), fuel, battery, coolant and
  engine load.
- **A living city:** traffic and pedestrians.

**Outcome:** the user judged the POC a success and plans to expand it.

## 2. How the work evolved

| # | Request | What was built |
| --- | --- | --- |
| 1 | Drive on a live US map; CLI to pull telemetry | MapLibre 2.5D map with a three.js car. Node collector with zero npm dependencies: pretty console output, NDJSON file, SSE stream, REST API, webhook forwarding, and `tail` / `vehicles` subcommands |
| 2 | Realistic roads and buildings, real sense of speed, interior view (and "should this be a Mac app?") | Advised **against** a desktop wrapper, since it uses the same WebGL engine. Rebuilt the renderer as a full three.js world streamed from OpenStreetMap vector tiles, with chase, cockpit and hood cameras |
| 3 | A real car | glTF "Car Concept" (Khronos, CC-BY 4.0) with a modelled interior. Branding meshes and textures removed |
| 4 | A Mustang, NPC humans, real trees with collisions | **Declined the Mustang** (Ford trademark, no properly licensed model). Added a drop-in `public/models/car.glb` slot instead. Pedestrians use Mixamo Soldier and Michelle from the three.js examples. Procedural leaf-card trees with level of detail. Tree, pole and pedestrian collisions |
| 5 | Traffic, more NPC profiles, realistic damage, cornering, TPMS, idling, speeding, PTO | Traffic AI on the real road graph. Recolored costume variants plus a Mixamo drop-in folder. Vertex-deformation damage with cracked glass and smoke. `signals.js`. All the new events |
| 6 | Thinner smoke; NPCs dodge instead of getting hit | Removed the dodge reflex. Physical pedestrian throw, tumble and slide with injury tiers. Non-graphic by design: no blood or gore |
| 7 | Restart from scratch | **Reset vehicle** button and `vehicle_reset` event |
| 8 | Control the camera angle | Orbit, zoom and free look: drag, wheel, Q/E, B, V or double-click. The chase camera avoids buildings |
| 9 | Front tires look off or tilted | Two fixes, below. A later report of "still tilted" could not be reproduced (see §8) |
| 10 | GTA-like traffic, roads and pedestrians; proper traffic system; pick a car before the ride | Researched open-source traffic sims (movsim / traffic-simulation.de, SUMO, CARLA papers). Traffic rewritten on the **Intelligent Driver Model** with US right of way: signals, stop and yield signs, all-way stops (FIFO), junction-box reservations, permissive lefts, conflict-point yielding, a deadlock breaker, passing parked obstacles, and turn signals. **Hidden junctions recovered** from tile geometry. Stop and yield signs drawn. Pedestrians wait at kerbs and cross on the walk phase or a gap. Player `stop_sign_violation`. **Vehicle picker** with seven vehicle profiles (handling, tank, fuel burn, PTO, cab position) and a `vehicle` block in telemetry |
| 11 | Fewer people, cars and parked cars; more real pedestrians; slightly delayed damage; better car models; ADAS | Defaults cut to 10 traffic cars and 16 pedestrians, parked cars to about 1 kerb space in 5 (some block faces empty). **Vehicle bodies rebuilt** as lofted cross-sections with wheel arches, glasshouse, pillars, details and alloys, merged per material (20 meshes, about 8k triangles). Pedestrians: Soldier only as a hi-vis worker, varied builds, pairs, pauses, side-stepping, spawn at 35 m or more, outfit textures baked at load. Damage folds in over 0.4 s, glass cracks after, smoke after 2.5 s. **ADAS** (`adas.js`): FCW, AEB, ACC, LDW, BSM, player indicators, HUD and telemetry. Instance uploads limited to the used range (p99 frame 80 → 14 ms) |
| 12 | Trip summary report when a trip stops: start/end time, all events, overall path | `tripreport.js`: a `TripRecorder` listens to the telemetry stream (so the report matches what the platform receives), keeps the trip's GPS path and every event, and on `trip_end` opens a report: MapLibre route with event pins, stats, per-type counts, safety score and a clickable timeline. Downloadable as self-contained HTML (map snapshot + embedded JSON) or JSON; last report reopenable from the panel |

## 3. Architecture

```
Browser (public/)                                    Node collector (server/)
┌───────────────────────────────────────────┐       ┌──────────────────────────────────┐
│ game.js   loop · physics · cameras · HUD  │ POST  │ cli.js     serve | tail | vehicles│
│           events · signals wiring         │──────▶│ server.js  /ingest → state, dedupe│
│ telemetry.js  batched client (1 s flush,  │/ingest│            NDJSON, SSE /api/stream│
│               retry queue, sendBeacon)    │       │            REST /api/* , webhooks │
│ world.js   vector tiles → roads, markings,│       │            static hosting, assets │
│            buildings, parks, props, lanes,│       │ format.js  pretty terminal output │
│            spatial grid queries           │       └──────────────────────────────────┘
│ trees.js   procedural trees + LOD field   │
│ car.js     player car (glTF + fallback)   │   Tiles: tiles.openfreemap.org (OpenMapTiles z14)
│ vehicles.js traffic vehicle bodies        │   Libs:  three@0.160.0, maplibre-gl@4.7.1,
│ traffic.js traffic AI                     │          pbf@4.0.1, @mapbox/vector-tile@2.0.3
│ peds.js    pedestrians, costumes, physics │          (all from CDN via import map)
│ damage.js  deformation, glass, smoke      │   Models: Khronos glTF-Sample-Assets (pinned
│ signals.js TPMS/fuel/battery/coolant/PTO  │           commit), three.js r160 examples
│ textures.js procedural textures           │
└───────────────────────────────────────────┘
```

Key mechanics, so you don't have to rediscover them:

- **Coordinates.**
  - The source of truth is `state.lat` and `state.lon`. Physics integrates in metres using 111,320 m
    per degree.
  - The world uses a local frame (x = east, z = south, y = up) around an origin set on spawn or
    teleport, via `world.toLocal` and `world.toLatLon`.
  - The car's forward direction is -Z, and its heading is a compass angle in degrees.
- **World streaming.**
  - Tiles are OpenMapTiles zoom 14, loaded within 1.2 km and dropped beyond 2.8 km, built one tile at
    a time.
  - Building yields with a `MessageChannel`, not `setTimeout`, to avoid timer clamping and
    background throttling.
  - Lines and polygons are clipped exactly at tile borders. Buildings belong to the tile that holds
    their centroid.
- **Flat ground layers** (ground, grass, water, sidewalk, road, markings) use `depthWrite: false` and
  are drawn in `renderOrder` order. That removes z-fighting with no polygon offsets. Every triangle
  is forced to face up (`Buf.faceUp`).
- **Roads.**
  - Width comes from the road class and oneway flag (`roadHalfWidth`).
  - Intersections are found from the junction graph: a node where three or more road ends meet.
  - Lane markings are cleared from intersections, and crosswalks and stop lines are placed there.
- **Speed limits** come from road class: motorway 65, trunk 55, primary 40, secondary 35, tertiary 30,
  residential 25, service 15, ramps 35. OpenMapTiles has no `maxspeed`, so these are assumed.
- **Spatial grid** (32 m cells, per tile). It holds:
  - road segments
  - road-name segments
  - building footprints
  - trees and poles (as circles)
  - lane endpoints

  Queries: `nearestRoad`, `roadName`, `hitObstacle`, `connections`.
- **Collisions.** Three bumper probes check, in order, buildings, trees and poles, then traffic, then
  pedestrians. `onCollision` applies the damage, any puncture or airbag, and the telemetry.
- **Traffic.**
  - Cars follow `lane + s + dir` along road polylines, in the right-hand lane. On multi-lane one-way
    roads they pick a lane.
  - At the end of a road they route via `world.connections`, preferring straighter continuations and
    never driving the wrong way on a one-way.
  - Gap-keeping covers other cars, the player and pedestrians.
- **Pedestrians.**
  - They walk the sidewalk offset of road polylines.
  - Michelle reuses Soldier's walk and idle through a custom T-pose retargeter
    (`retargetViaTPose`). It conjugates by the facing difference, because the two rigs face opposite
    directions.
  - When hit they follow a ballistic throw with tumble, bounce and a friction slide. Injury tiers:
    under 15, 15–30 and over 30 mph.
- **Damage** works by vertex deformation in the vehicle's local frame: falloff, low-frequency creases
  and sag. Geometry is cloned per vehicle first. Glass "cracks" by tint, roughness and opacity.
  Smoke is a 160-sprite pool.
- **Trees** come in four variants (three broadleaf and a palm), each with a low-detail version. The
  `TreeField` re-instances them every 500 ms: full detail and shadows within 190 m, low detail out to
  650 m. This took a dense neighborhood from 3 fps to 120 fps.

## 4. Telemetry contract (current)

The envelope is `event_id, event_type, vehicle_id, trip_id, seq, timestamp, received_at, data`.
Every event's `data` carries a full snapshot:

- `location`
- `speed`
- `odometer`
- `ignition`
- `gear`
- `engine_rpm`
- `gps`
- `road` (including `speed_limit_mph`)
- `signals`
- `vehicle_health`
- `vehicle` (`type`, `model`, `class`, `fuel_tank_l`, `pto_capable`)
- `adas` (`enabled`, `acc_active`, `acc_set_speed_mph`, `acc_following`, `lead_distance_m`,
  `time_gap_s`, `aeb_active`, `turn_signal`)

Event types:

- `ignition_on`, `ignition_off`
- `trip_start`, `trip_end` (with a summary)
- `location` (1 Hz), `heartbeat` (every 30 s while parked)
- `harsh_braking`, `harsh_acceleration`, `harsh_cornering`
- `collision`
- `speeding_start`, `speeding_end`
- `long_idle_start`, `long_idle_end`
- `pto_engaged`, `pto_disengaged`
- `tire_pressure_low`, `low_fuel`, `engine_overheat`
- `refuel`, `vehicle_repaired`, `vehicle_reset`
- `red_light_violation`, `stop_sign_violation`
- `vehicle_selected`
- `forward_collision_warning`, `automatic_emergency_braking` (`phase` engaged / released),
  `lane_departure_warning`, `blind_spot_warning`, `adaptive_cruise_control`, `adas_settings_changed`

The README has the full field-level tables.

## 5. Decisions and why

- **Browser over a desktop app.** Same rendering engine, zero install, and a URL can be shared with a
  team. A native engine (Unreal or Unity plus Cesium) is the only real step up, and it is a
  different project.
- **Own three.js renderer over MapLibre 3D.** MapLibre cannot put a camera at eye level or render an
  interior.
- **OpenFreeMap vector tiles** need no API key and allow CORS. Google Photorealistic 3D Tiles were
  considered and parked: they need a key and billing, and they look smeared at street level.
- **Procedural traffic bodies, not glTF cars.** The concept car is about 213k triangles, and dozens of
  copies would sink the frame rate.
- **Licensing hygiene:**
  - No Ferrari or Mustang models.
  - Khronos logos are removed: the steering emblem and licence plate are hidden, and the tire
    sidewall texture is replaced with plain rubber.
  - Every model is credited in the README.
  - Drop-in model files are git-ignored.
- **Pedestrian impacts are physical but never graphic.** No blood or wounds.
- **Airbags fire only on solid frontal impacts above 20 mph.** Pedestrians don't count.
- **The collector has zero npm dependencies** (Node 18 or later), so it runs anywhere.

## 6. Bugs found and fixed during the session (worth knowing)

| Symptom | Root cause | Fix |
| --- | --- | --- |
| Junction plates rendered black | Triangles facing down plus `DoubleSide` flipped the normals | `Buf.faceUp()` and `FrontSide` |
| Off-road flag on wide avenues | The 8 px probe at street zoom only reached about 3 m | Distance in metres against each class's half-width |
| `--no-color` ignored | An `undefined` fell through to the formatter's default | `Boolean(isTTY)` |
| Tree LOD needed (3 fps) | 30k trees × 136 triangles, plus shadows | `TreeField` LOD |
| Michelle's arms raised, then contorted | Rest orientations differ, and the rigs face opposite directions | T-pose retargeting with facing conjugation |
| Soldier walked backwards | The model faces -Z | Rotate each model by its measured facing |
| `License Plate` not hidden | GLTFLoader renames it to `License_Plate` | `PropertyBinding.sanitizeNodeName` lookup |
| Player dents in the wrong place | Damage root was the 180°-rotated holder | Damage root is the car group, filtered to model meshes |
| Traffic dents invisible | Too few vertices, and a flat face pushed straight back stays flat | Densified profile, 6 extrusion steps, creases, `strength` 2.2 |
| Traffic headlights hidden | Lights sat inside the bevelled body | Placed from the profile's real ends |
| Front tires splayed while driving | Drawn wheels turned up to 31° while the physics steered about 13° | Wheels driven by the physics `steerAngle` |
| Front tires tilted when straight | **The glTF ships its front wheels turned 30° (showroom pose)** | Straighten each wheel's axle at load |
| Traffic ran stop signs on most residential corners | Tile simplification drops the vertex a straight street shares with its cross streets, so only about 40% of junctions were in the graph | `findHiddenJunctions()` in world.js: segment crossings and T-ends become shared nodes |
| Two cars entered an all-way stop together | A car cleared to go didn't count as occupying the box until it was inside it | `inJ` reservation from clearance until the car leaves |
| Built-in vehicles' cockpit showed the body shell through the dash; box truck eye inside the cargo box | Single-sided shell around a shared interior; cab offsets | Shell hidden in the cockpit, shared hood and mirrors placed and painted per vehicle, cabin floor added |
| Frame hitch every 500 ms (70–140 ms) | Tree and parked-car fields re-uploaded their whole instance buffers (up to 20k trees each) on every refresh | `addUpdateRange` to upload only the instances in use; parked details merged into one vertex-coloured mesh |
| Hitches of up to 230 ms while pedestrians spawned | Each new outfit recoloured a 2k texture atlas on the CPU mid-drive | `Pedestrians.prewarm()` bakes all outfits at load and uploads them with `renderer.initTexture` |
| Chase camera clipped into the car | Building avoidance pulled the camera to 2.5 m and also counted trees | Buildings only, at least 3.8 m, then rise |

## 7. How it was tested

- **Driven end to end in the Browser pane.** Telemetry was checked in the collector's console and
  NDJSON output, with every event type confirmed at least once.
- **Separate test vehicles** (`?vehicle=QA-…`) and background tabs kept tests out of the user's
  session.
- **The Browser pane throttles** `requestAnimationFrame` and timers when the window isn't focused
  (down to about 1–30 fps). Two debug hooks exist for this:
  - `window.cvDrive.step(now)` advances one frame manually. Drive it with a `MessageChannel` loop.
  - `window.cvDrive.cameraHook(camera, carGroup)` frames shots for tests.
- **Frames were captured** by drawing the WebGL canvas into a 2D canvas right after a manual step,
  then posting it to `/ingest` as a `qa_frame` event and decoding it from the NDJSON.
  `--format`/`--types` filtering keeps those events out of a real feed.
- **Performance:** 110–120 fps measured on the user's machine with trees, 40 pedestrians and 16
  traffic vehicles, when the pane had focus.

## 8. Known issues and open items

- **Tire tilt report (open).** After both wheel fixes the user still reported "tilted". Tests from
  top, front, both sides, the rear, driving straight and steering both ways show all four wheels
  vertical, axles at 0°, and centered on their pivots within 1 cm. This needs a screenshot from the
  user to reproduce.
- **Pedestrians.** Effectively one base character (Michelle) in 8 recoloured outfits, plus the odd
  hi-vis worker. No freely licensed realistic rigged humans are on a public CDN (the three.js FBX
  sample is a mannequin). Realistic variety needs Mixamo drop-ins in `public/models/people/`.
- **ADAS.** Sensors are idealised (they read the world directly, no sensor noise or field-of-view
  limits). Lane geometry is estimated from road class, so LDW lines won't match every real street.
  There's no lane-keeping steering assist.
- **Traffic.**
  - No lane changes (MOBIL) on multi-lane roads. Cars keep the lane they spawned in, except to pass
    a parked obstacle.
  - Right of way is inferred from road class, because OpenMapTiles carries no signal or stop-sign
    tags, so it won't match every real corner.
  - Cars meeting a red light right after spawning or turning can brake firmly (up to about 6 m/s²).
  - They despawn beyond 340 m.
  - QA soak test (Park Slope, 30 cars, 114 s): no overlaps, no jumps, no stop longer than a red
    phase.
- **World.** The ground is flat (no elevation). Bridges are at ground level, tunnels are skipped. Lane
  counts are estimated. Speed limits are class defaults.
- **Physics.** Arcade bicycle model with no tire slip or suspension. Collisions use three bumper
  probes only, so side swipes are mostly missed.
- **Pedestrian collision cooldown.** Only one collision event per 1.5 s. A second person hit in that
  window is thrown but not reported.
- **The collector keeps state in memory.** Vehicles, trips and the last 5,000 events are lost on
  restart. The NDJSON file is append-only.
- **Debug hooks** (`step`, `cameraHook`) ship in production code. They're harmless but could be gated
  behind `?debug`.
- **External dependencies at runtime:** the CDNs (jsDelivr, unpkg), OpenFreeMap tiles and Nominatim.
  Offline use needs vendoring.

## 9. Running it

```bash
node server/cli.js                         # collector + game at http://127.0.0.1:8787
node server/cli.js --out telemetry.ndjson  # also write every event to a file
node server/cli.js tail                    # follow the live stream from another terminal
```

URL parameters:

| Parameter | Effect |
| --- | --- |
| `vehicle=ID` | Vehicle identity |
| `lat`, `lon`, `heading` | Start position |
| `peds=N`, `traffic=N` | Number of pedestrians and traffic vehicles |
| `idle=s` | Long-idle threshold in seconds |
| `interval=ms` | Location sample period |
| `server=URL` | Send telemetry to a collector on another host |
| `carYaw`, `carLength` | Adjust a drop-in car model |

Keys:

| Key | Action |
| --- | --- |
| I | Ignition |
| W, A, S, D | Drive |
| Space | Hard brake |
| Shift | Boost |
| C | Camera |
| Drag, Q, E, B, V | Camera control |
| P | PTO |
| R | Repair |
| F | Refuel |
| T | Tire leak |
| M | Engine sound |
