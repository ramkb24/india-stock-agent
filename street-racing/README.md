# Apex Nocturne

A browser street-driving game for iPhone, iPad and Mac from one codebase. Phase 1: free roam in a night city.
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
| `npm test` | Drives the real physics headlessly and checks acceleration, braking, cornering, slides and containment |
| `npm run build` | Type-checks and builds `client/dist` |
| `npm run build:single` | Also folds the build into one HTML file, `client/dist-single/index.html` |

Adding `?debug` to a production URL exposes `sim`, `store` and `current` on `window`.

## Layout

| Path | Contents |
| --- | --- |
| `client/src/sim` | City layout and vehicle physics. No rendering or DOM code, so the Phase 3 server can run it unchanged |
| `client/src/render` | Three.js visuals: city, car, sky, camera, quality levels |
| `client/src/input` | Keyboard, touch, tilt and gamepad merged into one `DriveInput` |
| `client/src/ui` | React menus, HUD and touch controls |

Physics runs at a fixed 120 Hz with interpolation, so handling does not depend on frame rate. The city comes from a fixed
seed, so every device builds the same one.

## Planned hosting

- **Front end:** Vercel, root directory `street-racing/client`, framework preset Vite. No environment variables yet.
- **Multiplayer (Phase 3):** a Colyseus server on a separate always-on host, because Vercel functions cannot hold game sessions.

## Licences

All models, textures, brands and graphics are original and generated in code. Dependencies: React, Three.js, React Three
Fiber, Zustand and Vite (MIT), Rapier (Apache 2.0), Barlow Condensed (SIL OFL 1.1).
