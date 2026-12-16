# FLOWSTATE

An endless whitewater kayak descent in the browser. Every run is a new river, built from a seed: pools, wave trains, boulder gardens, ledges, bends and narrows. The river gets harder the farther you go. The water is simulated, and the hull feels the current, the waves and the rocks. A hard hit throws you out of the boat. Lean too far and you capsize.

Play it at [flowstate.v4rgas.com](https://flowstate.v4rgas.com).

## Controls

| Key | Action |
| --- | --- |
| A / D | Stroke on the left or right. Hold to keep stroking |
| W | Alternate strokes on both sides |
| S, S+A, S+D | Back stroke, or a reverse sweep to turn hard |
| Q / E | Hold a stern rudder on the left or right |
| Up / Down (with Q or E) | Angle the rudder blade |
| Left / Right | Lean the hull |
| Space | Brace with the blade flat on the low side |
| R | Start again |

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

FLOWSTATE grew out of [Sierra Water](https://patch.gg/rehan/sierra-water) by Rehan and contributors (MIT, see `LICENSE`). The terrain textures come from [Poly Haven](https://polyhaven.com) (CC0). Rendering uses [three.js](https://threejs.org) (MIT).
