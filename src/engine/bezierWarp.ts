/**
 * Commercial-Grade Live2D Mathematical Deformation Primitives
 *
 * Implements the exact mathematical foundations used in Live2D Cubism & Inochi2D:
 * 1. 2D Cubic Bezier Warp Deformer (4x4 Bernstein polynomial surface FFD)
 * 2. 1D Cubic Bezier Path Deformer (for silky-smooth eyelids, lashes, brows & AIUEO lips)
 * 3. Live2D Physics3 Coupled Multi-Stage Pendulum Chain (N-node damped angular ODE)
 * 4. One-Euro Adaptive Low-Pass Filter (gold-standard jitter-free zero-lag face tracking)
 */

export interface Vec2 {
  x: number;
  y: number;
}

/** Bernstein cubic basis polynomials B_0..B_3(t) */
function bernstein3(t: number): [number, number, number, number] {
  const s = 1 - t;
  const s2 = s * s;
  const t2 = t * t;
  return [s2 * s, 3 * s2 * t, 3 * s * t2, t2 * t];
}

/**
 * Evaluates a 4x4 Cubic Bezier Warp Deformer (16 control-point delta offsets in pixels)
 * into a caller-supplied scratch buffer (zero per-vertex heap allocation).
 */
export function evalCubicWarpDeltaInto(
  u: number,
  v: number,
  gridDx: Float32Array | number[],
  gridDy: Float32Array | number[],
  out: Float32Array
): void {
  const su = 1 - u;
  const su2 = su * su;
  const u2 = u * u;
  const bu0 = su2 * su;
  const bu1 = 3 * su2 * u;
  const bu2 = 3 * su * u2;
  const bu3 = u2 * u;

  const sv = 1 - v;
  const sv2 = sv * sv;
  const v2 = v * v;
  const bv0 = sv2 * sv;
  const bv1 = 3 * sv2 * v;
  const bv2 = 3 * sv * v2;
  const bv3 = v2 * v;

  const dx0 = bu0 * gridDx[0] + bu1 * gridDx[1] + bu2 * gridDx[2] + bu3 * gridDx[3];
  const dx1 = bu0 * gridDx[4] + bu1 * gridDx[5] + bu2 * gridDx[6] + bu3 * gridDx[7];
  const dx2 = bu0 * gridDx[8] + bu1 * gridDx[9] + bu2 * gridDx[10] + bu3 * gridDx[11];
  const dx3 = bu0 * gridDx[12] + bu1 * gridDx[13] + bu2 * gridDx[14] + bu3 * gridDx[15];

  const dy0 = bu0 * gridDy[0] + bu1 * gridDy[1] + bu2 * gridDy[2] + bu3 * gridDy[3];
  const dy1 = bu0 * gridDy[4] + bu1 * gridDy[5] + bu2 * gridDy[6] + bu3 * gridDy[7];
  const dy2 = bu0 * gridDy[8] + bu1 * gridDy[9] + bu2 * gridDy[10] + bu3 * gridDy[11];
  const dy3 = bu0 * gridDy[12] + bu1 * gridDy[13] + bu2 * gridDy[14] + bu3 * gridDy[15];

  out[0] = bv0 * dx0 + bv1 * dx1 + bv2 * dx2 + bv3 * dx3;
  out[1] = bv0 * dy0 + bv1 * dy1 + bv2 * dy2 + bv3 * dy3;
}

/**
 * Evaluates a 4x4 Cubic Bezier Warp Deformer (16 control-point delta offsets in pixels)
 * at normalized local ArtMesh coordinates (u, v) in [0, 1]^2.
 *
 * V'(u, v) = V(u, v) + sum_{i=0..3} sum_{j=0..3} B_i(u) * B_j(v) * dP_{j,i}
 */
export function evalCubicWarpDelta(
  u: number,
  v: number,
  gridDx: Float32Array | number[], // length 16 (row-major 4x4: j*4 + i)
  gridDy: Float32Array | number[]  // length 16
): [number, number] {
  const bu = bernstein3(u);
  const bv = bernstein3(v);
  let dx = 0;
  let dy = 0;
  for (let j = 0; j < 4; j++) {
    const wj = bv[j];
    const row = j * 4;
    for (let i = 0; i < 4; i++) {
      const w = wj * bu[i];
      dx += w * gridDx[row + i];
      dy += w * gridDy[row + i];
    }
  }
  return [dx, dy];
}

/**
 * Evaluates a 1D Cubic Bezier curve displacement along u in [0, 1].
 * Ideal for upper/lower eyelashes, double-eyelid creases, eyebrows, and AIUEO lips.
 */
export function evalBezierPath1D(
  u: number,
  p0: number,
  p1: number,
  p2: number,
  p3: number
): number {
  const s = 1 - u;
  const s2 = s * s;
  const u2 = u * u;
  return s2 * s * p0 + 3 * s2 * u * p1 + 3 * s * u2 * p2 + u2 * u * p3;
}

/**
 * Live2D Cubism Physics3 Coupled Multi-Stage Pendulum Chain
 *
 * Models N chained segments (Node 0 = root/top, Node N-1 = tip/hem).
 * Each child segment receives inertial acceleration from its parent segment,
 * producing authentic cascading lag waves for hair strands, pleated skirts, and ribbons!
 */
export interface PendulumNodeConfig {
  length: number;       // effective segment length (longer = slower, wider arc)
  reaction: number;     // responsiveness to input/parent impulse
  damping: number;      // air resistance / convergence speed
  stiffness: number;    // gravity/restoring stiffness
  scale: number;        // output multiplier
}

interface PendulumNodeState {
  angle: number;        // current normalized deflection (-1..1)
  vel: number;          // angular velocity
  prevAngle: number;
}

export class MultiPendulumChain {
  private nodes: PendulumNodeState[];
  private configs: PendulumNodeConfig[];
  private outBuffer: number[];

  constructor(configs: PendulumNodeConfig[]) {
    this.configs = configs;
    this.nodes = configs.map(() => ({ angle: 0, vel: 0, prevAngle: 0 }));
    this.outBuffer = configs.map(() => 0);
  }

  public reset(): void {
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].angle = 0;
      this.nodes[i].vel = 0;
      this.nodes[i].prevAngle = 0;
      this.outBuffer[i] = 0;
    }
  }

  /**
   * Advances the coupled N-stage pendulum chain by dt seconds.
   * @param dt timestep (seconds)
   * @param targetAngle static gravity target (e.g. from head roll / body tilt)
   * @param rootImpulse dynamic inertial acceleration impulse from head/body velocity
   * @param stiffnessMult global stiffness multiplier from Studio Physics panel
   * @param dampingMult global damping multiplier from Studio Physics panel
   * @returns array of normalized deflections [-1..1] for each stage (root -> tip)
   */
  public step(
    dt: number,
    targetAngle: number,
    rootImpulse: number,
    stiffnessMult = 1,
    dampingMult = 1
  ): number[] {
    const clampedDt = Math.min(Math.max(dt, 0.0005), 0.05);
    const substeps = Math.max(1, Math.min(8, Math.ceil(clampedDt * 120)));
    const h = clampedDt / substeps;

    // Soft-limit impulse so sudden cursor snaps or slider jumps never explode the ODE
    const safeRootImpulse = 22 * Math.tanh(rootImpulse / 22);
    const safeStiff = Math.max(0.25, Math.min(2.2, stiffnessMult));
    const safeDamp = Math.max(0.45, Math.min(2.5, dampingMult));

    for (let s = 0; s < substeps; s++) {
      let parentAccel = safeRootImpulse;
      let parentAngle = targetAngle;

      for (let i = 0; i < this.nodes.length; i++) {
        const cfg = this.configs[i];
        const st = this.nodes[i];
        st.prevAngle = st.angle;

        const k = (cfg.stiffness * safeStiff) / Math.max(0.45, cfg.length);
        // Ensure minimum critical damping floor so chains never oscillate wildly
        const c = Math.max(cfg.damping * safeDamp, 1.05 * Math.sqrt(k) * 0.58);
        const force = (parentAngle - st.angle) * k + parentAccel * cfg.reaction;

        st.vel += force * h;
        st.vel *= Math.exp(-c * h);
        // Velocity cap to guarantee zero frame-to-frame teleporting
        if (st.vel > 8.5) st.vel = 8.5;
        else if (st.vel < -8.5) st.vel = -8.5;

        st.angle += st.vel * h;

        // Smooth asymptotic soft boundary (no harsh velocity-reversing bounce wall!)
        if (Math.abs(st.angle) > 1.15) {
          const sign = st.angle > 0 ? 1 : -1;
          st.angle = sign * (1.15 + 0.15 * Math.tanh((Math.abs(st.angle) - 1.15) / 0.15));
          if (st.vel * sign > 0) st.vel *= 0.45;
        }

        const segVel = (st.angle - st.prevAngle) / h;
        parentAccel = 14 * Math.tanh((parentAccel * 0.40 + segVel * 0.72) / 14);
        parentAngle = st.angle * 0.85 + targetAngle * 0.15;
      }
    }

    return this.getOutputs();
  }

  public getOutputs(): number[] {
    for (let i = 0; i < this.nodes.length; i++) {
      this.outBuffer[i] = 1.15 * Math.tanh((this.nodes[i].angle * this.configs[i].scale) / 1.15);
    }
    return this.outBuffer;
  }
}

/**
 * One-Euro Adaptive Low-Pass Filter (Casiez et al., CHI 2012)
 * Standard in pro VTuber face-tracking pipelines (VSeeFace / VBridger / Kalidokit):
 * eliminates micro-jitter when holding still while maintaining crisp zero-lag response on fast motion.
 */
export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;

  constructor(minCutoff = 1.6, beta = 0.06, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(0.001, dt));
  }

  public setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  public filter(x: number, dt: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(0.001, dt);
    const ad = this.alpha(this.dCutoff, dt);
    const dxHat = ad * dx + (1 - ad) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}
