# Apex Nocturne

A browser street-racing game for iPhone, iPad and Mac from one codebase: races against computer drivers, a three-city
tournament, rooms for friends, and free drive, under colliding galaxies, dusk, daylight or an eclipse, in clear, rain or snow.
Progress, known gaps and next steps are in [CHECKLIST.md](CHECKLIST.md).

## Run it

Needs Node 20.19 or later.

```bash
cd client && npm install
```

```bash
npm run dev
```

Vite prints a local address and a network address. Open the network one on an iPad or iPhone on the same Wi-Fi.

| Command | Does |
| --- | --- |
| `npm test` | Drives the real physics headlessly: handling, every circuit with computer drivers, lap counting, difficulty, grip and easy driving |
| `npm run build` | Type-checks and builds `client/dist` |
| `npm run build:single` | Also folds the build into one HTML file, `client/dist-single/index.html` |

Adding `?debug` to a production URL exposes `sim`, `store` and `current` on `window`.

## Layout

| Path | Contents |
| --- | --- |
| `client/src/sim` | Cities, circuits, vehicle physics, computer drivers and race rules. No rendering or DOM code, so a server could run it unchanged |
| `client/src/render` | Three.js visuals: city, car, sky, camera, quality levels |
| `client/src/audio` | Synthesised engine and effects, original music rendered on the device, spoken commentary |
| `client/src/net` | Rooms by code |
| `client/src/game` | Starting races, tournament rounds and results |
| `client/src/input` | Keyboard, touch, tilt and gamepad merged into one `DriveInput` |
| `client/src/ui` | React menus, HUD and touch controls |

Physics runs at a fixed 120 Hz with interpolation, so handling does not depend on frame rate. The city comes from a fixed
seed, so every device builds the same one.

## Racing friends

Rooms use the live channel of the Claude artifact the game is published as, so there is no server to rent. Both players
must be signed in to Claude and able to open the page. On any other host the game says rooms are unavailable; everything
else works.

Each device drives its own car and reports its position and finish time, and the first to join hosts. Reports are checked
for shape and range, but nothing verifies them, so a determined player could cheat. For checked results, put a server
(Colyseus was the original plan) behind the `Link` interface in `client/src/net/online.ts` and run `client/src/sim` there.

## Hosting elsewhere

Vercel, root directory `street-racing/client`, framework preset Vite. No environment variables. Not deployed yet.

## Licences

All models, textures, brands, music and graphics are original and generated in code. Dependencies: React, Three.js, React Three
Fiber, Zustand and Vite (MIT), Rapier (Apache 2.0), Barlow Condensed (SIL OFL 1.1).
