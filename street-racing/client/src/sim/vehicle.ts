import RAPIER from '@dimforge/rapier3d-compat';
import { add, approach, clamp, cross, damp, dot, len, norm, rotate, scale, sub, v3, yawQuat, type V3 } from './math';

export interface DriveInput {
  throttle: number;  // 0..1
  brake: number;     // 0..1, becomes reverse once stopped
  steer: number;     // -1 left .. 1 right
  handbrake: boolean;
}
export const NO_INPUT: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

/** Everything that makes one car drive differently from another. SI units. */
export interface VehicleSpec {
  name: string;
  mass: number;
  inertia: V3;               // pitch, yaw, roll
  halfExtents: V3;
  frontAxle: number; rearAxle: number;       // distance from the centre of mass
  frontTrack: number; rearTrack: number;     // half widths
  wheelRadius: number; comHeight: number;
  springRest: number; springRate: number; bump: number; rebound: number; antiRoll: number;
  gripFront: number; gripRear: number;
  peakTorque: number; idleRpm: number; redline: number;
  gears: number[]; reverseGear: number; finalDrive: number; shiftTime: number;
  brakeForce: number; brakeBias: number;
  drag: number; rolling: number; downforce: number;
  tractionLimit: number;     // share of rear grip the throttle may use; the rest holds the car sideways
}

export const KESTREL: VehicleSpec = {
  name: 'Kestrel GT',
  mass: 1380,
  inertia: v3(2250, 2150, 620),
  halfExtents: v3(0.97, 0.3, 2.15),
  frontAxle: 1.36, rearAxle: 1.29,
  frontTrack: 0.86, rearTrack: 0.87,
  wheelRadius: 0.34, comHeight: 0.46,
  springRest: 0.25, springRate: 42000, bump: 2700, rebound: 3900, antiRoll: 8000,
  gripFront: 1.3, gripRear: 1.4,
  peakTorque: 600, idleRpm: 950, redline: 7800,
  gears: [3.1, 2.15, 1.6, 1.25, 1.0, 0.82], reverseGear: 3.2, finalDrive: 3.6, shiftTime: 0.16,
  brakeForce: 19000, brakeBias: 0.62,
  drag: 0.56, rolling: 190, downforce: 0.9,
  tractionLimit: 0.8,
};

export interface WheelState {
  front: boolean; local: V3;
  length: number; compression: number; grounded: boolean;
  spin: number; load: number;
  slipAngle: number; saturation: number; // 0..1+ of available grip
}

const G = 9.81;

export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly wheels: WheelState[];
  steerAngle = 0;          // actual road-wheel angle, + = right
  gear = 1;                // -1 reverse, 1..n
  rpm: number;
  speed = 0;               // signed forward speed, m/s
  slip = 0;                // body slip angle, rad
  braking = false;
  impact = 0;              // largest sudden velocity change since last read, m/s
  private shiftTimer = 0;
  private steerInput = 0;
  private lastVel = v3();
  private ray = new RAPIER.Ray(v3(), v3(0, -1, 0));

  constructor(private world: RAPIER.World, readonly spec: VehicleSpec, x = 0, z = 0, yaw = 0) {
    this.rpm = spec.idleRpm;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(x, spec.comHeight + 0.05, z)
        .setRotation(yawQuat(yaw))
        .setAdditionalMassProperties(spec.mass, v3(), spec.inertia, { x: 0, y: 0, z: 0, w: 1 })
        .setCcdEnabled(true).setCanSleep(false),
    );
    const h = spec.halfExtents;
    world.createCollider(
      RAPIER.ColliderDesc.roundCuboid(h.x - 0.1, h.y - 0.1, h.z - 0.1, 0.1)
        .setTranslation(0, 0.08, 0).setDensity(0).setFriction(0.15).setRestitution(0.12),
      this.body,
    );
    const hard = 0.05;
    this.wheels = [
      [1, 1], [-1, 1], [1, -1], [-1, -1],
    ].map(([sx, sz]) => ({
      front: sz > 0,
      local: v3(sx * (sz > 0 ? spec.frontTrack : spec.rearTrack), hard, sz > 0 ? spec.frontAxle : -spec.rearAxle),
      length: spec.springRest, compression: 0, grounded: false, spin: 0, load: 0, slipAngle: 0, saturation: 0,
    }));
  }

  reset(x: number, z: number, yaw: number) {
    this.body.setTranslation(v3(x, this.spec.comHeight + 0.25, z), true);
    this.body.setRotation(yawQuat(yaw), true);
    this.body.setLinvel(v3(), true);
    this.body.setAngvel(v3(), true);
    this.steerAngle = this.steerInput = this.speed = this.slip = this.impact = 0;
    this.lastVel = v3();
    this.gear = 1;
    this.rpm = this.spec.idleRpm;
  }

  private torqueAt(rpm: number) {
    // Smooth hump: strong mid-range, falling away toward the redline.
    const t = clamp(rpm / this.spec.redline, 0, 1.05);
    return rpm > this.spec.redline ? 0 : this.spec.peakTorque * clamp(0.62 + 1.32 * t - 1.14 * t * t, 0, 1);
  }

  private ratio(gear: number) {
    const s = this.spec;
    return (gear < 0 ? s.reverseGear : s.gears[gear - 1]) * s.finalDrive;
  }

  private updateDrivetrain(input: DriveInput, dt: number) {
    const s = this.spec;
    const toRpm = (g: number) => (Math.abs(this.speed) / s.wheelRadius) * this.ratio(g) * (60 / (2 * Math.PI));

    if (this.gear > 0 && this.speed < 0.6 && input.brake > 0.1 && input.throttle < 0.1) this.gear = -1;
    else if (this.gear < 0 && (input.throttle > 0.1 || this.speed > 1)) this.gear = 1;

    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (this.gear > 0 && this.shiftTimer === 0) {
      if (this.gear < s.gears.length && toRpm(this.gear) > s.redline * 0.94 && input.throttle > 0) {
        this.gear++; this.shiftTimer = s.shiftTime;
      } else if (this.gear > 1 && toRpm(this.gear - 1) < s.redline * (input.throttle > 0.5 ? 0.74 : 0.55)) {
        this.gear--; this.shiftTimer = s.shiftTime * 0.6;
      }
    }
    // Launch slip: the clutch lets the engine rev ahead of the wheels at low speed.
    const demand = this.gear < 0 ? input.brake : input.throttle;
    const target = clamp(Math.max(toRpm(this.gear), s.idleRpm + demand * 3200), s.idleRpm, s.redline * 1.02);
    this.rpm += (target - this.rpm) * damp(14, dt);

    if (this.shiftTimer > 0) return 0;
    if (this.gear < 0) return this.speed < -12 ? 0 : (-input.brake * this.torqueAt(this.rpm) * 0.55 * this.ratio(-1)) / s.wheelRadius;
    const engineBrake = input.throttle < 0.05 && this.speed > 2 ? -45 * this.ratio(this.gear) / s.wheelRadius * (this.rpm / s.redline) : 0;
    return (input.throttle * this.torqueAt(this.rpm) * 0.88 * this.ratio(this.gear)) / s.wheelRadius + engineBrake;
  }

  private updateSteering(input: DriveInput, dt: number, vel: V3, fwd: V3, left: V3) {
    const s = this.spec;
    const v = Math.abs(this.speed);
    // Digital keys and thumbs are eased; unwinding is quicker than winding on.
    const winding = Math.abs(input.steer) > Math.abs(this.steerInput) && input.steer * this.steerInput >= 0;
    this.steerInput = approach(this.steerInput, input.steer, dt * (winding ? 4.2 - Math.min(1.8, v * 0.03) : 7));
    // Limit lock to what the front tyres can use at this speed.
    const limit = Math.min(0.62, Math.atan((s.frontAxle + s.rearAxle) * 11.5 / Math.max(v * v, 1)) + 0.13);
    let target = this.steerInput * limit;
    // Caster: front wheels trail toward the direction of travel, which makes slides catchable.
    if (this.speed > 4) target += clamp(Math.atan2(-dot(vel, left), Math.max(dot(vel, fwd), 1)), -0.6, 0.6) * 0.6;
    this.steerAngle += (clamp(target, -0.66, 0.66) - this.steerAngle) * damp(18, dt);
  }

  /** Apply one step of forces. Call immediately before world.step(). */
  step(input: DriveInput, dt: number) {
    const s = this.spec, body = this.body;
    const pos = body.translation(), rot = body.rotation(), vel = body.linvel(), ang = body.angvel();
    const up = rotate(rot, v3(0, 1, 0)), fwd = rotate(rot, v3(0, 0, 1)), left = rotate(rot, v3(1, 0, 0));

    const jolt = len(sub(vel, this.lastVel));
    if (jolt > 1.2) this.impact = Math.max(this.impact, jolt);
    this.lastVel = v3(vel.x, vel.y, vel.z);

    this.speed = dot(vel, fwd);
    const planar = Math.hypot(vel.x, vel.z);
    this.slip = planar > 3 && this.speed > 0 ? Math.atan2(-dot(vel, left), this.speed) : 0;

    const drive = this.updateDrivetrain(input, dt);
    this.updateSteering(input, dt, vel, fwd, left);
    const brakePedal = this.gear < 0 ? input.throttle : input.brake;
    this.braking = brakePedal > 0.05 || input.handbrake;

    // Suspension
    const hits: (V3 | null)[] = [];
    const normals: V3[] = [];
    for (const w of this.wheels) {
      const hard = add(pos, rotate(rot, w.local));
      this.ray.origin = hard;
      this.ray.dir = scale(up, -1);
      const hit = this.world.castRayAndGetNormal(this.ray, s.springRest + s.wheelRadius, true, undefined, undefined, undefined, body);
      const prev = w.compression;
      w.grounded = !!hit && hit.normal.y > 0.3;
      if (hit && w.grounded) {
        const L = Math.max(0.02, hit.timeOfImpact - s.wheelRadius);
        w.length = L;
        w.compression = s.springRest - L;
        const rate = clamp((w.compression - prev) / dt, -3, 3);
        const stop = Math.max(0, 0.06 - L) * 180000;
        w.load = Math.max(0, w.compression * s.springRate + rate * (rate > 0 ? s.bump : s.rebound) + stop);
        hits.push(add(hard, scale(up, -hit.timeOfImpact)));
        normals.push(hit.normal);
      } else {
        w.length = approach(w.length, s.springRest, dt * 1.5);
        w.compression = 0; w.load = 0;
        hits.push(null); normals.push(up);
      }
    }
    for (const [a, b] of [[0, 1], [2, 3]]) {
      const A = this.wheels[a], B = this.wheels[b];
      const f = (A.compression - B.compression) * s.antiRoll;
      if (A.grounded) A.load = Math.max(0, A.load + f);
      if (B.grounded) B.load = Math.max(0, B.load - f);
    }

    // Tyres
    this.wheels.forEach((w, i) => {
      const contact = hits[i];
      const rolling = this.speed / s.wheelRadius;
      const locked = input.handbrake && !w.front;
      w.spin = locked ? w.spin * (1 - damp(20, dt)) : rolling;
      if (!contact) { w.slipAngle = 0; w.saturation = 0; return; }

      const n = normals[i];
      let dir = fwd;
      if (w.front) {
        const c = Math.cos(this.steerAngle), sn = Math.sin(this.steerAngle);
        dir = add(scale(fwd, c), scale(left, -sn));
      }
      dir = norm(sub(dir, scale(n, dot(dir, n))));
      const side = cross(n, dir); // points left of the wheel
      const r = sub(contact, pos);
      const pv = add(vel, cross(ang, r));
      const vLong = dot(pv, dir), vLat = dot(pv, side);

      const mu = (w.front ? s.gripFront : s.gripRear) * (1 - 0.000012 * Math.max(0, w.load - 3400));
      const max = mu * w.load;
      const share = s.mass / 4;

      // Longitudinal
      const stopForce = (Math.abs(vLong) * share) / dt * 0.5; // never enough to reverse the wheel
      let fx = 0;
      if (locked) fx = -Math.sign(vLong) * Math.min(max * 0.55, stopForce);
      else {
        // Traction control: full grip in a straight line, holding some back for cornering.
        const tc = max * (s.tractionLimit + (0.98 - s.tractionLimit) * (1 - Math.abs(this.steerInput)));
        if (!w.front) fx += clamp(drive / 2, -tc, tc);
        const b = brakePedal * s.brakeForce * (w.front ? s.brakeBias : 1 - s.brakeBias) / 2 + s.rolling / 4;
        fx -= Math.sign(vLong) * Math.min(b, max * 0.94, stopForce);
      }

      // Lateral: saturating slip curve that eases off past its peak, inside the friction circle
      w.slipAngle = Math.atan2(vLat, Math.abs(vLong) + 0.6);
      const curve = Math.sin(1.45 * Math.atan(9.5 * w.slipAngle));
      let latMax = Math.sqrt(Math.max(0, max * max - fx * fx));
      if (locked) latMax *= 0.42;
      const latStop = (Math.abs(vLat) * share) / dt * 0.45;
      const fy = clamp(-curve * latMax, -latStop, latStop);
      w.saturation = max > 1 ? Math.hypot(fx, fy) / max : 0;
      if (locked && Math.abs(vLong) > 2) w.saturation = 1.2;

      const f = add(add(scale(dir, fx), scale(side, fy)), scale(up, w.load));
      // Raised application point: keeps visible roll and pitch without tipping the car.
      body.applyImpulseAtPoint(scale(f, dt), add(contact, scale(up, 0.16)), true);
    });

    // Aerodynamics and yaw stability
    const v2 = planar * planar;
    if (planar > 0.5) body.applyImpulse(scale(norm(vel), -s.drag * v2 * dt), true);
    const grounded = this.wheels.filter((w) => w.grounded).length;
    if (grounded) {
      body.applyImpulse(scale(up, -s.downforce * v2 * dt), true);
      const k = input.handbrake ? 500 : 1700;
      body.applyTorqueImpulse(scale(up, -dot(ang, up) * k * Math.min(1, planar / 12) * dt), true);
    } else {
      body.applyTorqueImpulse(scale(ang, -900 * dt), true);
    }
  }

  get upright() { return rotate(this.body.rotation(), v3(0, 1, 0)).y; }
  get yaw() { const f = rotate(this.body.rotation(), v3(0, 0, 1)); return Math.atan2(f.x, f.z); }
  takeImpact() { const i = this.impact; this.impact = 0; return i; }
}
export const GRAVITY = G;
