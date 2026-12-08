'use strict';
// UFO flight model: no aerodynamics, just kinematics. Position is lon/lat (deg) and height above the
// WGS84 ellipsoid (m), the same height Cesium uses. Replace this class later with a real FDM (JSBSim)
// that exposes the same fields (lat, lon, h, hdg, pitch, roll, speed, vN, vE, vU, throttle, paused).
(function () {
  const D2R = Math.PI / 180, R2D = 180 / Math.PI, RE = 6371000, G = 9.81;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  class Ufo {
    constructor(cfg) { this.cfg = cfg; this.paused = false; this.reset(cfg.start); }
    reset(s) {
      this.lat = s.lat; this.lon = s.lon; this.h = null;            // h stays null until the ground height is known
      this.hdg = s.headingDeg; this.pitch = 0; this.roll = 0;
      this.speed = 0; this.vN = 0; this.vE = 0; this.vU = 0; this.throttle = 0; this.onGround = false;
    }
    // inp: pitch/roll/yaw/lift in -1..1 (pitch + = nose up, roll + = right wing down, yaw + = right),
    //      throttle 0..1, brake 0/1.  ground: ellipsoid height of the ground below (or null).  clearance: metres.
    step(dt, inp, ground, clearance) {
      if (this.paused || this.h === null) return;
      const c = this.cfg.ufo;
      this.pitch = clamp(this.pitch + inp.pitch * c.pitchRate * dt, -89, 89);
      this.roll += inp.roll * c.rollRate * dt;
      if (!inp.roll) this.roll -= Math.sign(this.roll) * Math.min(Math.abs(this.roll), c.levelRate * dt);
      this.roll = clamp(this.roll, -80, 80);
      this.throttle = inp.throttle;
      const target = inp.brake ? 0 : inp.throttle * inp.throttle * c.maxSpeed;
      const acc = inp.brake ? c.brake : c.accel;
      this.speed += clamp(target - this.speed, -acc * dt, acc * dt);
      const v = Math.max(this.speed, 5), authority = Math.min(1, this.speed / 20);
      const turn = ((G * Math.tan(this.roll * D2R)) / v) * R2D * authority + inp.yaw * c.yawRate;   // deg/s
      this.hdg = (this.hdg + turn * dt + 360) % 360;
      const cp = Math.cos(this.pitch * D2R), sp = Math.sin(this.pitch * D2R);
      this.vN = this.speed * cp * Math.cos(this.hdg * D2R);
      this.vE = this.speed * cp * Math.sin(this.hdg * D2R);
      this.vU = this.speed * sp + inp.lift * c.liftSpeed;
      const r = RE + this.h;
      this.lat += ((this.vN * dt) / r) * R2D;
      this.lon += ((this.vE * dt) / (r * Math.cos(this.lat * D2R))) * R2D;
      if (this.lon > 180) this.lon -= 360; else if (this.lon < -180) this.lon += 360;
      this.h += this.vU * dt;
      this.onGround = false;
      if (ground !== null && this.h < ground + clearance) {     // cannot go below the ground
        this.h = ground + clearance; if (this.vU < 0) this.vU = 0; this.onGround = true;
      }
    }
    props() {
      return {
        'position/lat-deg': this.lat, 'position/lon-deg': this.lon, 'position/height-ellipsoid-m': this.h,
        'orientation/heading-deg': this.hdg, 'orientation/pitch-deg': this.pitch, 'orientation/roll-deg': this.roll,
        'velocities/speed-mps': this.speed, 'velocities/north-mps': this.vN, 'velocities/east-mps': this.vE, 'velocities/up-mps': this.vU,
        'controls/throttle': this.throttle, 'sim/on-ground': this.onGround, 'sim/paused': this.paused,
      };
    }
  }
  if (typeof window !== 'undefined') window.Sim = { Ufo };
  if (typeof module !== 'undefined') module.exports = { Ufo };
})();
