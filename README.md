# FLOWSTATE

An endless whitewater kayak descent in the browser. Every run is a new river, built from a seed: chutes, wave trains, boulder gardens, ledges, bends and narrows. The river gets harder the farther you go. The water is simulated, and the hull feels the current, the waves and the rocks. A hard hit throws you out of the boat. Lean too far and you capsize.

Play it at [flowstate.v4rgas.com](https://flowstate.v4rgas.com).

## Controls

| Start screen | Keys and action |
| --- | --- |
| Forward / back | **W** alternates forward strokes. **S** backstrokes. Add **A** or **D** to **S** for a reverse sweep. |
| Paddle left / right | **A / D** strokes on that side. Hold to keep stroking. |
| Shift weight | **← / →** leans the hull to put it on edge. |
| Rudder | **Q / E** holds a stern rudder on that side. |
| Rudder angle | **↑ / ↓** angles the blade while holding **Q** or **E**. |
| Brace | **Space** plants the blade flat on the low side. |
| Restart | **R** starts a new run. |

Press any key or tap to start. Paddle controls put the blade in the water for propulsion and steering. Shift weight separately to change how the hull rides on the water. Release the paddle control to lift the blade. Repeated presses set the cadence.

On a touchscreen, push the **Paddle** stick up to paddle forward, down to back up, or sideways to steer. Move the **Shift weight** stick sideways to lean, diagonally up to use the rudder, or down to brace. Tap after a spill to retry.

A standard gamepad also works. Drag to look around and scroll to zoom. Add `?seed=N` to the address for a different river.

## Run locally

You need Node 22 or newer and Python 3. The game uses WebGL 2.

```sh
npm ci
npm start       # http://127.0.0.1:5173
npm test        # physics and course tests
npm run pilot   # an autopilot runs seeds 1 to 24
```

`site.txt` lists the files the browser loads. `npm run build` copies them to `dist/`, and `npm run deploy` publishes `dist/` to Cloudflare.

## Credits

FLOWSTATE grew out of [Sierra Water](https://patch.gg/rehan/sierra-water) by Rehan and contributors (MIT, see `LICENSE`). It restores the original Sierra Water rider mesh and adapts its animation to the simulated paddle strokes. The terrain textures come from [Poly Haven](https://polyhaven.com) (CC0). Rendering uses [three.js](https://threejs.org) (MIT).

The title uses [Big Shoulders](OFL.txt). The loading screen uses [NOAA GOES-19 GeoColor](loading.txt).
