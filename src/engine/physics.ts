import type { ParamValues, PhysicsConfig } from '../types/live2d';
import { MultiPendulumChain } from './bezierWarp';

/**
 * Commercial Live2D Physics3 Engine (Phase 2 Multi-Stage Upgrade)
 *
 * Implements coupled multi-stage pendulum chains (Live2D Cubism Physics3 spec):
 * - 3-stage Bangs chain (root -> mid -> tip)
 * - 3-stage Side Hair chain (root -> mid -> tip)
 * - 3-stage Long Back Hair chain (root -> mid -> tip)
 * - Vertical Hair Bounce Y spring (driven by pitch velocity, yaw settle & breath)
 * - 2-stage High-Bounce Ahoge & Star Hairpin chain
 * - Independent Left & Right Plush Cat-Ear springs + shared vertical bounce
 * - 2-stage Coupled Fluffy Cat Tail chain (base -> tip with mood-modulated sway)
 * - 2-stage Pleated Skirt cloth pendulum (upper ruffle -> lower hem)
 * - Dedicated Head-Inertia Earrings & Ribbon pendulum
 * - 2-stage Waist Charms, Straps & Sleeve Chains pendulum
 * - Soft Head -> Torso Inertial Follow-Through springs (BodyFollowX / BodyFollowZ)
 * - 2D Liquid "Eye Jelly" X/Y wobble oscillator & Outer Eyelash micro-wiggle
 * - Organic asymmetric breathing curve + low-amplitude non-repeating micro-idle
 */
export class Live2DPhysicsEngine {
  // 3-Stage Bangs (root -> mid -> tip)
  private hairFrontChain = new MultiPendulumChain([
    { length: 0.74, reaction: 0.52, damping: 8.6, stiffness: 52, scale: 0.72 },
    { length: 0.94, reaction: 0.68, damping: 7.4, stiffness: 42, scale: 0.90 },
    { length: 1.16, reaction: 0.80, damping: 6.2, stiffness: 34, scale: 1.05 },
  ]);

  // 3-Stage Side Hair (root -> mid -> tip)
  private hairSideChain = new MultiPendulumChain([
    { length: 0.85, reaction: 0.62, damping: 7.8, stiffness: 46, scale: 0.72 },
    { length: 1.12, reaction: 0.76, damping: 6.4, stiffness: 36, scale: 0.92 },
    { length: 1.40, reaction: 0.88, damping: 5.2, stiffness: 28, scale: 1.08 },
  ]);

  // 3-Stage Long Back Hair (root -> mid -> tip)
  private hairBackChain = new MultiPendulumChain([
    { length: 1.05, reaction: 0.58, damping: 7.0, stiffness: 38, scale: 0.72 },
    { length: 1.35, reaction: 0.74, damping: 5.6, stiffness: 30, scale: 0.92 },
    { length: 1.68, reaction: 0.86, damping: 4.6, stiffness: 23, scale: 1.08 },
  ]);

  // Vertical Hair Bounce Y (inertial lift/drop on pitch/nods & quick turns)
  private hairBounceYChain = new MultiPendulumChain([
    { length: 0.78, reaction: 0.78, damping: 8.2, stiffness: 52, scale: 0.92 },
  ]);

  // 2-Stage Ahoge & Star Hairpin spring
  private ahogeChain = new MultiPendulumChain([
    { length: 0.72, reaction: 0.82, damping: 7.6, stiffness: 56, scale: 0.82 },
    { length: 0.90, reaction: 0.92, damping: 6.2, stiffness: 44, scale: 1.05 },
  ]);

  // Plush Cat Ears: shared bounce + independent L/R slightly staggered springs
  private catEarChain = new MultiPendulumChain([
    { length: 0.78, reaction: 0.78, damping: 8.2, stiffness: 58, scale: 0.88 },
  ]);
  private catEarLChain = new MultiPendulumChain([
    { length: 0.76, reaction: 0.80, damping: 7.8, stiffness: 56, scale: 0.92 },
  ]);
  private catEarRChain = new MultiPendulumChain([
    { length: 0.80, reaction: 0.80, damping: 7.5, stiffness: 53, scale: 0.92 },
  ]);

  // Eye Jelly 2D Liquid Wobble & Outer Eyelash micro-wiggle
  private eyeJellyXChain = new MultiPendulumChain([
    { length: 0.72, reaction: 0.82, damping: 8.5, stiffness: 64, scale: 0.85 },
  ]);
  private eyeJellyYChain = new MultiPendulumChain([
    { length: 0.72, reaction: 0.86, damping: 8.5, stiffness: 66, scale: 0.85 },
  ]);
  private lashWiggleChain = new MultiPendulumChain([
    { length: 0.68, reaction: 0.78, damping: 9.2, stiffness: 72, scale: 0.82 },
  ]);

  // 2-Stage Pleated Skirt (upper ruffle -> lower hem)
  private skirtChain = new MultiPendulumChain([
    { length: 1.25, reaction: 0.68, damping: 6.8, stiffness: 34, scale: 0.86 },
    { length: 1.58, reaction: 0.84, damping: 5.4, stiffness: 25, scale: 1.06 },
  ]);

  // 2-Stage Cat Tail (base -> fluffy tip)
  private tailChain = new MultiPendulumChain([
    { length: 1.15, reaction: 0.72, damping: 5.8, stiffness: 28, scale: 0.85 },
    { length: 1.48, reaction: 0.88, damping: 4.5, stiffness: 21, scale: 1.08 },
  ]);

  // Dedicated Earrings & Head Ribbons (head-inertia + gravity plumb)
  private earringChain = new MultiPendulumChain([
    { length: 0.92, reaction: 0.84, damping: 6.4, stiffness: 42, scale: 0.95 },
  ]);

  // 2-Stage Waist Charms, Straps & Sleeve Chains
  private ribbonChain = new MultiPendulumChain([
    { length: 1.12, reaction: 0.80, damping: 5.8, stiffness: 32, scale: 0.82 },
    { length: 1.42, reaction: 0.90, damping: 4.8, stiffness: 26, scale: 1.02 },
  ]);

  // Soft Head -> Torso Inertial Follow-Through
  private bodyFollowXChain = new MultiPendulumChain([
    { length: 1.65, reaction: 0.42, damping: 7.4, stiffness: 22, scale: 0.95 },
  ]);
  private bodyFollowZChain = new MultiPendulumChain([
    { length: 1.55, reaction: 0.45, damping: 7.2, stiffness: 24, scale: 0.95 },
  ]);

  private prevAngleX = 0;
  private prevAngleY = 0;
  private prevAngleZ = 0;
  private prevBodyX = 0;
  private prevBodyZ = 0;
  private prevGazeX = 0;
  private prevGazeY = 0;
  private prevEyeOpen = 1;
  private hasPrev = false;

  // Low-pass filtered velocities so single-frame jumps or low FPS never inject noise spikes
  private sVx = 0;
  private sVy = 0;
  private sVz = 0;
  private sVbx = 0;
  private sVbz = 0;
  private sVgx = 0;
  private sVgy = 0;
  private sVEye = 0;

  private elapsed = 0;
  private tailPhase = 0;
  private blinkTimer = 2.4;
  private blinkPhase = -1;

  public reset(): void {
    this.hairFrontChain.reset();
    this.hairSideChain.reset();
    this.hairBackChain.reset();
    this.hairBounceYChain.reset();
    this.ahogeChain.reset();
    this.catEarChain.reset();
    this.catEarLChain.reset();
    this.catEarRChain.reset();
    this.eyeJellyXChain.reset();
    this.eyeJellyYChain.reset();
    this.lashWiggleChain.reset();
    this.skirtChain.reset();
    this.tailChain.reset();
    this.earringChain.reset();
    this.ribbonChain.reset();
    this.bodyFollowXChain.reset();
    this.bodyFollowZChain.reset();
    this.sVx = this.sVy = this.sVz = this.sVbx = this.sVbz = this.sVgx = this.sVgy = this.sVEye = 0;
    this.hasPrev = false;
    this.blinkPhase = -1;
    this.blinkTimer = 2.2;
  }

  /**
   * Organic asymmetric breathing curve:
   * ~38% smooth inhale rise, ~52% relaxed slower exhale, ~10% gentle bottom rest,
   * modulated by a subtle incommensurate 17.3s amplitude drift.
   */
  private sampleOrganicBreath(t: number, speed: number): number {
    const cycle = (t * 0.285 * speed) % 1;
    let baseWave: number;
    if (cycle < 0.38) {
      const u = cycle / 0.38;
      // Smooth ease-in-out inhale
      baseWave = 0.5 - 0.5 * Math.cos(u * Math.PI);
    } else if (cycle < 0.90) {
      const u = (cycle - 0.38) / 0.52;
      // Relaxed slightly front-loaded exhale
      const eased = 1 - Math.pow(1 - u, 1.45);
      baseWave = 0.5 + 0.5 * Math.cos(eased * Math.PI);
    } else {
      // Soft resting pause at exhale trough
      const u = (cycle - 0.90) / 0.10;
      baseWave = 0.015 * Math.sin(u * Math.PI);
    }
    const slowMod = 0.94 + 0.06 * Math.sin(t * 0.363 + 0.7);
    return baseWave * slowMod;
  }

  public update(
    dtRaw: number,
    input: ParamValues,
    config: PhysicsConfig,
    allowAutoBlink: boolean,
    allowIdleLife = false
  ): ParamValues {
    const dt = Math.min(Math.max(dtRaw, 0.0005), 0.05);
    this.elapsed += dt;

    const out: ParamValues = { ...input };

    // 1. Organic Asymmetric Breathing cycle
    if (config.breathEnabled) {
      const wave = this.sampleOrganicBreath(this.elapsed, config.breathSpeed);
      out.ParamBreath = Math.min(1, Math.max(0, wave * Math.min(1.4, config.breathAmp)));
    }

    // 2. Subtle Non-Repeating Multi-Frequency Micro-Idle (weight shift, gentle head float, relaxed arms)
    // Automatically suppressed in webcam tracking & manual precision mode!
    if (allowIdleLife && config.breathEnabled) {
      const t = this.elapsed;
      const idleWeightX = Math.sin(t * 0.48) * 0.65 + Math.sin(t * 0.73 + 1.4) * 0.45;
      const idleWeightZ = Math.sin(t * 0.39 + 0.9) * 0.75 + Math.cos(t * 0.61 + 2.1) * 0.38;
      const idleHeadZ = Math.sin(t * 0.54 + 2.2) * 0.85 + Math.sin(t * 0.87 + 0.4) * 0.42;
      const idleHeadY = Math.sin(t * 0.43 + 1.1) * 0.65 + (out.ParamBreath - 0.45) * 0.8;
      const clampRange = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

      out.ParamBodyAngleX = clampRange(out.ParamBodyAngleX + idleWeightX, -15, 15);
      out.ParamBodyAngleZ = clampRange(out.ParamBodyAngleZ + idleWeightZ, -12, 12);
      out.ParamAngleZ = clampRange(out.ParamAngleZ + idleHeadZ, -30, 30);
      out.ParamAngleY = clampRange(out.ParamAngleY + idleHeadY, -30, 30);
      out.ParamArmL = clampRange(out.ParamArmL + Math.sin(t * 0.62 + 0.5) * 0.028, -1, 1);
      out.ParamArmR = clampRange(out.ParamArmR + Math.sin(t * 0.57 + 2.4) * 0.028, -1, 1);
    }

    // 3. Iridescent Star Hairpin subtle alive pulse
    if (config.ledPulse) {
      const pulse = 0.09 * Math.sin(this.elapsed * 2.55) + 0.03 * Math.sin(this.elapsed * 5.2);
      out.ParamCatEarGlow = Math.max(0, Math.min(1.5, out.ParamCatEarGlow + pulse));
    }

    // 4. Natural Asymmetric Anime Auto-Blink (fast drop ~70ms, softer open ~135ms, occasional double-blink)
    if (config.autoBlink && allowAutoBlink) {
      if (this.blinkPhase < 0) {
        this.blinkTimer -= dt;
        if (this.blinkTimer <= 0) {
          this.blinkPhase = 0;
          const isDoubleBlink = Math.random() < 0.16;
          const jitter = 0.65 + Math.random() * 0.7;
          this.blinkTimer = isDoubleBlink ? 0.28 : Math.max(1.2, config.blinkInterval * jitter);
        }
      } else {
        const blinkDuration = 0.205;
        this.blinkPhase += dt / blinkDuration;
        if (this.blinkPhase >= 1) {
          this.blinkPhase = -1;
        } else {
          const p = this.blinkPhase;
          // Anatomical blink profile: snappy 32% closing stroke, 10% closed dwell, smooth 58% opening
          let closedAmount: number;
          if (p < 0.32) {
            closedAmount = Math.sin((p / 0.32) * (Math.PI / 2));
          } else if (p < 0.42) {
            closedAmount = 1.0;
          } else {
            const u = (p - 0.42) / 0.58;
            closedAmount = Math.pow(Math.cos(u * (Math.PI / 2)), 1.2);
          }
          const mult = Math.max(0, 1 - closedAmount);
          out.ParamEyeLOpen *= mult;
          out.ParamEyeROpen *= mult;
        }
      }
    }

    const avgEyeOpen = (out.ParamEyeLOpen + out.ParamEyeROpen) * 0.5;
    if (!this.hasPrev) {
      this.prevAngleX = out.ParamAngleX;
      this.prevAngleY = out.ParamAngleY;
      this.prevAngleZ = out.ParamAngleZ;
      this.prevBodyX = out.ParamBodyAngleX;
      this.prevBodyZ = out.ParamBodyAngleZ;
      this.prevGazeX = out.ParamEyeBallX;
      this.prevGazeY = out.ParamEyeBallY;
      this.prevEyeOpen = avgEyeOpen;
      this.hasPrev = true;
    }

    // 5. Multi-Stage Coupled Pendulum Physics3 Simulation (sub-stepped & velocity-smoothed)
    if (config.enabled) {
      const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v));
      const vAlpha = 1 - Math.exp(-15 * dt);

      const rawVx = clamp((out.ParamAngleX - this.prevAngleX) / dt, 150);
      const rawVy = clamp((out.ParamAngleY - this.prevAngleY) / dt, 150);
      const rawVz = clamp((out.ParamAngleZ - this.prevAngleZ) / dt, 130);
      const rawVbx = clamp((out.ParamBodyAngleX - this.prevBodyX) / dt, 95);
      const rawVbz = clamp((out.ParamBodyAngleZ - this.prevBodyZ) / dt, 95);
      const rawVgx = clamp((out.ParamEyeBallX - this.prevGazeX) / dt, 8);
      const rawVgy = clamp((out.ParamEyeBallY - this.prevGazeY) / dt, 8);
      const rawVEye = clamp((avgEyeOpen - this.prevEyeOpen) / dt, 8);

      this.sVx += (rawVx - this.sVx) * vAlpha;
      this.sVy += (rawVy - this.sVy) * vAlpha;
      this.sVz += (rawVz - this.sVz) * vAlpha;
      this.sVbx += (rawVbx - this.sVbx) * vAlpha;
      this.sVbz += (rawVbz - this.sVbz) * vAlpha;
      this.sVgx += (rawVgx - this.sVgx) * vAlpha;
      this.sVgy += (rawVgy - this.sVgy) * vAlpha;
      this.sVEye += (rawVEye - this.sVEye) * vAlpha;

      const kMult = config.hairStiffness;
      const dMult = Math.max(0.75, config.hairDamping);
      const clothMult = config.clothIntensity;
      const jellyMult = config.eyeJellyIntensity;
      const smileAvg = Math.max(0, Math.min(1, (out.ParamEyeLSmile + out.ParamEyeRSmile) * 0.5));

      const breeze1 = Math.sin(this.elapsed * 1.45) * 0.028 + Math.sin(this.elapsed * 2.53) * 0.009;
      const breeze2 = Math.sin(this.elapsed * 1.13 + 0.8) * 0.034 + Math.sin(this.elapsed * 1.97 + 2.1) * 0.011;

      const headGravityTilt = (-out.ParamAngleZ / 30) * 0.58 + (-out.ParamBodyAngleZ / 15) * 0.28;
      const hairImpulse = (-this.sVx * 0.011 - this.sVz * 0.016 - this.sVbz * 0.020) * 10;

      // 3-Stage Front Bangs (Root -> Mid -> Tip)
      const [hf1, hf2, hf3] = this.hairFrontChain.step(
        dt,
        headGravityTilt * 0.52 + breeze1 * 0.62,
        hairImpulse * 0.76,
        kMult,
        dMult
      );
      out.ParamHairFront = hf1;
      out.ParamHairFrontMid = hf2;
      out.ParamHairFrontTip = hf3;

      // 3-Stage Side Hair (Root -> Mid -> Tip)
      const [hs1, hs2, hs3] = this.hairSideChain.step(
        dt,
        headGravityTilt * 0.84 + breeze1,
        hairImpulse * 0.94,
        kMult,
        dMult
      );
      out.ParamHairSide1 = hs1;
      out.ParamHairSide2 = hs2;
      out.ParamHairSide3 = hs3;

      // 3-Stage Long Back Hair (Root -> Mid -> Tip)
      const [hb1, hb2, hb3] = this.hairBackChain.step(
        dt,
        headGravityTilt * 0.80 - (out.ParamAngleX / 30) * 0.20 + breeze2,
        hairImpulse * 0.86,
        kMult,
        dMult
      );
      out.ParamHairBack1 = hb1;
      out.ParamHairBack2 = hb2;
      out.ParamHairBack3 = hb3;

      // Vertical Hair Bounce Y (responds to nods, quick head snaps, and breath lift)
      const bounceImpulseY = (-this.sVy * 0.016 - Math.abs(this.sVx) * 0.004) * 10;
      const [hairBounceY] = this.hairBounceYChain.step(
        dt,
        (out.ParamBreath - 0.5) * 0.09,
        bounceImpulseY,
        kMult,
        dMult
      );
      out.ParamHairBounceY = hairBounceY;

      // 2-Stage Ahoge & Star Hairpin spring
      const happyPerk = smileAvg * 0.16;
      const ahogeImpulse = (-this.sVx * 0.013 - this.sVz * 0.020 + this.sVy * 0.014) * 10;
      const [, ahogeTip] = this.ahogeChain.step(
        dt,
        headGravityTilt * 0.55 + breeze1 * 1.15 + happyPerk,
        ahogeImpulse,
        kMult,
        dMult
      );
      out.ParamAhoge = ahogeTip;

      // Plush Cat Ears (shared bounce + independent L/R inertial stagger)
      const earImpulse = (-this.sVy * 0.018 + Math.abs(this.sVz) * 0.008) * 10 * config.earBounce;
      const earTarget = (out.ParamBreath - 0.5) * 0.10 * config.earBounce + smileAvg * 0.12;
      const [earOut] = this.catEarChain.step(dt, earTarget, earImpulse, kMult, dMult);
      out.ParamCatEarBounce = earOut;

      const earLImpulse = (-this.sVy * 0.015 - this.sVz * 0.012 - this.sVx * 0.008) * 10 * config.earBounce;
      const earRImpulse = (-this.sVy * 0.015 + this.sVz * 0.012 + this.sVx * 0.008) * 10 * config.earBounce;
      const [earL] = this.catEarLChain.step(
        dt,
        earTarget + (-out.ParamAngleZ / 30) * 0.18 * config.earBounce,
        earLImpulse,
        kMult,
        dMult
      );
      const [earR] = this.catEarRChain.step(
        dt,
        earTarget + (out.ParamAngleZ / 30) * 0.18 * config.earBounce,
        earRImpulse,
        kMult,
        dMult
      );
      out.ParamCatEarL = earL;
      out.ParamCatEarR = earR;

      // Eye Jelly 2D Liquid Wobble
      const jellyImpulseX = (-this.sVgx * 0.65 - this.sVx * 0.009 - this.sVz * 0.010) * 10 * jellyMult;
      const jellyImpulseY = (-this.sVgy * 0.65 + this.sVy * 0.010 + this.sVEye * 0.35) * 10 * jellyMult;
      const [ejX] = this.eyeJellyXChain.step(dt, 0, jellyImpulseX, 1.0, 1.0);
      const [ejY] = this.eyeJellyYChain.step(dt, 0, jellyImpulseY, 1.0, 1.0);
      out.ParamEyeJellyX = ejX;
      out.ParamEyeJellyY = ejY;

      // Outer Eyelash Tip Micro-Wiggle
      const lashImpulse = (this.sVEye * 0.42 - this.sVz * 0.010) * 9 * jellyMult;
      const [lashOut] = this.lashWiggleChain.step(dt, 0, lashImpulse, 1.0, 1.0);
      out.ParamLashWiggle = lashOut;

      // 2-Stage Pleated Skirt & Cape Cloth Sway (Upper Ruffle -> Lower Hem)
      const bodyGravityTilt = (-out.ParamBodyAngleZ / 12) * 0.72 + (-out.ParamBodyAngleX / 15) * 0.22;
      const clothImpulse = (-this.sVbx * 0.024 - this.sVbz * 0.032 - this.sVx * 0.006) * 10 * clothMult;
      const [skirtUpper, skirtLower] = this.skirtChain.step(
        dt,
        (bodyGravityTilt + breeze2 * 0.55) * clothMult,
        clothImpulse,
        kMult * 0.9,
        dMult
      );
      out.ParamSkirtSway = skirtUpper;
      out.ParamSkirtLower = skirtLower;

      // 2-Stage Fluffy Cat Tail (organic mood-responsive wag + hip turn inertia)
      this.tailPhase += dt * (2.05 + smileAvg * 1.35 + out.ParamEyeStarry * 0.65);
      const tailWagAmp = (0.28 + smileAvg * 0.22 + out.ParamEyeStarry * 0.14) * clothMult;
      const tailTarget =
        (Math.sin(this.tailPhase) * tailWagAmp +
          Math.sin(this.tailPhase * 0.47 + 1.2) * 0.08 * clothMult) +
        bodyGravityTilt * 0.48 * clothMult;
      const tailImpulse = (-this.sVbx * 0.028 - this.sVbz * 0.034) * 10 * clothMult;
      const [tailBase, tailTip] = this.tailChain.step(
        dt,
        tailTarget,
        tailImpulse,
        kMult * 0.82,
        dMult * 0.90
      );
      out.ParamTailBase = tailBase;
      out.ParamTailTip = tailTip;

      // Dedicated Earrings & Head Ribbons (head inertia + gravity plumb)
      const earringImpulse = (-this.sVx * 0.015 - this.sVz * 0.022) * 10 * clothMult;
      const [earringOut] = this.earringChain.step(
        dt,
        headGravityTilt * 0.92 + breeze1 * 0.85,
        earringImpulse,
        kMult * 0.95,
        dMult * 0.92
      );
      out.ParamEarringSway = earringOut;

      // 2-Stage Waist Charms, Straps & Sleeve Chains
      const [, ribTip] = this.ribbonChain.step(
        dt,
        (bodyGravityTilt * 0.95 + breeze1 * 0.95) * clothMult,
        clothImpulse * 1.12,
        kMult * 0.85,
        dMult * 0.95
      );
      out.ParamRibbonSway = ribTip;

      // Soft Head -> Torso Inertial Follow-Through (shoulders/chest lag softly behind head turns)
      const [bfX] = this.bodyFollowXChain.step(
        dt,
        (out.ParamAngleX / 30) * 0.65,
        this.sVx * 0.0045 * 10,
        1.0,
        1.05
      );
      const [bfZ] = this.bodyFollowZChain.step(
        dt,
        (out.ParamAngleZ / 30) * 0.60,
        this.sVz * 0.0045 * 10,
        1.0,
        1.05
      );
      out.ParamBodyFollowX = bfX;
      out.ParamBodyFollowZ = bfZ;
    }

    this.prevAngleX = out.ParamAngleX;
    this.prevAngleY = out.ParamAngleY;
    this.prevAngleZ = out.ParamAngleZ;
    this.prevBodyX = out.ParamBodyAngleX;
    this.prevBodyZ = out.ParamBodyAngleZ;
    this.prevGazeX = out.ParamEyeBallX;
    this.prevGazeY = out.ParamEyeBallY;
    this.prevEyeOpen = (out.ParamEyeLOpen + out.ParamEyeROpen) * 0.5;

    return out;
  }
}
