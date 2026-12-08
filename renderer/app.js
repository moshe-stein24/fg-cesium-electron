'use strict';
(() => {
const api = window.app;
const $ = (id) => document.getElementById(id);
const rad = (d) => (d * Math.PI) / 180;
const FT = 3.28084, KT = 1.94384;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

let cfg, viewer, tiles = null, sim;

/* =====================================================================================
   1. THE AIRCRAFT — its LOCATION (lon, lat, height above the WGS84 ellipsoid) and ATTITUDE
      (heading, pitch, roll). It comes only from the flight model (sim.js). No view data here.
   ===================================================================================== */

/* =====================================================================================
   2. GROUND + ALTITUDE REFERENCES
      - ground height = what the Google tiles say is under the aircraft (ellipsoid height, same as Cesium).
      - geoid N = EGM96 sea-level height above the ellipsoid (from main process); MSL altitude = h - N.
      The old FlightGear "datum offset" no longer exists: the aircraft lives directly in Cesium's height system.
   ===================================================================================== */
let groundH = null, tileMed = null, tileSpread = null, tilePts = [], calNote = 'waiting for tiles', busy = false;
let geoidN = null;
let trim = Number(localStorage.getItem('clrTrim') || 0);      // manual correction of the clearance, metres
const clr = () => cfg.clearance + trim;                       // aircraft reference point above the ground when resting
const eye = () => cfg.eyeUp;                                  // eye above the aircraft reference point

async function sampleGround(snap) {                           // 5 points ~33 m around the aircraft, median
  if (busy || !tiles || !sim) return;
  busy = true;
  try {
    const lat = sim.lat, lon = sim.lon;
    const dLat = 0.0003, dLon = 0.0003 / Math.max(0.1, Math.cos(rad(lat)));
    const mk = () => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([n, e]) => Cesium.Cartographic.fromDegrees(lon + e * dLon, lat + n * dLat));
    const high = !snap && sim.h !== null && groundH !== null && sim.h - groundH > 600;   // far above: cheap, coarse
    const got = high ? mk().map((c) => viewer.scene.sampleHeight(c))
                     : (await viewer.scene.sampleHeightMostDetailed(mk())).map((p) => p.height);
    const ok = got.filter(Number.isFinite);
    if (ok.length < 3) { calNote = 'no tile height yet'; return; }
    tilePts = got; tileMed = median(ok); tileSpread = Math.max(...ok) - Math.min(...ok); groundH = tileMed;
    calNote = high ? 'coarse (high)' : 'ok';
    if (sim.h === null) { sim.h = groundH + cfg.start.aglM; setStatus(''); }
  } catch (e) { calNote = 'sample failed'; }
  finally { busy = false; }
}
setInterval(() => sampleGround(false), 500);
async function refreshGeoid() { if (sim) geoidN = await api.geoid(sim.lat, sim.lon); }
setInterval(refreshGeoid, 1000);

const agl = () => (sim.h !== null && groundH !== null ? sim.h - groundH : null);
const msl = () => (sim.h !== null && geoidN !== null ? sim.h - geoidN : null);

function logSample(kind) {
  if (!sim || sim.h === null) return;
  api.logSample({
    time: new Date().toISOString(), kind, aircraft: 'ufo', lat: sim.lat, lon: sim.lon, h: sim.h,
    groundH, tile: tilePts, tileMedian: tileMed, tileSpread, tileMsl: groundH !== null && geoidN !== null ? groundH - geoidN : null,
    geoidN, agl: agl(), clearance: clr(), trim, eyeUp: eye(), pitch: sim.pitch, roll: sim.roll,
  });
  setStatus(`calibration sample logged (${kind})`);
}

/* =====================================================================================
   3. THE POV — where the viewer's head is and where it looks, RELATIVE to the aircraft.
      It never contains a world position. Q = pilot seat, looking straight ahead.
   ===================================================================================== */
const pov = { yaw: 0, pitch: 0, right: 0, up: 0 };   // degrees, degrees, metres (aircraft's right), metres (aircraft's up)
const povReset = () => { pov.yaw = pov.pitch = pov.right = pov.up = 0; };
const wrap = (d) => ((d + 540) % 360) - 180;

/* =====================================================================================
   4. CAMERA = aircraft frame (location + attitude) combined with the POV.
      Forward-Right-Down frames: body = Rz(heading)·Ry(pitch)·Rx(roll) in North-East-Down.
   ===================================================================================== */
// <camera-math>
const M3 = Cesium.Matrix3;
const rotZYX = (z, y, x) => M3.multiply(M3.multiply(M3.fromRotationZ(z), M3.fromRotationY(y), new M3()), M3.fromRotationX(x), new M3());
function cameraVectors(lon, lat, h, hdg, pitch, roll, pv, eyeUp) {
  const loc = Cesium.Cartesian3.fromDegrees(lon, lat, h);                                // aircraft LOCATION
  const ned = Cesium.Matrix4.getMatrix3(Cesium.Transforms.northEastDownToFixedFrame(loc), new M3());
  const body = rotZYX(rad(hdg), rad(pitch), rad(roll));                                  // aircraft ATTITUDE (in NED)
  const look = rotZYX(rad(pv.yaw), rad(pv.pitch), 0);                                    // POV rotation, relative to the aircraft
  const camNed = M3.multiply(body, look, new M3());
  const camFixed = M3.multiply(ned, camNed, new M3());
  const bodyFixed = M3.multiply(ned, body, new M3());
  const head = new Cesium.Cartesian3(0, pv.right, -(eyeUp + pv.up));                     // head position relative to the aircraft point
  const eyePos = Cesium.Cartesian3.add(loc, M3.multiplyByVector(bodyFixed, head, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  const dir = M3.getColumn(camFixed, 0, new Cesium.Cartesian3());
  const up = Cesium.Cartesian3.negate(M3.getColumn(camFixed, 2, new Cesium.Cartesian3()), new Cesium.Cartesian3());
  const att = { pitch: (Math.asin(-camNed[2]) * 180) / Math.PI, roll: (Math.atan2(camNed[5], camNed[8]) * 180) / Math.PI,
                yaw: (Math.atan2(camNed[1], camNed[0]) * 180) / Math.PI };
  return { eyePos, dir, up, att };
}
// </camera-math>
let camAtt = { yaw: 0, pitch: 0, roll: 0 };    // where the camera looks relative to the horizon (used by the HUD)
function applyCamera() {
  if (sim.h === null) {                         // before the ground is known: hover above the start, looking down, so tiles load
    viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(sim.lon, sim.lat, 300),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 } });
    return;
  }
  const c = cameraVectors(sim.lon, sim.lat, sim.h, sim.hdg, sim.pitch, sim.roll, pov, eye());
  viewer.camera.setView({ destination: c.eyePos, orientation: { direction: c.dir, up: c.up } });
  camAtt = c.att;
}

async function initCesium() {
  Cesium.Ion.defaultAccessToken = cfg.ionToken;
  viewer = new Cesium.Viewer('cesium', {
    globe: false, baseLayerPicker: false, geocoder: false, animation: false, timeline: false, homeButton: false,
    sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false,
  });
  viewer.scene.screenSpaceCameraController.enableInputs = false;
  viewer.camera.frustum.near = 0.5;
  viewer.camera.frustum.fov = rad(cfg.fov);
  try {
    tiles = await Cesium.createGooglePhotorealistic3DTileset();
    viewer.scene.primitives.add(tiles);
    tiles.tileFailed.addEventListener((e) => setStatus('a tile failed to load: ' + (e.message || e.url)));
  } catch (e) { setStatus('3D tiles failed (check ionToken): ' + e.message); }
  let last = performance.now();
  viewer.scene.preRender.addEventListener(() => {
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
    frames.push(now); while (frames.length && now - frames[0] > 1000) frames.shift();
    sim.step(dt, inputs(), groundH, clr());
    applyCamera();
  });
}
const frames = [];

/* ================================ HUD (H) and SMART HUD (Shift+I) ================================ */
let hudMode = 0;                                   // 0 off, 1 basic, 2 smart
function setStatus(t) { $('status').textContent = t || ''; }
const fmt = (v, n = 0) => (v === undefined || v === null || Number.isNaN(Number(v)) ? '--' : Number(v).toFixed(n));
function hudData() {
  const a = agl(), m = msl();
  return { ias: sim.speed * KT, gs: Math.hypot(sim.vN, sim.vE) * KT, vsFps: sim.vU * FT, thr: sim.throttle,
           altFt: m === null ? null : m * FT, aglFt: a === null ? null : a * FT, hdg: sim.hdg };
}
function allProps() {
  const a = agl(), m = msl();
  return { ...sim.props(), 'position/altitude-msl-ft': m === null ? null : m * FT, 'position/altitude-agl-ft': a === null ? null : a * FT,
           'position/ground-ellipsoid-m': groundH, 'position/geoid-n-m': geoidN };
}
let pins = JSON.parse(localStorage.getItem('pins2') || '[]');
function togglePin(n) { pins = pins.includes(n) ? pins.filter((x) => x !== n) : [...pins, n]; localStorage.setItem('pins2', JSON.stringify(pins)); }
const pv = (v) => (typeof v === 'number' ? (Math.abs(v) >= 1000 ? v.toFixed(1) : v.toFixed(3)) : String(v));
function drawBasic() {
  for (const id of ['tl', 'tr', 'bc']) $(id).hidden = hudMode !== 1;
  $('pins').hidden = hudMode === 0 || pins.length === 0;
  if (hudMode === 0) return;
  const d = hudData();
  $('ias').textContent = fmt(d.ias); $('gs').textContent = fmt(d.gs);
  $('vs').textContent = fmt(d.vsFps * 60); $('thr').textContent = fmt(d.thr * 100) + '%';
  $('alt').textContent = fmt(d.altFt); $('agl').textContent = fmt(d.aglFt); $('hdg').textContent = fmt((d.hdg + 360) % 360);
  const p = allProps();
  $('pins').innerHTML = pins.map((n) => `<div data-p="${n}" title="click to unpin">${n.split('/').slice(-2).join('/')}: ${p[n] === undefined || p[n] === null ? '--' : pv(p[n])}</div>`).join('');
}
$('pins').addEventListener('click', (e) => { const n = e.target.dataset.p; if (n) togglePin(n); });

function drawSmart() {
  const cv = $('smart'), ctx = cv.getContext('2d');
  const W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  ctx.clearRect(0, 0, W, H);
  if (hudMode !== 2 || sim.h === null) return;
  const d = hudData(), G = '#7dff9a';
  ctx.strokeStyle = G; ctx.fillStyle = G; ctx.lineWidth = 1.5; ctx.font = '14px ui-monospace,monospace'; ctx.textBaseline = 'middle';
  const ppd = W / cfg.fov;                                        // pixels per degree
  ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(-rad(camAtt.roll)); ctx.translate(0, camAtt.pitch * ppd);
  for (let a = -60; a <= 60; a += 5) {                            // pitch ladder + horizon, relative to where the camera looks
    const y = -a * ppd, w = a % 10 === 0 ? 140 : 70;
    ctx.setLineDash(a < 0 ? [8, 6] : []); ctx.beginPath();
    if (a === 0) { ctx.moveTo(-2 * W, 0); ctx.lineTo(2 * W, 0); }
    else { ctx.moveTo(-w / 2, y); ctx.lineTo(-20, y); ctx.moveTo(20, y); ctx.lineTo(w / 2, y); }
    ctx.stroke();
    if (a !== 0 && a % 10 === 0) { ctx.setLineDash([]); ctx.textAlign = 'right'; ctx.fillText(Math.abs(a), -w / 2 - 6, y); ctx.textAlign = 'left'; ctx.fillText(Math.abs(a), w / 2 + 6, y); }
  }
  ctx.restore(); ctx.setLineDash([]);
  ctx.beginPath(); ctx.moveTo(W / 2 - 10, H / 2); ctx.lineTo(W / 2 + 10, H / 2); ctx.moveTo(W / 2, H / 2 - 10); ctx.lineTo(W / 2, H / 2 + 10); ctx.stroke();
  const hd = (camAtt.yaw + 360) % 360;                            // heading tape (where the camera looks)
  ctx.textAlign = 'center';
  for (let k = Math.floor((hd - 35) / 5) * 5; k <= hd + 35; k += 5) {
    const x = W / 2 + (k - hd) * 8, v = ((k % 360) + 360) % 360;
    ctx.beginPath(); ctx.moveTo(x, 70); ctx.lineTo(x, v % 10 === 0 ? 84 : 78); ctx.stroke();
    if (v % 10 === 0) ctx.fillText(String(v / 10).padStart(2, '0'), x, 98);
  }
  ctx.strokeRect(W / 2 - 24, 26, 48, 24); ctx.fillText(String(Math.round(hd) % 360).padStart(3, '0'), W / 2, 38);
  ctx.beginPath(); ctx.moveTo(W / 2, 52); ctx.lineTo(W / 2 - 6, 62); ctx.lineTo(W / 2 + 6, 62); ctx.closePath(); ctx.stroke();
  const xl = Math.max(90, W * 0.1), xr = W - xl;                  // speed tape (left)
  ctx.textAlign = 'right';
  for (let s = Math.floor((d.ias - 40) / 5) * 5; s <= d.ias + 40; s += 5) {
    if (s < 0) continue; const y = H / 2 - (s - d.ias) * 6;
    ctx.beginPath(); ctx.moveTo(xl, y); ctx.lineTo(xl + (s % 10 === 0 ? 14 : 8), y); ctx.stroke();
    if (s % 10 === 0) ctx.fillText(s, xl - 6, y);
  }
  ctx.strokeRect(xl - 72, H / 2 - 14, 60, 28); ctx.textAlign = 'center'; ctx.fillText(Math.round(d.ias), xl - 42, H / 2);
  if (d.altFt !== null) {                                         // altitude tape (right)
    ctx.textAlign = 'left';
    for (let t = Math.floor((d.altFt - 250) / 20) * 20; t <= d.altFt + 250; t += 20) {
      const y = H / 2 - (t - d.altFt) * 0.8;
      ctx.beginPath(); ctx.moveTo(xr, y); ctx.lineTo(xr - (t % 100 === 0 ? 14 : 8), y); ctx.stroke();
      if (t % 100 === 0) ctx.fillText(t, xr + 6, y);
    }
    ctx.strokeRect(xr + 12, H / 2 - 14, 76, 28); ctx.textAlign = 'center'; ctx.fillText(Math.round(d.altFt), xr + 50, H / 2);
  }
  ctx.textAlign = 'left';                                         // vertical speed in both units, AGL
  ctx.fillText(`VS ${d.vsFps >= 0 ? '+' : ''}${Math.round(d.vsFps * 60)} fpm`, xr + 12, H / 2 + 46);
  ctx.fillText(`   ${d.vsFps >= 0 ? '+' : ''}${d.vsFps.toFixed(1)} ft/s`, xr + 12, H / 2 + 64);
  if (d.aglFt !== null) ctx.fillText(`AGL ${Math.round(d.aglFt)} ft`, xr + 12, H / 2 - 46);
  ctx.textAlign = 'center';
  ctx.fillText(`GS ${Math.round(d.gs)} kt   THR ${Math.round(d.thr * 100)}%${sim.paused ? '   PAUSED' : ''}${sim.onGround ? '   ON GROUND' : ''}`, W / 2, H - 70);
}

/* ================================ DEBUG (F3): altitude calibration only ================================ */
let dbgOn = true;
function drawDebug() {
  $('dbg').hidden = !dbgOn;
  if (!dbgOn) return;
  const a = agl(), f = (v, n = 2) => (v === null || v === undefined ? '--' : v.toFixed(n));
  $('dbg').textContent =
    `GND tile ${f(groundH)} (5-pt median, spread ${f(tileSpread)})  tile MSL ${groundH !== null && geoidN !== null ? f(groundH - geoidN) : '--'}  geoid N ${f(geoidN)}  h ${f(sim.h)}  agl ${f(a)}  |  clearance ${f(clr())} (trim ${trim.toFixed(1)})  eye ${f(eye())}  rest eye-above-ground ${f(clr() + eye())}  ${calNote}\n` +
    `C resample  L log  [ ] clearance 1 m (Shift 0.1)  F3 hide\n` +
    `ufo  ${frames.length} fps  POV yaw ${pov.yaw.toFixed(0)} pitch ${pov.pitch.toFixed(0)} right ${pov.right.toFixed(2)} up ${pov.up.toFixed(2)}`;
}

/* ================================ keys ================================ */
const held = new Set();
const ax = { pitch: 0, roll: 0, yaw: 0, lift: 0 };
let thr = 0;
const ramp = (c, t, s) => (Math.abs(t - c) <= s ? t : c + Math.sign(t - c) * s);
const inputs = () => ({ pitch: ax.pitch, roll: ax.roll, yaw: ax.yaw, lift: ax.lift, throttle: thr, brake: held.has('KeyB') ? 1 : 0 });
function closePanel() { $('panel').hidden = true; if (document.activeElement) document.activeElement.blur(); }
function respawn() { sim.reset(cfg.start); thr = 0; if (groundH !== null) sim.h = groundH + cfg.start.aglM; }
addEventListener('keydown', (e) => {
  if (e.code === 'Tab') { if ($('panel').hidden) $('panel').hidden = false; else closePanel(); e.preventDefault(); return; }
  if (e.code === 'Escape') { closePanel(); return; }
  if (['INPUT', 'SELECT'].includes(e.target.tagName)) return;
  const arrow = e.code.startsWith('Arrow');
  if (e.shiftKey && arrow) {                       // snap look: left / right / back / front
    if (e.code === 'ArrowLeft') { pov.yaw = -90; pov.pitch = 0; }
    if (e.code === 'ArrowRight') { pov.yaw = 90; pov.pitch = 0; }
    if (e.code === 'ArrowDown') { pov.yaw = 180; pov.pitch = 0; }
    if (e.code === 'ArrowUp') { pov.yaw = 0; pov.pitch = 0; }
    e.preventDefault(); return;
  }
  held.add(e.code);
  if (e.repeat) { if (arrow) e.preventDefault(); return; }
  if (e.code === 'KeyQ') povReset();
  else if (e.code === 'KeyH' && !e.shiftKey) hudMode = hudMode ? 0 : 1;
  else if (e.code === 'KeyI' && e.shiftKey) hudMode = hudMode === 2 ? 1 : 2;
  else if (e.code === 'F3') dbgOn = !dbgOn;
  else if (e.code === 'KeyC') sampleGround(true);
  else if (e.code === 'KeyL') logSample('L');
  else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
    trim += (e.code === 'BracketRight' ? 1 : -1) * (e.shiftKey ? 0.1 : 1); localStorage.setItem('clrTrim', trim);
  }
  else if (e.code === 'KeyP') { sim.paused = !sim.paused; setStatus(sim.paused ? 'PAUSED' : ''); }
  else if (e.code === 'Home') respawn();
  else if (e.code === 'Numpad5') { ax.pitch = ax.roll = ax.yaw = 0; sim.roll = 0; sim.pitch = 0; }
  if (arrow) e.preventDefault();
});
addEventListener('keyup', (e) => held.delete(e.code));
addEventListener('blur', () => held.clear());
setInterval(() => {
  const dt = 1 / 30, k = (c) => (held.has(c) ? 1 : 0);
  // POV (view only): arrows look, R/F up/down, W/E left/right — all relative to the aircraft
  pov.yaw = wrap(pov.yaw + (k('ArrowRight') - k('ArrowLeft')) * 60 * dt);
  pov.pitch = Math.max(-90, Math.min(90, pov.pitch + (k('ArrowUp') - k('ArrowDown')) * 40 * dt));
  pov.up = Math.max(-1, Math.min(1, pov.up + (k('KeyR') - k('KeyF')) * 0.3 * dt));
  pov.right = Math.max(-1, Math.min(1, pov.right + (k('KeyE') - k('KeyW')) * 0.3 * dt));
  // flying (numpad): 8 = nose down / 2 = nose up, 4/6 roll, 0/Enter rudder, +/- lift, PgUp/PgDn throttle
  const s = 3 * dt, pd = cfg.invertPitch ? -1 : 1;
  ax.pitch = ramp(ax.pitch, (k('Numpad2') - k('Numpad8')) * pd, s);
  ax.roll = ramp(ax.roll, k('Numpad6') - k('Numpad4'), s);
  ax.yaw = ramp(ax.yaw, k('NumpadEnter') - k('Numpad0'), s);
  ax.lift = ramp(ax.lift, k('NumpadAdd') - k('NumpadSubtract'), s);
  thr = Math.min(1, Math.max(0, thr + (k('PageUp') - k('PageDown')) * 0.5 * dt));
}, 33);

/* ================================ panel: values ================================ */
$('vals').addEventListener('click', (e) => { const r = e.target.closest('.row'); if (r) { togglePin(r.dataset.n); drawVals(); } });
function drawVals() {
  if ($('panel').hidden) return;
  const p = allProps();
  $('vals').innerHTML = Object.keys(p).map((n) => `<div class="row" data-n="${n}"><span>${pins.includes(n) ? '★ ' : ''}${n}</span><span>${p[n] === null || p[n] === undefined ? '--' : pv(p[n])}</span></div>`).join('');
}
setInterval(drawVals, 200);

/* ================================ start ================================ */
(async () => {
  cfg = await api.config();
  sim = new Sim.Ufo(cfg);
  setStatus('Waiting for ground tiles…');
  refreshGeoid();
  setInterval(() => { drawBasic(); drawDebug(); }, 100);
  (function loop() { drawSmart(); requestAnimationFrame(loop); })();
  await initCesium();
})();
})();
