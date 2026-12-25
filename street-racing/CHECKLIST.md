# Development checklist

## Phase 1: playable foundation (built, awaiting real-device test)

- [x] Main menu, pause, settings, controls page
- [x] Night city: 1.2 km square, 64 blocks, six-lane ring road with sweeping bends, waterfront
- [x] One original sports car with livery and seven paints
- [x] Physics: suspension, weight transfer, tyre grip curve, gearbox, brakes, reverse, handbrake, collisions
- [x] Chase, close and bonnet cameras
- [x] Touch: buttons or wheel, multi-touch pedals, sensitivity
- [x] Keyboard
- [x] Speedometer, rev counter, gear
- [x] Low, Medium and High graphics with automatic choice and adaptive resolution
- [ ] Tested on a physical iPhone, iPad and Mac
- [ ] Tilt steering and game controllers: written, never tried on hardware

## Phase 2: driving experience (built, awaiting real-device test)

- [x] Held drifts: handbrake to start, throttle to hold, steering sets the angle
- [x] Drift score, chain multiplier to x5, lost on a crash
- [x] Nitro: tank, flames, camera and blur; refills by drifting and speed
- [x] Tyre smoke, skid marks, exhaust pops
- [x] Synthesised engine, turbo, gear, tyre, wind, nitro and crash sound
- [x] Stability control in grip driving

## Known gaps

- Tested only in desktop Chromium with software rendering, using emulated touch. Safari and real frame rates are unverified.
- Sound was checked by signal measurement only; nobody has judged it by ear yet.
- The ground is flat: no hills, bridges or tunnels (Phase 4).
- Street lights and shops are scenery; there are no traffic signals or traffic (Phase 4).
- No cockpit camera or visible crash damage yet.
- The JavaScript is about 2 MB compressed, mostly the physics engine.

## Remaining phases

- [ ] 3 Multiplayer: room codes, lobby, live two-player racing, rematch, reconnection
- [ ] 4 City and traffic: elevation, highways, tunnels, bridges, traffic, AI opponents, minimap
- [ ] 5 Modes: circuit, sprint, time trial, drift, police
- [ ] 6 Garage: more cars, parts, upgrades, progression
- [ ] 7 Polish: weather, day and night, offline install, production deployment
