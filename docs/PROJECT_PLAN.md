# Gamified Vehicle Test: project plan (draft v0.1)

**Status:** POC complete and judged a success. This draft plans the expansion and is meant to be
edited. Phase estimates are rough and assume one engineer working with Claude Code; they will change
once the open decisions in §6 are settled. [SESSION_CONTEXT.md](SESSION_CONTEXT.md) describes what
exists today.

## 1. Vision

Gamified Vehicle Test becomes a **telemetry generator for testing and demonstrating a connected-vehicle data
platform**. It is a gamified simulator that produces realistic, labelled vehicle data on real road
networks, in two modes:

- **Interactive:** a person drives, for demos, exploratory testing and scripted scenarios.
- **Headless at fleet scale:** hundreds or thousands of simulated vehicles, for load, regression and
  data-quality testing.

## 2. Objectives and success measures

| Objective | Measure |
| --- | --- |
| Platform-ready data | Events validate against a versioned schema and ingest into the target platform with no custom glue |
| Ground truth for analytics | Every injected behavior or fault (harsh event, crash, leak, speeding, idle) has a label, so platform detections can be scored for precision and recall |
| Scale | Headless mode sustains at least 1,000 vehicles at 1 Hz on one machine; the collector or sink handles at least 5k events/s |
| Repeatability | Scenarios are reproducible from a seed and a scenario file; runs can be replayed |
| Realism people notice | Traffic obeys signals and right-of-way; the city has realistic people and vehicles; 60 fps or better on a typical laptop |
| Easy to run | One command (Docker) or a hosted URL; works offline when assets are vendored |

## 3. Phases

### Phase 0: POC ✅ (done)
- Interactive driving on live OpenStreetMap data, with traffic, pedestrians, damage, three cameras
  and free look.
- 22 telemetry event types, signals (TPMS, fuel, battery, coolant, load, PTO), collector CLI with
  NDJSON, SSE, REST and webhooks.

### Phase 1: Hardening and data fidelity (about 2–3 weeks)
Goal: make the existing output trustworthy and easy to integrate.
- [ ] **Versioned telemetry schema** (JSON Schema). Add a `schema_version` field to the envelope, and
      a contract test in CI.
- [ ] **Output adapters:** map the internal events to the target platform's ingest format (see open
      decision D1). Support configurable units (imperial or metric) and timestamp precision.
- [ ] **Label stream:** a separate `ground_truth` channel for injected behaviors and faults, kept
      apart from the "device" telemetry the platform sees.
- [ ] **Data-quality injection, configurable:** GPS dropouts and jumps, duplicates, out-of-order
      delivery, clock skew, late batches, missing fields. These test platform robustness.
- [ ] **Collector persistence:** SQLite to start, Postgres option. Add an API key on `/ingest`,
      retention and replay (`gamified-vehicle-test replay file.ndjson --speed 10x`).
- [ ] **Packaging:** a Dockerfile and `docker compose up`. Vendor the CDN libraries, models and an
      optional tile extract for offline demos.
- [ ] **Tests:** unit tests for signals, event detectors and the trip state machine; a Playwright
      smoke test (load, drive, assert events); gate the debug hooks behind `?debug`.
- [ ] Fix the known gaps:
  - [ ] side-swipe collisions (use full-body collision, not three bumper probes)
  - [ ] one-event-per-1.5 s collision cooldown hiding multiple pedestrian hits
  - [ ] the open tire-tilt report

### Phase 2: Fleet and scenario simulation (about 3–4 weeks)
Goal: generate data at scale without a human driving.
- [ ] **Headless simulator:** run the world, physics and event detectors with no rendering
      (Node or a worker), reusing the traffic AI to drive many player-class vehicles with full
      telemetry.
- [ ] **Fleet config:** vehicle count, vehicle types (car, van, truck with PTO), home bases, duty
      cycles (shifts, depots, overnight parking), and driver profiles (calm, aggressive, distracted).
- [ ] **Scenario files** (YAML) that say:
  - **Where:** routes or areas, depots and geofences.
  - **When:** time-of-day windows and time acceleration.
  - **What happens:**
    - driving behaviors, such as speeding streaks and harsh-event rates
    - faults and DTCs (diagnostic trouble codes)
    - slow tire leaks, low fuel and battery drain
    - crashes, theft or tow, and PTO jobs
- [ ] **Deterministic seeds,** with scenario recording and replay.
- [ ] **New signals and events:**
  - geofence enter and exit
  - DTC codes and the MIL (check-engine) lamp
  - EV state of charge and charging sessions (EV profiles)
  - seatbelt, door and lock states, plus a crash-sensor payload
  - trailer and PTO equipment detail
  - driver ID and login
- [ ] **Fleet dashboard** (artifact or web page): live map of vehicles, event feed and per-vehicle
      drill-down, for demos.

### Phase 3: Platform integration (about 2–3 weeks, can overlap Phase 2)
Goal: get the data into the real platform the way vehicles would send it.
- [ ] **Sinks:**
  - Kafka, MQTT, AWS IoT Core or Kinesis (pick per decision D2)
  - HTTPS batch with retries, backoff, backpressure and dead-letter handling
- [ ] **Device-realistic transport:** buffering while offline, store-and-forward bursts on reconnect,
      and per-device rate limits.
- [ ] **Identity:** VINs that decode realistically (make, model and year), stable device IDs, and
      fleet and account hierarchy.
- [ ] **End-to-end check:** run a scenario, then query the platform and score its detections against
      the label stream (precision, recall, latency).

### Phase 4: Realism and experience (ongoing, in priority order)
- [x] **Traffic rules:** inferred signals, stop and yield signs, all-way stops, right of way, IDM
      car following, turn signals, parked cars, and pedestrians using crosswalks.
      Still open: MOBIL lane changes, and real signal and stop tags (needs a source with OSM
      `highway=traffic_signals` / `stop` nodes; OpenMapTiles drops them).
- [x] **Vehicle selection:** seven player profiles with their own handling, fuel and PTO capability,
      reported in telemetry. Next: licensed glTF bodies per profile.
- [x] **Trip report:** end-of-trip report with route map, event timeline, stats and HTML / JSON
      download. Next: the same report served by the collector (`/api/trips/:id/report`) for any
      vehicle, and fleet roll-ups.
- [x] **Driver assistance (ADAS):** FCW, AEB, ACC (stop and go), lane departure and blind-spot
      monitoring with indicators, HUD and telemetry. Next: lane-keeping assist, traffic-sign
      recognition, driver-monitoring signals, and labelling ADAS events in the scenario ground truth.
- [x] **Density and look:** fewer traffic cars (10), pedestrians (16) and parked cars (about 1 space
      in 5); lofted vehicle bodies; pedestrian pairs, pauses and side-stepping; progressive crash
      dents with delayed smoke.
- [ ] **World:**
  - terrain elevation (DEM), bridges and tunnels
  - time of day and night lighting with streetlights and headlights
  - weather (rain or fog affecting grip and GPS)
  - real speed limits where OpenStreetMap has `maxspeed`
- [ ] **Assets:**
  - Licensed vehicle packs for the player and traffic, which settles the Mustang question with a
    properly licensed model or a lookalike.
  - Realistic people through a Mixamo pipeline: buy or select characters and their animations.
- [ ] **Vehicle physics:** tire slip and drift, weight transfer, ABS and traction control, and
      damage that affects handling.
- [ ] **Input:** gamepad and steering wheel (Gamepad API), mobile touch controls.
- [ ] **Multiplayer:** several people driving in the same world over WebSocket. Useful for group
      demos.
- [ ] **Audio:** engine sound by RPM and load, tire squeal, crash sounds, city ambience.

### Phase 5: Productization (when needed)
- [ ] Hosted multi-user deployment with authentication, per-team collectors and tenancy.
- [ ] Self-hosted tiles (Protomaps or OpenMapTiles extract) to remove the OpenFreeMap dependency,
      and a geocoder that isn't public Nominatim.
- [ ] Observability: collector metrics, event-rate dashboards, alerting.

## 4. Suggested milestones

| Milestone | Contents | Indicative timing |
| --- | --- | --- |
| M1 | Schema v1, adapters, label stream, Docker, tests | End of Phase 1 |
| M2 | Headless 100-vehicle fleet from one scenario file, replayable | Mid Phase 2 |
| M3 | Data flowing into the platform's real ingest, with detection scoring | End of Phase 3 |
| M4 | 1,000-vehicle load test, plus a polished demo build (traffic rules, night, licensed assets) | Phase 2 and 4 complete |

## 5. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Third-party services (OpenFreeMap, CDNs, Nominatim) change or rate-limit | Demo breaks | Vendor assets; self-host tiles in Phase 5 (or sooner for key demos) |
| Asset licensing and trademarks (real car brands, Khronos logos, Mixamo terms) | Legal exposure | Use only licensed or CC assets; keep attribution; budget for asset packs; no OEM trademarks without a license |
| Browser performance at higher realism | Poor demo experience | Keep level of detail and instancing; profile each feature; headless mode for scale needs |
| Simulated data is "too clean" | False confidence in the platform | Data-quality injection and realistic device behavior (Phases 1 and 3) |
| Schema drift between generator and platform | Integration churn | Versioned schema plus contract tests in CI |
| Scope creep toward a full game | Slows delivery of data value | Prioritize Phases 1–3. Treat Phase 4 as a backlog, ordered by demo value |

## 6. Open decisions for the product owner

- **D1:** The target ingest format: the platform's own schema, or an OEM-style payload. Which fields
  are mandatory?
- **D2:** The transport the platform ingests from: Kafka, MQTT, HTTPS, Kinesis or IoT Core.
- **D3:** The scale target: vehicles, Hz and duration, for load testing.
- **D4:** Which events and signals matter most for the analytics roadmap (to order Phase 2's new
  signals).
- **D5:** Hosting: local or Docker only, or a shared hosted environment for the team.
- **D6:** Asset budget for licensed vehicles and characters (and whether a specific make like the
  Mustang is required).
- **D7:** Data handling: whether generated data may leave local machines, and the retention rules.

## 7. Immediate next steps (proposed)

1. Settle D1–D3.
2. Phase 1: write the JSON Schema for the current events. Add `schema_version`. Add Docker.
3. Spike the headless simulator: 50 vehicles driving the traffic AI with full telemetry, to validate
   the approach before Phase 2.
