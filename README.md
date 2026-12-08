# FlightGear → Cesium (Electron)

FlightGear runs only as the simulator engine. The only window you watch is this app: Google photorealistic 3D scenery in Cesium, plus a HUD.

```
flight model (renderer/sim.js) --> camera + HUD in one Electron window (Cesium, Google 3D tiles)
```

No FlightGear. The aircraft is a UFO (free-flying test model) for now; a real flight model (JSBSim) and an aircraft body come later.

## Altitude

- The aircraft lives directly in Cesium's height system (metres above the WGS84 ellipsoid).
- Ground height comes from the Google tiles (median of 5 points around the aircraft, `C` resamples).
- MSL altitude on the HUD = ellipsoid height minus the EGM96 geoid height N at that spot. N is about -32 m near New York and +46 m near London, which is why a fixed offset can never work.

## Location vs. point of view

These are two separate things in the code (`renderer/app.js`):

- **Aircraft** = a point in 3D space with an orientation: longitude, latitude, altitude, heading, pitch, roll. It comes only from FlightGear. The altitude calibration changes only this.
- **POV** = where the viewer's head is and where it looks, always **relative to the aircraft** (yaw, pitch, and a small head offset to the aircraft's right and up). It never holds a world position.
- **Camera** = the aircraft frame combined with the POV. Q resets the POV to the pilot seat looking straight ahead; it never moves the aircraft.

## Setup

```
npm install
cp config.example.json config.json     # then edit config.json
npm start
```

In `config.json` set `ionToken` (Cesium ion). The default start is KJFK.

## Keys

| Key | Action |
|---|---|
| Tab / Esc | Panel (all values, click to pin to the HUD) |
| H | HUD on/off |
| Shift+I | Smart HUD |
| F3 | Debug line (altitude only) on/off |
| Arrows | Look around (hold) |
| Shift+← / → / ↓ / ↑ | Snap look left / right / back / front |
| Q | Reset POV |
| R / F | Head up / down |
| W / E | Head left / right |
| Numpad 8/2, 4/6, 0/Enter, 5 | Pitch, roll, rudder, level |
| PgUp/PgDn, numpad +/-, B | Throttle, lift, brake |
| P / Home | Pause / respawn at start |
| C / L | Resample ground now / log a calibration sample |
| [ ] | Clearance trim ±1 m (Shift: ±0.1 m) |
| F11 | Fullscreen |
