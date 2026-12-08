'use strict';
// Electron main process: one window (Cesium scenery + HUD). The flight model runs inside the window.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const egm96 = require('egm96-universal');

const DEFAULTS = {
  ionToken: '', fov: 70, eyeUp: 0.3, clearance: 1.0, invertPitch: false,
  start: { name: 'KJFK', lat: 40.6398, lon: -73.7789, headingDeg: 40, aglM: 2 },
  ufo: { maxSpeed: 250, accel: 40, brake: 80, pitchRate: 30, rollRate: 60, levelRate: 30, yawRate: 25, liftSpeed: 15 },
};
let user = {};
try { user = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8')); }
catch (e) { console.warn('config.json not read, using defaults:', e.message); }
const cfg = { ...DEFAULTS, ...user, start: { ...DEFAULTS.start, ...(user.start || {}) }, ufo: { ...DEFAULTS.ufo, ...(user.ufo || {}) } };

ipcMain.handle('cfg:get', () => cfg);
// EGM96 geoid height N (metres above the WGS84 ellipsoid): MSL altitude = ellipsoid height - N
ipcMain.handle('geoid:n', (_e, lat, lon) => { try { return egm96.meanSeaLevel(lat, lon); } catch { return null; } });
ipcMain.on('log:sample', (_e, o) => {
  try { fs.appendFileSync(path.join(__dirname, 'calibration-log.jsonl'), JSON.stringify(o) + '\n'); } catch {}
});

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1280, height: 800, backgroundColor: '#000', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
  win.webContents.on('console-message', (_e, level, message, line, src) => {
    if (level >= 2) console.log(`[renderer] ${message} (${path.basename(src || '')}:${line})`);
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
});
app.on('window-all-closed', () => app.quit());
