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

## Phase 3: racing, cities and skies (built, awaiting real-device test)

- [x] Races against up to five computer drivers on the same physics: Rookie, Pro, Legend
- [x] Three-round tournament with points
- [x] Laps, positions, lap times, countdown, wrong-way warning, results
- [x] Turn guidance: left/right sign with distance, boards at corners, road arrows coloured by braking needed, spoken calls
- [x] Lap map with every car and the next corner
- [x] Three cities, seven circuits
- [x] Colliding galaxies, dusk, day, eclipse; clear, rain, snow, with grip to match
- [x] Buildings with traced rooms behind the glass, balconies, cornices, awnings, roof plant
- [x] Original music per city, commentary from the device's voice, rival engines, metallic crashes
- [x] Rooms by code for up to four: lobby, ready, host start, live cars, shared results, rematch, leaver handling
- [x] Vibration on phones that allow it and on controllers that support it
- [x] Easy driving (default): steering and braking help, one-tap nitro burst; Full control switches it off
- [x] Restyled player car with more power, grip and nitro, and underglow
- [ ] Rooms tried between two real devices

## Known gaps

- Tested only in desktop Chromium with software rendering, using emulated touch. Safari and real frame rates are unverified.
- Rooms were tested with two browser pages and a stand-in for the room service, not the real one.
- Rooms have no referee: results are what each device reports. Reloading mid-race drops you from that race.
- In a room, bumping a friend's car feels like hitting something solid, because each device moves only its own car.
- iPad and iPhone browsers offer no vibration, and iPads have no motor for it.
- Sound was checked by signal measurement only; nobody has judged it by ear yet. Commentary depends on the voices installed.
- The ground is flat: no hills, bridges or tunnels. No traffic or police.
- No cockpit camera or visible crash damage yet.
- The JavaScript is about 2 MB compressed, mostly the physics engine.

## Remaining phases

- [ ] 4 Server-checked multiplayer and reconnection to a running race
- [ ] 5 Elevation, highways, tunnels, bridges, traffic, police, drift and time-trial modes
- [ ] 6 Garage: more cars, parts, upgrades, progression
- [ ] 7 Offline install, production deployment
