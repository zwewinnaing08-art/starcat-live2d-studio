import type { Live2DPartMeta, ParamValues, RenderOptions, RigManifest } from '../types/live2d';
import { evalBezierPath1D, evalCubicWarpDeltaInto } from './bezierWarp';

interface PartRenderState {
  opacity: number;
  ledGlow: number;
  cheekBlush: number;
  sparkleBoost: number;
  lidShadow: number;
}

interface LoadedPart {
  meta: Live2DPartMeta;
  texture: WebGLTexture;
  vertexBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  wireIndexBuffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  wireVao: WebGLVertexArrayObject;
  indexCount: number;
  wireIndexCount: number;
  basePositions: Float32Array;
  deformedPositions: Float32Array;
  uvs: Float32Array;
  state: PartRenderState;
}

interface FrameKinematics {
  W: number;
  H: number;
  ax: number;
  ay: number;
  azRad: number;
  bx: number;
  by: number;
  bzRad: number;
  breath: number;
  bfX: number;
  bfZ: number;
  bodyPivotX: number;
  bodyPivotY: number;
  neckBase0X: number;
  neckBase0Y: number;
  neckCollarY: number;
  headBase0X: number;
  headBase0Y: number;
  liveNeckBaseX: number;
  liveNeckBaseY: number;
  liveBodyRollAtNeck: number;
  neckRoll: number;
  neckFollowX: number;
  liveHeadPivotX: number;
  liveHeadPivotY: number;
  totalHeadRoll: number;
  cosHeadRoll: number;
  sinHeadRoll: number;
  liveShRX: number;
  liveShRY: number;
  shRRoll: number;
  liveShLX: number;
  liveShLY: number;
  shLRoll: number;
  openL: number;
  openR: number;
  lowerLidL: number;
  lowerLidR: number;
  smileL: number;
  smileR: number;
  starry: number;
  closedFactorL: number;
  closedFactorR: number;
  mouthOpen: number;
  mouthForm: number;
  mouthCornerL: number;
  mouthCornerR: number;
  mouthFunnel: number;
  mouthPucker: number;
  mouthX: number;
  cheekPuff: number;
  poutBlend: number;
  openAlpha: number;
  mouthScaleX: number;
  mouthScaleY: number;
  mouthShiftX: number;
  sharedEyeLCx: number;
  sharedEyeLCy: number;
  sharedEyeRCx: number;
  sharedEyeRCy: number;
}

const ARM_R_SH_X = 338;
const ARM_R_SH_Y = 355;
const ARM_R_EL_X = 286;
const ARM_R_EL_Y = 466;
const ARM_L_SH_X = 494;
const ARM_L_SH_Y = 355;
const ARM_L_EL_X = 546;
const ARM_L_EL_Y = 466;

const OVER_BANGS_LAYERS: ReadonlyArray<readonly [string, number]> = [
  ['brow_R', 0.65],
  ['brow_L', 0.65],
  ['eye_R_lashes_upper', 0.72],
  ['eye_L_lashes_upper', 0.72],
  ['eye_R_closed', 0.72],
  ['eye_L_closed', 0.72],
];

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;
uniform vec2 u_offsetPx;

out vec2 v_uv;

void main() {
  v_uv = a_uv;
  float modelAspect = u_canvasSize.x / u_canvasSize.y;
  float viewAspect = u_viewportSize.x / u_viewportSize.y;

  float scaleX = 1.0;
  float scaleY = 1.0;
  if (viewAspect > modelAspect) {
    scaleX = modelAspect / viewAspect;
  } else {
    scaleY = viewAspect / modelAspect;
  }

  vec2 norm = ((a_pos + u_offsetPx) / u_canvasSize) * 2.0 - 1.0;
  norm.y = -norm.y;

  vec2 fitted = vec2(norm.x * scaleX, norm.y * scaleY) * u_zoom + u_pan;
  gl_Position = vec4(fitted, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform sampler2D u_tex;
uniform float u_opacity;
uniform float u_alphaCutoff;
uniform float u_ledGlow;
uniform float u_cheekBlush;
uniform float u_sparkleBoost;
uniform float u_lidShadow;
uniform int u_mode; // 0 = normal, 1 = wireframe, 2 = stencil-mask, 3 = cast-shadow

out vec4 outColor;

void main() {
  if (u_mode == 1) {
    outColor = vec4(0.32, 0.78, 1.0, 0.44);
    return;
  }

  vec4 c = texture(u_tex, v_uv);
  if (u_mode == 2) {
    if (c.a < u_alphaCutoff) discard;
    outColor = vec4(1.0);
    return;
  }

  if (c.a <= 0.002) discard;

  // Dynamic anime bangs cast shadow (soft cool-violet skin tint)
  if (u_mode == 3) {
    float sa = c.a * u_opacity;
    vec3 shadowCol = vec3(0.24, 0.19, 0.42);
    outColor = vec4(shadowCol * sa, sa);
    return;
  }

  // Iridescent star crystal / gold ornament prismatic shimmer glow
  if (u_ledGlow > 0.001) {
    float brightMask = smoothstep(0.55, 0.96, max(c.r, max(c.g, c.b)));
    float warmGold = smoothstep(0.52, 0.90, c.r) * smoothstep(0.42, 0.85, c.g);
    c.rgb += vec3(0.22, 0.16, 0.34) * brightMask * u_ledGlow * 0.40;
    c.rgb += vec3(0.26, 0.20, 0.08) * warmGold * u_ledGlow * 0.32;
    c.rgb = min(c.rgb, vec3(1.0));
  }

  // Glossy Eye Jelly & Starry specular boost
  if (u_sparkleBoost > 0.001) {
    c.rgb = min(vec3(1.0), c.rgb * (1.0 + u_sparkleBoost * 0.28));
  }

  // Dynamic upper-eyelid shadow band on iris/sclera during half-blink or downward gaze
  if (u_lidShadow > 0.001) {
    float topBand = smoothstep(0.58, 0.12, v_uv.y);
    vec3 lidTint = c.rgb * vec3(0.76, 0.72, 0.86);
    c.rgb = mix(c.rgb, lidTint, clamp(topBand * u_lidShadow * 0.42, 0.0, 0.42));
  }

  // Dynamic rosy cheek blush calibrated to full-body anime face_base cheeks
  if (u_cheekBlush > 0.001) {
    vec2 leftCheek = vec2(0.27, 0.71);
    vec2 rightCheek = vec2(0.73, 0.71);
    float dL = length((v_uv - leftCheek) * vec2(1.15, 1.65));
    float dR = length((v_uv - rightCheek) * vec2(1.15, 1.65));
    float blush = (smoothstep(0.20, 0.02, dL) + smoothstep(0.20, 0.02, dR)) * u_cheekBlush * 0.36;
    c.rgb = mix(c.rgb, vec3(1.0, 0.45, 0.58), clamp(blush, 0.0, 0.42));
  }

  float finalA = c.a * u_opacity;
  outColor = vec4(c.rgb * finalA, finalA);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error(`Failed to load ${url}: ${String(e)}`));
    img.src = url;
  });
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private manifest: RigManifest | null = null;
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private disposed = false;

  // Pre-allocated zero-GC scratch registers
  private warpDx = new Float32Array(16);
  private warpDy = new Float32Array(16);
  private tmpWarp = new Float32Array(2);
  private outX = 0;
  private outY = 0;
  private fk: FrameKinematics = {
    W: 832,
    H: 1248,
    ax: 0,
    ay: 0,
    azRad: 0,
    bx: 0,
    by: 0,
    bzRad: 0,
    breath: 0.5,
    bfX: 0,
    bfZ: 0,
    bodyPivotX: 416,
    bodyPivotY: 1179,
    neckBase0X: 416,
    neckBase0Y: 328,
    neckCollarY: 340,
    headBase0X: 416,
    headBase0Y: 280,
    liveNeckBaseX: 416,
    liveNeckBaseY: 328,
    liveBodyRollAtNeck: 0,
    neckRoll: 0,
    neckFollowX: 0,
    liveHeadPivotX: 416,
    liveHeadPivotY: 280,
    totalHeadRoll: 0,
    cosHeadRoll: 1,
    sinHeadRoll: 0,
    liveShRX: ARM_R_SH_X,
    liveShRY: ARM_R_SH_Y,
    shRRoll: 0,
    liveShLX: ARM_L_SH_X,
    liveShLY: ARM_L_SH_Y,
    shLRoll: 0,
    openL: 1,
    openR: 1,
    lowerLidL: 0,
    lowerLidR: 0,
    smileL: 0,
    smileR: 0,
    starry: 0,
    closedFactorL: 0,
    closedFactorR: 0,
    mouthOpen: 0,
    mouthForm: 0.25,
    mouthCornerL: 0,
    mouthCornerR: 0,
    mouthFunnel: 0,
    mouthPucker: 0,
    mouthX: 0,
    cheekPuff: 0,
    poutBlend: 0,
    openAlpha: 0,
    mouthScaleX: 1,
    mouthScaleY: 0.3,
    mouthShiftX: 0,
    sharedEyeLCx: 448,
    sharedEyeLCy: 238.8,
    sharedEyeRCx: 384,
    sharedEyeRCy: 238.8,
  };

  private uCanvasSize: WebGLUniformLocation | null = null;
  private uViewportSize: WebGLUniformLocation | null = null;
  private uZoom: WebGLUniformLocation | null = null;
  private uPan: WebGLUniformLocation | null = null;
  private uOffsetPx: WebGLUniformLocation | null = null;
  private uTex: WebGLUniformLocation | null = null;
  private uOpacity: WebGLUniformLocation | null = null;
  private uAlphaCutoff: WebGLUniformLocation | null = null;
  private uLedGlow: WebGLUniformLocation | null = null;
  private uCheekBlush: WebGLUniformLocation | null = null;
  private uSparkleBoost: WebGLUniformLocation | null = null;
  private uLidShadow: WebGLUniformLocation | null = null;
  private uMode: WebGLUniformLocation | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 is not supported in this browser.');
    this.gl = gl;
    this.program = createProgram(gl);

    this.uCanvasSize = gl.getUniformLocation(this.program, 'u_canvasSize');
    this.uViewportSize = gl.getUniformLocation(this.program, 'u_viewportSize');
    this.uZoom = gl.getUniformLocation(this.program, 'u_zoom');
    this.uPan = gl.getUniformLocation(this.program, 'u_pan');
    this.uOffsetPx = gl.getUniformLocation(this.program, 'u_offsetPx');
    this.uTex = gl.getUniformLocation(this.program, 'u_tex');
    this.uOpacity = gl.getUniformLocation(this.program, 'u_opacity');
    this.uAlphaCutoff = gl.getUniformLocation(this.program, 'u_alphaCutoff');
    this.uLedGlow = gl.getUniformLocation(this.program, 'u_ledGlow');
    this.uCheekBlush = gl.getUniformLocation(this.program, 'u_cheekBlush');
    this.uSparkleBoost = gl.getUniformLocation(this.program, 'u_sparkleBoost');
    this.uLidShadow = gl.getUniformLocation(this.program, 'u_lidShadow');
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
  }

  public async loadRig(manifest: RigManifest): Promise<void> {
    const gl = this.gl;
    for (const old of this.parts) {
      gl.deleteVertexArray(old.vao);
      gl.deleteVertexArray(old.wireVao);
      gl.deleteTexture(old.texture);
      gl.deleteBuffer(old.vertexBuffer);
      gl.deleteBuffer(old.uvBuffer);
      gl.deleteBuffer(old.indexBuffer);
      gl.deleteBuffer(old.wireIndexBuffer);
    }
    this.manifest = manifest;
    this.parts = [];
    this.partMap.clear();

    const sorted = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
    const images = await Promise.all(sorted.map((p) => loadImage(p.src)));
    if (this.disposed) return;

    const anisoExt =
      gl.getExtension('EXT_texture_filter_anisotropic') ||
      gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    const maxAniso = anisoExt
      ? Math.min(8, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4)
      : 0;

    for (let i = 0; i < sorted.length; i++) {
      const meta = sorted[i];
      const img = images[i];

      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (anisoExt && maxAniso > 1) {
        gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
      }
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);

      const cols = Math.max(2, meta.meshCols);
      const rows = Math.max(2, meta.meshRows);
      const vertCount = (cols + 1) * (rows + 1);
      const basePositions = new Float32Array(vertCount * 2);
      const deformedPositions = new Float32Array(vertCount * 2);
      const uvs = new Float32Array(vertCount * 2);

      let vi = 0;
      for (let r = 0; r <= rows; r++) {
        const v = r / rows;
        const py = meta.bounds.y + v * meta.bounds.h;
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          const px = meta.bounds.x + u * meta.bounds.w;
          basePositions[vi] = px;
          basePositions[vi + 1] = py;
          deformedPositions[vi] = px;
          deformedPositions[vi + 1] = py;
          uvs[vi] = u;
          uvs[vi + 1] = v;
          vi += 2;
        }
      }

      const indices: number[] = [];
      const wireIndices: number[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const tl = r * (cols + 1) + c;
          const tr = tl + 1;
          const bl = tl + (cols + 1);
          const br = bl + 1;
          indices.push(tl, bl, tr, tr, bl, br);
          wireIndices.push(tl, tr, tr, br, br, bl, bl, tl, tl, br);
        }
      }

      const vertexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, deformedPositions, gl.DYNAMIC_DRAW);

      const uvBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

      const indexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

      const wireIndexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(wireIndices), gl.STATIC_DRAW);

      // Build dedicated WebGL2 VAOs (triangles + wireframe) so draw calls never re-configure attrib pointers
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);

      const wireVao = gl.createVertexArray()!;
      gl.bindVertexArray(wireVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);

      gl.bindVertexArray(null);

      const loaded: LoadedPart = {
        meta: { ...meta },
        texture: tex,
        vertexBuffer,
        uvBuffer,
        indexBuffer,
        wireIndexBuffer,
        vao,
        wireVao,
        indexCount: indices.length,
        wireIndexCount: wireIndices.length,
        basePositions,
        deformedPositions,
        uvs,
        state: { opacity: meta.opacity, ledGlow: 0, cheekBlush: 0, sparkleBoost: 0, lidShadow: 0 },
      };
      this.parts.push(loaded);
      this.partMap.set(meta.id, loaded);
    }
  }

  public updatePartState(partStates: Record<string, { visible: boolean; opacity: number }>): void {
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      const st = partStates[p.meta.id];
      if (st) {
        p.meta.visible = st.visible;
        p.meta.opacity = st.opacity;
      }
    }
  }

  // Zero-allocation 2D rotation writing directly into (this.outX, this.outY)
  private rot2D(x: number, y: number, px: number, py: number, rad: number): void {
    const dx = x - px;
    const dy = y - py;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    this.outX = px + dx * c - dy * s;
    this.outY = py + dx * s + dy * c;
  }

  /**
   * Segmented Full-Body Forward Kinematics (feet planted -> legs/hips -> waist -> ribcage -> shoulders).
   * Incorporates organic breathing ribcage lift and soft inertial head->torso follow-through (bfX, bfZ).
   * Writes result into (this.outX, this.outY) with zero heap allocations.
   */
  private evalBodyPointInto(
    xIn: number,
    yIn: number,
    depthParallax: number,
    applyBreathLift: boolean
  ): void {
    const fk = this.fk;
    const uw = Math.max(
      0,
      Math.min(1.06, (fk.bodyPivotY - yIn) / Math.max(200, fk.bodyPivotY - fk.headBase0Y))
    );
    // Segmented spine curve: ankles/feet stay planted, hips shift softly, ribcage/shoulders carry upper follow
    const swayW = Math.pow(uw, 1.38);
    const upperSpineW = smoothstep(0.44, 0.96, uw);
    const breathW = Math.max(0, Math.min(1, (fk.H * 0.58 - yIn) / (fk.H * 0.34)));
    // Soft shoulder/chest lag from head motion (ParamBodyFollowX / Z)
    const chestFollowX = fk.bfX * 5.2 * upperSpineW;
    const chestFollowRoll = fk.bfZ * 0.042 * upperSpineW;

    let nx = xIn + (fk.bx * 18.0 * swayW + chestFollowX) * depthParallax;
    let ny =
      yIn -
      fk.by * 8.5 * swayW * depthParallax -
      (applyBreathLift ? fk.breath * 5.6 * breathW : 0);

    // Subtle 2.5D torso cylindrical foreshortening on body yaw
    const relX = nx - fk.bodyPivotX;
    const bodyYawCombined = fk.bx + fk.bfX * 0.18;
    nx = fk.bodyPivotX + relX * (1 - Math.abs(bodyYawCombined) * 0.052 * swayW);

    const rollTheta = fk.bzRad * 0.44 * swayW + chestFollowRoll;
    this.rot2D(nx, ny, fk.bodyPivotX, fk.bodyPivotY, rollTheta);
  }

  private getBodyRollAtY(yIn: number): number {
    const fk = this.fk;
    const uw = Math.max(
      0,
      Math.min(1.06, (fk.bodyPivotY - yIn) / Math.max(200, fk.bodyPivotY - fk.headBase0Y))
    );
    const swayW = Math.pow(uw, 1.38);
    const upperSpineW = smoothstep(0.44, 0.96, uw);
    return fk.bzRad * 0.44 * swayW + fk.bfZ * 0.042 * upperSpineW;
  }

  /**
   * True 2.5D Head Projection anchored strictly to (liveHeadPivotX, liveHeadPivotY):
   *  - Back-to-front parallax (depthParallaxX / depthParallaxY)
   *  - Asymmetric cylindrical foreshortening (far side compresses ~14-17%, near side stays fuller ~+2.5%)
   *  - Cranial pitch curvature (horizontal features wrap naturally around the 3D head dome on Y pitch)
   *  - Multi-axis XY diagonal keystone coupling (ax * ay)
   * Writes result into (this.outX, this.outY) with zero allocations.
   */
  private applyHead25DInto(
    x: number,
    y: number,
    depthParallaxX: number,
    depthParallaxY: number,
    perspScale = 0.052
  ): void {
    const fk = this.fk;
    const ax = fk.ax;
    const ay = fk.ay;

    const dx0 = x - fk.headBase0X;
    const dy0 = y - fk.headBase0Y;

    // 1. Cylindrical/spherical asymmetric horizontal foreshortening:
    //    When turning right (ax > 0), canvas-right (dx0 > 0) is the FAR receding side -> compresses more;
    //    canvas-left (dx0 < 0) is the NEAR approaching side -> opens slightly fuller.
    const sideNorm = Math.max(-1.4, Math.min(1.4, dx0 / 82.0));
    const farSide = Math.max(0, sideNorm * ax);
    const nearSide = Math.max(0, -sideNorm * ax);
    const asymScaleX =
      1.0 -
      Math.abs(ax) * perspScale -
      farSide * 0.135 * Math.max(0.25, Math.abs(depthParallaxX)) +
      nearSide * 0.028 * Math.max(0.25, Math.abs(depthParallaxX));

    // 2. Vertical pitch dome foreshortening (forehead compresses slightly looking up; lower face compresses looking down)
    const vertNorm = Math.max(-1.4, Math.min(1.4, dy0 / 95.0));
    const pitchScaleY = 1.0 - Math.abs(ay) * 0.036 - Math.max(0, -vertNorm * ay) * 0.045;

    let rx = dx0 * asymScaleX + ax * 13.0 * depthParallaxX;
    let ry = dy0 * pitchScaleY - ay * 9.0 * depthParallaxY;

    // 3. Spherical brow/eye arc wrap on pitch Y + XY diagonal keystone coupling
    const r2 = (rx / 118.0) * (rx / 118.0);
    ry += r2 * ay * 3.4 * depthParallaxX;
    // Subtle XY diagonal perspective keystone so combined turns read as genuine 3D rotation
    rx += (dy0 / 100.0) * ax * ay * 3.8 * depthParallaxX;
    ry += (dx0 / 105.0) * ax * ay * 2.4 * depthParallaxX;

    // 4. Head roll around liveHeadPivot
    const rotX = rx * fk.cosHeadRoll - ry * fk.sinHeadRoll;
    const rotY = rx * fk.sinHeadRoll + ry * fk.cosHeadRoll;
    this.outX = fk.liveHeadPivotX + rotX;
    this.outY = fk.liveHeadPivotY + rotY;
  }

  /** 3-tier anatomical neck deformation connecting collar seamlessly to liveHeadPivot (0.00px gap). */
  private applyNeckDeformInto(xIn: number, yIn: number): void {
    const fk = this.fk;
    const neckSpan = Math.max(24, fk.neckCollarY - fk.headBase0Y);
    const neckT = Math.max(0, Math.min(1.4, (fk.neckCollarY - yIn) / neckSpan));
    if (neckT <= 0.0001) {
      this.evalBodyPointInto(xIn, yIn, 1.0, true);
      return;
    }
    const clampedT = Math.min(1, neckT);
    const smoothW = clampedT * clampedT * (3 - 2 * clampedT);
    const overTab = Math.max(0, neckT - 1);

    let lx = xIn - fk.neckBase0X;
    let ly = yIn - fk.neckBase0Y;
    const tabTaper = 1 - overTab * (0.14 + Math.abs(fk.ax) * 0.16);
    lx *= tabTaper;
    ly *= 1 + fk.ay * 0.14 * clampedT;
    lx += fk.neckFollowX * smoothW;

    const localBend = fk.neckRoll * smoothW + fk.azRad * 0.36 * overTab;
    const c1 = Math.cos(localBend);
    const s1 = Math.sin(localBend);
    const bxLocal = lx * c1 - ly * s1;
    const byLocal = lx * s1 + ly * c1;

    const c2 = Math.cos(fk.liveBodyRollAtNeck);
    const s2 = Math.sin(fk.liveBodyRollAtNeck);
    this.outX = fk.liveNeckBaseX + bxLocal * c2 - byLocal * s2;
    this.outY = fk.liveNeckBaseY + bxLocal * s2 + byLocal * c2;
  }

  /** Shared Articulated Arm FK (Shoulder -> Elbow -> Sleeve Cuff -> Chain). */
  private evalArmTransformInto(
    xIn: number,
    yIn: number,
    p: ParamValues,
    isLeft: boolean,
    applyElbow: boolean,
    vNorm: number
  ): void {
    const fk = this.fk;
    const shX = isLeft ? ARM_L_SH_X : ARM_R_SH_X;
    const shY = isLeft ? ARM_L_SH_Y : ARM_R_SH_Y;
    const elX = isLeft ? ARM_L_EL_X : ARM_R_EL_X;
    const elY = isLeft ? ARM_L_EL_Y : ARM_R_EL_Y;
    const liveShX = isLeft ? fk.liveShLX : fk.liveShRX;
    const liveShY = isLeft ? fk.liveShLY : fk.liveShRY;
    const shRoll = isLeft ? fk.shLRoll : fk.shRRoll;

    const armParam = isLeft ? p.ParamArmL : p.ParamArmR;
    // Slight phase-offset breathing shoulder swing + inertial torso follow coupling
    const breathSwing = (fk.breath - 0.45) * 0.044 * (isLeft ? -1 : 1);
    const physicsSwing =
      p.ParamSkirtSway * 0.036 + fk.bzRad * 0.16 + fk.bfZ * 0.045;
    const manualSwing = armParam * 0.32 * (isLeft ? -1 : 1);
    const upperRot = breathSwing + physicsSwing + manualSwing;

    let x = xIn;
    let y = yIn;
    if (applyElbow) {
      const elbowRot = p.ParamRibbonSway * 0.068 + armParam * 0.12 * (isLeft ? -1 : 1);
      const cuffWeight = Math.pow(vNorm, 1.55);
      x += p.ParamRibbonSway * 5.2 * cuffWeight;
      this.rot2D(x, y, elX, elY, elbowRot);
      x = this.outX;
      y = this.outY;
    }

    this.rot2D(x, y, shX, shY, upperRot);
    const dx = this.outX - shX;
    const dy = this.outY - shY;
    const c = Math.cos(shRoll);
    const s = Math.sin(shRoll);
    this.outX = liveShX + dx * c - dy * s;
    this.outY = liveShY + dx * s + dy * c;
  }

  /** Computes all frame-level FK & parameter caches ONCE per frame (zero per-part recomputation). */
  private prepareFrameKinematics(p: ParamValues, manifest: RigManifest): void {
    const fk = this.fk;
    const W = manifest.canvasWidth;
    const H = manifest.canvasHeight;

    fk.W = W;
    fk.H = H;
    fk.ax = p.ParamAngleX / 30;
    fk.ay = p.ParamAngleY / 30;
    fk.azRad = (p.ParamAngleZ * Math.PI) / 180;
    fk.bx = p.ParamBodyAngleX / 15;
    fk.by = p.ParamBodyAngleY / 10;
    fk.bzRad = (p.ParamBodyAngleZ * Math.PI) / 180;
    fk.breath = p.ParamBreath;
    fk.bfX = p.ParamBodyFollowX ?? 0;
    fk.bfZ = p.ParamBodyFollowZ ?? 0;

    fk.bodyPivotX = W * 0.5;
    fk.bodyPivotY = H * 0.945;
    fk.neckBase0X = manifest.neckPivot[0] * W;
    fk.neckBase0Y = manifest.neckPivot[1] * H;
    fk.neckCollarY = fk.neckBase0Y + 12;
    fk.headBase0X = manifest.headPivot[0] * W;
    fk.headBase0Y = manifest.headPivot[1] * H;

    this.evalBodyPointInto(fk.neckBase0X, fk.neckBase0Y, 1.0, true);
    fk.liveNeckBaseX = this.outX;
    fk.liveNeckBaseY = this.outY;
    fk.liveBodyRollAtNeck = this.getBodyRollAtY(fk.neckBase0Y);

    // Two-tier Neck -> Head FK (0.00px detachment)
    fk.neckRoll = fk.azRad * 0.30;
    fk.neckFollowX = fk.ax * 4.8;
    const neckLenScale = 1 + fk.ay * 0.12;
    const neckVecX = fk.headBase0X - fk.neckBase0X + fk.neckFollowX;
    const neckVecY = (fk.headBase0Y - fk.neckBase0Y) * neckLenScale;
    this.rot2D(
      fk.liveNeckBaseX + neckVecX,
      fk.liveNeckBaseY + neckVecY,
      fk.liveNeckBaseX,
      fk.liveNeckBaseY,
      fk.liveBodyRollAtNeck + fk.neckRoll
    );
    fk.liveHeadPivotX = this.outX;
    fk.liveHeadPivotY = this.outY;
    fk.totalHeadRoll = fk.liveBodyRollAtNeck + fk.azRad * 0.78;
    fk.cosHeadRoll = Math.cos(fk.totalHeadRoll);
    fk.sinHeadRoll = Math.sin(fk.totalHeadRoll);

    // Cache live shoulder anchors once per frame
    this.evalBodyPointInto(ARM_R_SH_X, ARM_R_SH_Y, 1.0, true);
    fk.liveShRX = this.outX;
    fk.liveShRY = this.outY;
    fk.shRRoll = this.getBodyRollAtY(ARM_R_SH_Y);

    this.evalBodyPointInto(ARM_L_SH_X, ARM_L_SH_Y, 1.0, true);
    fk.liveShLX = this.outX;
    fk.liveShLY = this.outY;
    fk.shLRoll = this.getBodyRollAtY(ARM_L_SH_Y);

    // Facial & expression parameters
    fk.openL = Math.max(0, Math.min(1.25, p.ParamEyeLOpen));
    fk.openR = Math.max(0, Math.min(1.25, p.ParamEyeROpen));
    fk.lowerLidL = Math.max(-1, Math.min(1, p.ParamEyeLLowerLid ?? 0));
    fk.lowerLidR = Math.max(-1, Math.min(1, p.ParamEyeRLowerLid ?? 0));
    fk.smileL = Math.max(0, Math.min(1, p.ParamEyeLSmile));
    fk.smileR = Math.max(0, Math.min(1, p.ParamEyeRSmile));
    fk.starry = Math.max(0, Math.min(1, p.ParamEyeStarry));

    // Tight smoothstep for crisp zero-ghosting blink switch
    fk.closedFactorL = Math.max(
      smoothstep(0.11, 0.04, fk.openL),
      fk.smileL > 0.78 && fk.openL < 0.22 ? smoothstep(0.22, 0.10, fk.openL) : 0
    );
    fk.closedFactorR = Math.max(
      smoothstep(0.11, 0.04, fk.openR),
      fk.smileR > 0.78 && fk.openR < 0.22 ? smoothstep(0.22, 0.10, fk.openR) : 0
    );

    fk.mouthOpen = Math.max(0, Math.min(1, p.ParamMouthOpenY));
    fk.mouthForm = Math.max(-1, Math.min(1, p.ParamMouthForm));
    fk.mouthCornerL = Math.max(-1, Math.min(1, p.ParamMouthCornerL ?? 0));
    fk.mouthCornerR = Math.max(-1, Math.min(1, p.ParamMouthCornerR ?? 0));
    fk.mouthFunnel = Math.max(0, Math.min(1, p.ParamMouthFunnel));
    fk.mouthPucker = Math.max(0, Math.min(1, p.ParamMouthPucker));
    fk.mouthX = Math.max(-1, Math.min(1, p.ParamMouthX));
    fk.cheekPuff = Math.max(0, Math.min(1, p.ParamCheekPuff));

    // 3-Mode Mouth Crossfade (Closed / Open AIUEO / Rounded U-O Pout)
    fk.poutBlend = Math.max(
      0,
      Math.min(1, Math.max((fk.mouthPucker - 0.28) * 2.2, (fk.mouthFunnel - 0.38) * 2.1))
    );
    fk.openAlpha = Math.max(0, Math.min(1, (fk.mouthOpen - 0.06) * 6.5));

    // Sharper AIUEO silhouette separation:
    //   I: wide stretched (mouthForm=1, low mouthOpen -> scaleX ~1.26, scaleY ~0.34)
    //   E: medium-wide (mouthForm=0.68, mouthOpen=0.58 -> scaleX ~1.10, scaleY ~0.68)
    //   A: tall relaxed open (mouthOpen=0.96 -> scaleX ~0.95, scaleY ~1.14)
    const iStretch = Math.max(0, fk.mouthForm) * (1 - fk.mouthOpen * 0.55) * 0.22;
    const cornerAvg = (fk.mouthCornerL + fk.mouthCornerR) * 0.5;
    fk.mouthScaleX =
      0.86 +
      fk.mouthForm * 0.24 +
      iStretch +
      cornerAvg * 0.10 -
      fk.mouthFunnel * 0.32 -
      fk.mouthPucker * 0.38;
    fk.mouthScaleY =
      0.22 + fk.mouthOpen * 0.94 + fk.mouthFunnel * 0.24 - fk.mouthPucker * 0.16;
    fk.mouthShiftX = fk.mouthX * 4.5 + (fk.mouthCornerL - fk.mouthCornerR) * 1.1;

    fk.sharedEyeLCx = manifest.eyeLCenter[0] * W;
    fk.sharedEyeLCy = manifest.eyeLCenter[1] * H;
    fk.sharedEyeRCx = manifest.eyeRCenter[0] * W;
    fk.sharedEyeRCy = manifest.eyeRCenter[1] * H;
  }

  private deformPart(part: LoadedPart, p: ParamValues, timeSec: number): void {
    const fk = this.fk;
    const W = fk.W;
    const H = fk.H;
    const id = part.meta.id;
    const ax = fk.ax;
    const ay = fk.ay;
    const breath = fk.breath;

    const base = part.basePositions;
    const dst = part.deformedPositions;
    const uvs = part.uvs;
    const b = part.meta.bounds;

    let opacity = part.meta.opacity;
    let ledGlow = 0;
    let cheekBlush = 0;
    let sparkleBoost = 0;
    let lidShadow = 0;

    const openL = fk.openL;
    const openR = fk.openR;
    const lowerLidL = fk.lowerLidL;
    const lowerLidR = fk.lowerLidR;
    const smileL = fk.smileL;
    const smileR = fk.smileR;
    const starry = fk.starry;
    const closedFactorL = fk.closedFactorL;
    const closedFactorR = fk.closedFactorR;
    const mouthOpen = fk.mouthOpen;
    const mouthForm = fk.mouthForm;
    const mouthCornerL = fk.mouthCornerL;
    const mouthCornerR = fk.mouthCornerR;
    const mouthFunnel = fk.mouthFunnel;
    const mouthPucker = fk.mouthPucker;
    const mouthX = fk.mouthX;
    const cheekPuff = fk.cheekPuff;

    if (id === 'eye_L_closed') opacity *= closedFactorL;
    if (id === 'eye_R_closed') opacity *= closedFactorR;
    if (
      id === 'eye_L_sclera' ||
      id === 'eye_L_iris' ||
      id === 'eye_L_highlight_main' ||
      id === 'eye_L_highlight_sub' ||
      id === 'eye_L_lashes_upper' ||
      id === 'eye_L_lashes_lower'
    ) {
      opacity *= Math.max(0, 1 - closedFactorL);
    }
    if (
      id === 'eye_R_sclera' ||
      id === 'eye_R_iris' ||
      id === 'eye_R_highlight_main' ||
      id === 'eye_R_highlight_sub' ||
      id === 'eye_R_lashes_upper' ||
      id === 'eye_R_lashes_lower'
    ) {
      opacity *= Math.max(0, 1 - closedFactorR);
    }
    if (id === 'eye_L_starry') opacity *= starry * Math.max(0, 1 - closedFactorL * 1.2);
    if (id === 'eye_R_starry') opacity *= starry * Math.max(0, 1 - closedFactorR * 1.2);
    if (id === 'eye_L_crease') opacity *= Math.max(0.14, 1 - closedFactorL * 0.86);
    if (id === 'eye_R_crease') opacity *= Math.max(0.14, 1 - closedFactorR * 0.86);

    // Dynamic upper-eyelid shadow on iris/sclera during half-blink or looking down
    const gazeDownShadow = Math.max(0, -p.ParamEyeBallY) * 0.35;
    if (id === 'eye_L_iris' || id === 'eye_L_sclera') {
      lidShadow = Math.min(1, Math.max(0, 1 - openL) * 1.15 + gazeDownShadow);
    } else if (id === 'eye_R_iris' || id === 'eye_R_sclera') {
      lidShadow = Math.min(1, Math.max(0, 1 - openR) * 1.15 + gazeDownShadow);
    }

    if (id === 'mouth_closed') opacity *= Math.max(0, Math.min(1, 1 - (mouthOpen - 0.04) * 7.0));
    if (id === 'mouth_pout') opacity *= fk.openAlpha * fk.poutBlend;
    if (
      id === 'mouth_cavity' ||
      id === 'mouth_tongue' ||
      id === 'mouth_teeth' ||
      id === 'mouth_lip_open'
    ) {
      opacity *= fk.openAlpha * (1 - fk.poutBlend * 0.96);
    }
    if (id === 'mouth_teeth') {
      // Never show teeth when smiling (mouth-corner smile or eye-smile active)
      const smileTeethSuppress = Math.max(
        smoothstep(0.24, 0.48, mouthForm + (mouthCornerL + mouthCornerR) * 0.25),
        smoothstep(0.15, 0.38, (smileL + smileR) * 0.5)
      );
      opacity *=
        (1 - smileTeethSuppress) * Math.max(0.18, 1 - mouthPucker * 0.65 - mouthFunnel * 0.35);
    }

    if (
      id === 'star_hairpin' ||
      id === 'chest_star_brooch' ||
      id === 'waist_charm_R' ||
      id === 'waist_charm_L' ||
      id === 'earring_R' ||
      id === 'earring_L' ||
      id === 'sleeve_chain_R' ||
      id === 'sleeve_chain_L'
    ) {
      ledGlow = Math.max(0, (p.ParamCatEarGlow - 0.35) * 0.9);
      sparkleBoost = 0.22 + (smileL + smileR) * 0.18 + Math.abs(p.ParamCatEarBounce) * 0.25;
    }
    if (id === 'face_base') cheekBlush = Math.max(0, p.ParamCheek);
    if (id.includes('highlight_main') || id.includes('highlight_sub') || id.includes('starry')) {
      sparkleBoost = 0.7 + (smileL + smileR) * 0.35 + starry * 0.45;
    }
    if (id === 'neck_shadow') {
      opacity *= Math.max(0.32, Math.min(1.0, 0.70 - ay * 0.35));
    }

    // Store render state on part (zero allocations)
    part.state.opacity = opacity;
    part.state.ledGlow = ledGlow;
    part.state.cheekBlush = cheekBlush;
    part.state.sparkleBoost = sparkleBoost;
    part.state.lidShadow = lidShadow;

    // Early out for completely invisible layers (skip vertex loop when closed eye / hidden mouth has 0 opacity!)
    if (opacity <= 0.002 && id !== 'eye_L_sclera' && id !== 'eye_R_sclera' && id !== 'face_base' && id !== 'hair_bangs') {
      return;
    }

    // Precompute 4x4 Cubic Bezier Warp Grids for face_base, 3-stage back hair, and 2-stage skirt
    if (id === 'face_base') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const puffX = cheekPuff * 8.5;
      const jawDrop = mouthOpen * 4.4;
      const smileCheek = Math.max(
        0,
        Math.min(
          1,
          (smileL + smileR) * 0.34 +
            Math.max(0, mouthForm - 0.25) * 0.38 +
            Math.max(0, (mouthCornerL + mouthCornerR) * 0.28)
        )
      );
      // 3D Cheek Contour Sculpting:
      //   When turning right (ax > 0): near cheek (col 0, viewer-left) stays softly rounded outward,
      //   far cheek (col 3, viewer-right) tucks cleanly inward so jawline silhouette turns in 3D!
      const turnRight = Math.max(0, ax);
      const turnLeft = Math.max(0, -ax);
      const chinPitchY = ay < 0 ? ay * 4.2 : ay * 2.4;
      const chinPitchNarrow = Math.max(0, -ay) * 2.8;

      // Row 1 (temples / upper cheeks)
      this.warpDx[4] = -turnRight * 2.2 + turnLeft * 5.2;
      this.warpDx[7] = turnLeft * 2.2 - turnRight * 5.2;

      // Row 2 (mid cheeks — puff, smile apple-cheek lift, and asymmetric 3D cheek turn)
      this.warpDx[8] = -puffX - smileCheek * 2.0 - turnRight * 1.4 + turnLeft * 6.8;
      this.warpDx[9] = -puffX * 0.3 - smileCheek * 0.6 + ax * 4.2;
      this.warpDx[10] = puffX * 0.3 + smileCheek * 0.6 + ax * 4.2;
      this.warpDx[11] = puffX + smileCheek * 2.0 + turnLeft * 1.4 - turnRight * 6.8;
      this.warpDy[8] = cheekPuff * 2.0 - smileCheek * 1.5 - turnRight * 1.2;
      this.warpDy[9] = -smileCheek * 1.1;
      this.warpDy[10] = -smileCheek * 1.1;
      this.warpDy[11] = cheekPuff * 2.0 - smileCheek * 1.5 - turnLeft * 1.2;

      // Row 3 (lower jaw / chin — locks smoothly above neck while tracking jaw drop & pitch Y)
      this.warpDx[12] = -puffX * 0.38 + turnLeft * 4.2 + chinPitchNarrow;
      this.warpDx[13] = ax * 2.2 + chinPitchNarrow * 0.4;
      this.warpDx[14] = ax * 2.2 - chinPitchNarrow * 0.4;
      this.warpDx[15] = puffX * 0.38 - turnRight * 4.2 - chinPitchNarrow;
      this.warpDy[13] = jawDrop - smileCheek * 0.45 + chinPitchY;
      this.warpDy[14] = jawDrop - smileCheek * 0.45 + chinPitchY;
    } else if (id === 'back_hair_center' || id === 'back_hair_outer_R' || id === 'back_hair_outer_L') {
      // 3-Stage Back Hair (Row 0 strictly pinned = 0px seam; Row 1 = root; Row 2 = mid; Row 3 = tip)
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const outerBoost = id === 'back_hair_center' ? 0.78 : 1.18;
      const sideBias = id === 'back_hair_outer_R' ? -1 : id === 'back_hair_outer_L' ? 1 : 0;
      const curtainPhase =
        id === 'back_hair_outer_R' ? 0.94 : id === 'back_hair_outer_L' ? 1.06 : 1.0;
      const s1 = p.ParamHairBack1 * 12 * outerBoost * curtainPhase;
      const s2 = p.ParamHairBack2 * 26 * outerBoost * curtainPhase;
      const s3 = (p.ParamHairBack3 ?? p.ParamHairBack2) * 40 * outerBoost * curtainPhase;
      const bounceY = (p.ParamHairBounceY ?? 0) * 5.2 * outerBoost;
      const breathSpread = breath * 5.2;
      for (let c = 0; c < 4; c++) {
        const side =
          id === 'back_hair_center'
            ? (c - 1.5) / 1.5
            : sideBias * (0.4 + (id === 'back_hair_outer_L' ? c / 3 : (3 - c) / 3) * 0.7);
        // Row 0 stays strictly 0 so scalp root never detaches!
        this.warpDx[4 + c] = s1;
        this.warpDx[8 + c] = s2 + side * breathSpread * 0.52;
        this.warpDx[12 + c] = s3 + side * breathSpread;
        this.warpDy[4 + c] = bounceY * 0.25 - Math.abs(s1) * 0.08;
        this.warpDy[8 + c] = bounceY * 0.65 - Math.abs(s2) * 0.14;
        this.warpDy[12 + c] = bounceY - Math.abs(s3) * 0.18;
      }
    } else if (id === 'skirt_ruffle_lower' || id === 'skirt_ruffle_upper') {
      // 2-Stage Skirt Ruffle (Upper uses ParamSkirtSway, Lower trails with ParamSkirtLower!)
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const isLower = id === 'skirt_ruffle_lower';
      const tierMult = isLower ? 1.15 : 0.74;
      const swayUpper = p.ParamSkirtSway;
      const swayLower = p.ParamSkirtLower ?? swayUpper;
      const s1 = (isLower ? swayUpper * 15 : swayUpper * 12) * tierMult;
      const s2 = (isLower ? swayLower * 34 : (swayUpper * 0.6 + swayLower * 0.4) * 26) * tierMult;
      const flare = Math.abs(isLower ? swayLower : swayUpper) * 14 * tierMult + breath * 3.4;
      for (let c = 0; c < 4; c++) {
        const side = (c - 1.5) / 1.5;
        this.warpDx[4 + c] = s1 * 0.48 + side * flare * 0.24;
        this.warpDx[8 + c] = s1 * 0.96 + side * flare * 0.64;
        this.warpDx[12 + c] = s2 + side * flare;
        this.warpDy[8 + c] = -Math.abs(s1) * 0.12 - side * swayUpper * 2.8;
        this.warpDy[12 + c] = -Math.abs(s2) * 0.18 - side * swayLower * 5.2;
      }
    }

    const mouthScaleX = fk.mouthScaleX;
    const mouthScaleY = fk.mouthScaleY;
    const mouthShiftX = fk.mouthShiftX;
    const gazeY = p.ParamEyeBallY;
    const gazeX = p.ParamEyeBallX;

    // Gaze-coupled eyelid follow (looking up lifts lids gently; looking down lowers upper lid smoothly)
    const gazeUpperFollow = gazeY >= 0 ? -gazeY * 1.45 : -gazeY * 2.35;
    const gazeLowerFollow = gazeY >= 0 ? gazeY * 0.75 : gazeY * 0.45;
    // Spherical eyeball iris foreshortening when gazing to extreme left/right or up/down
    const irisSphereX = 1.0 - Math.abs(gazeX) * 0.075;
    const irisSphereY = 1.0 - Math.abs(gazeY) * 0.045;

    for (let i = 0; i < base.length; i += 2) {
      const bx0 = base[i];
      const by0 = base[i + 1];
      const u = uvs[i];
      const v = uvs[i + 1];

      let x = bx0;
      let y = by0;

      if (id === 'shoe_R' || id === 'shoe_L') {
        this.evalBodyPointInto(x, y, 0.30, false);
        x = this.outX;
        y = this.outY;
      } else if (id === 'leg_R' || id === 'leg_L' || id === 'hip_shorts') {
        this.evalBodyPointInto(x, y, 0.94, false);
        x = this.outX;
        y = this.outY;
      } else if (id === 'neck_body') {
        if (by0 < fk.neckCollarY) {
          this.applyNeckDeformInto(x, y);
        } else {
          this.evalBodyPointInto(x, y, 1.0, true);
        }
        x = this.outX;
        y = this.outY;
      } else if (id === 'neck_shadow') {
        this.applyNeckDeformInto(x + ax * 3.4, y - ay * 3.0);
        x = this.outX;
        y = this.outY;
      } else if (id === 'torso_bodice') {
        const chestBell = Math.sin(
          Math.min(1, Math.max(0, (by0 - fk.neckCollarY) / 170)) * Math.PI
        );
        // Subtle ribcage expansion on inhale + gentle torso twist parallax
        x += (u - 0.5) * chestBell * breath * 4.2;
        this.evalBodyPointInto(x, y, 1.02, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'waist_belt') {
        x += (u - 0.5) * breath * 2.2;
        this.evalBodyPointInto(x, y, 1.04, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'chest_star_brooch') {
        const px = part.meta.pivot[0] * W;
        const py = part.meta.pivot[1] * H;
        const twinkle = 1 + 0.014 * Math.sin(timeSec * 2.8);
        x = px + (x - px) * twinkle;
        y = py + (y - py) * twinkle - breath * 1.4;
        this.evalBodyPointInto(x, y, 1.06, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'tail') {
        // Dedicated 2-stage coupled cat tail (ParamTailBase -> ParamTailTip with S-curve lag)
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tBase = p.ParamTailBase ?? p.ParamRibbonSway;
        const tTip = p.ParamTailTip ?? p.ParamRibbonSway;
        const tipDist = Math.min(1, Math.hypot(x - rootX, y - rootY) / 215);
        const midCurve = Math.pow(tipDist, 1.15);
        const tipCurve = Math.pow(tipDist, 1.85);
        const bendAngle = tBase * 0.22 * midCurve + (tTip - tBase * 0.55) * 0.24 * tipCurve;
        x += tTip * 14 * tipCurve;
        y -= Math.abs(tTip) * 5.5 * tipCurve;
        this.rot2D(x, y, rootX, rootY, bendAngle);
        this.evalBodyPointInto(this.outX, this.outY, 0.90, false);
        x = this.outX;
        y = this.outY;
      } else if (id === 'cape_center' || id === 'cape_wing_R' || id === 'cape_wing_L') {
        const isWing = id !== 'cape_center';
        const wingSign = id === 'cape_wing_R' ? -1 : id === 'cape_wing_L' ? 1 : 0;
        const swayLower = p.ParamSkirtLower ?? p.ParamSkirtSway;
        const billow = Math.pow(v, 1.55);
        const spread =
          (isWing
            ? wingSign * (breath * 5.2 + Math.abs(fk.bx) * 4.5)
            : (u - 0.5) * breath * 4.0) *
          (0.2 + v * 0.8);
        const hemSway = (p.ParamSkirtSway * 10 * v + swayLower * 16 * billow + p.ParamRibbonSway * (isWing ? 8 : 3) * billow);
        x += spread + hemSway;
        y -= Math.abs(swayLower) * 3.5 * billow;
        this.evalBodyPointInto(x, y, 0.96, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'skirt_ruffle_lower' || id === 'skirt_ruffle_upper') {
        evalCubicWarpDeltaInto(u, v, this.warpDx, this.warpDy, this.tmpWarp);
        x += this.tmpWarp[0] * 0.62;
        y += this.tmpWarp[1] * 0.62;
        this.evalBodyPointInto(x, y, 1.02, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'skirt_panel_R' || id === 'skirt_panel_L' || id === 'skirt_apron_center') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const sideMult = id === 'skirt_apron_center' ? 0.65 : 1.0;
        const swayLower = p.ParamSkirtLower ?? p.ParamSkirtSway;
        const tipPow = Math.pow(v, 1.48);
        x += (p.ParamSkirtSway * 5 * v + swayLower * 11 * tipPow) * sideMult;
        y -= Math.abs(swayLower) * 2.2 * tipPow;
        this.rot2D(x, y, rootX, rootY, (p.ParamSkirtSway * 0.035 + swayLower * 0.03) * sideMult);
        this.evalBodyPointInto(this.outX, this.outY, 1.04, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'skirt_strap_R' || id === 'skirt_strap_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.5);
        x += p.ParamRibbonSway * 18 * tipPow + p.ParamSkirtSway * 7 * v;
        y -= Math.abs(p.ParamRibbonSway) * 3.5 * tipPow;
        this.rot2D(x, y, rootX, rootY, p.ParamRibbonSway * 0.11 + p.ParamSkirtSway * 0.04);
        this.evalBodyPointInto(this.outX, this.outY, 1.06, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'waist_charm_R' || id === 'waist_charm_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.45);
        x += p.ParamRibbonSway * 15 * tipPow + p.ParamSkirtSway * 6 * v;
        y -= Math.abs(p.ParamRibbonSway) * 2.8 * tipPow;
        this.rot2D(x, y, rootX, rootY, p.ParamRibbonSway * 0.13 + p.ParamSkirtSway * 0.045);
        this.evalBodyPointInto(this.outX, this.outY, 1.07, true);
        x = this.outX;
        y = this.outY;
      } else if (id === 'arm_R_upper') {
        this.evalArmTransformInto(x, y, p, false, false, v);
        x = this.outX;
        y = this.outY;
      } else if (id === 'arm_L_upper') {
        this.evalArmTransformInto(x, y, p, true, false, v);
        x = this.outX;
        y = this.outY;
      } else if (id === 'arm_R_sleeve_hand') {
        this.evalArmTransformInto(x, y, p, false, true, v);
        x = this.outX;
        y = this.outY;
      } else if (id === 'arm_L_sleeve_hand') {
        this.evalArmTransformInto(x, y, p, true, true, v);
        x = this.outX;
        y = this.outY;
      } else if (id === 'sleeve_chain_R' || id === 'sleeve_chain_L') {
        const isLeft = id === 'sleeve_chain_L';
        const anchorX = part.meta.pivot[0] * W;
        const anchorY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.4);
        x += p.ParamRibbonSway * 16 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 3.0 * tipPow;
        this.rot2D(x, y, anchorX, anchorY, p.ParamRibbonSway * 0.16);
        this.evalArmTransformInto(this.outX, this.outY, p, isLeft, true, 0.35);
        x = this.outX;
        y = this.outY;
      } else if (id === 'back_hair_center' || id === 'back_hair_outer_R' || id === 'back_hair_outer_L') {
        evalCubicWarpDeltaInto(u, v, this.warpDx, this.warpDy, this.tmpWarp);
        x += this.tmpWarp[0] * 0.85;
        y += this.tmpWarp[1] * 0.85;
        // Back hair sits behind the head pivot -> negative depth parallax creates rich 3D volume!
        this.applyHead25DInto(x, y, -0.32, -0.22, 0.036);
        x = this.outX;
        y = this.outY;
      } else if (id === 'cat_ear_L' || id === 'cat_ear_R') {
        const isLeft = id === 'cat_ear_L';
        const sideSign = isLeft ? 1 : -1;
        const earPivotX = part.meta.pivot[0] * W;
        const earPivotY = part.meta.pivot[1] * H;
        const earIndep = isLeft ? (p.ParamCatEarL ?? p.ParamCatEarBounce) : (p.ParamCatEarR ?? p.ParamCatEarBounce);
        const perk = ((smileL + smileR) * 0.5 * 0.095 + earIndep * 0.12) * sideSign;
        const squash = 1 + p.ParamCatEarBounce * 0.044;
        // Tip flexes slightly more than base so plush cat ears feel soft rather than rigid triangles
        const tipW = Math.pow(1 - v, 1.35);
        y = earPivotY + (y - earPivotY) * squash;
        x += earIndep * 3.2 * tipW * sideSign;
        this.rot2D(x, y, earPivotX, earPivotY, perk);
        x = this.outX;
        y = this.outY;
        // Correct 3D foreshortening: far ear (ax * sideSign > 0) compresses slightly
        const farEar = Math.max(0, ax * sideSign);
        x = earPivotX + (x - earPivotX) * (1 - farEar * 0.10);
        // Sits atop crown slightly behind the front face plane
        this.applyHead25DInto(x, y, 0.34, 0.44, 0.045);
        x = this.outX;
        y = this.outY;
      } else if (id === 'ribbon_R' || id === 'ribbon_L') {
        const isLeft = id === 'ribbon_L';
        const sideSign = isLeft ? 1 : -1;
        const rpX = part.meta.pivot[0] * W;
        const rpY = part.meta.pivot[1] * H;
        const earSwing = p.ParamEarringSway ?? p.ParamHairSide1;
        const bounce = p.ParamCatEarBounce * 0.055 + earSwing * 0.075;
        const farSide = Math.max(0, ax * sideSign);
        x = rpX + (x - rpX) * (1 - farSide * 0.12);
        this.rot2D(x, y, rpX, rpY, bounce * sideSign);
        this.applyHead25DInto(this.outX, this.outY, 0.38, 0.42, 0.046);
        x = this.outX;
        y = this.outY;
      } else if (id === 'earring_R' || id === 'earring_L') {
        const epX = part.meta.pivot[0] * W;
        const epY = part.meta.pivot[1] * H;
        const earSwing = p.ParamEarringSway ?? p.ParamHairSide1;
        const tipPow = Math.pow(v, 1.35);
        // Gravity plumb counter-rotation + dedicated head-inertia pendulum!
        const swingRad = -fk.totalHeadRoll * 0.72 + earSwing * 0.22;
        x += earSwing * 7.2 * tipPow;
        this.rot2D(x, y, epX, epY, swingRad);
        this.applyHead25DInto(this.outX, this.outY, 0.44, 0.46, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'star_hairpin') {
        const pinX = part.meta.pivot[0] * W;
        const pinY = part.meta.pivot[1] * H;
        const bob =
          p.ParamAhoge * 0.075 +
          p.ParamCatEarBounce * 0.048 +
          ((smileL + smileR) * 0.5) * 0.045;
        const twinkleScale =
          1 + 0.018 * Math.sin(timeSec * 3.0) + Math.abs(p.ParamCatEarBounce) * 0.02;
        x = pinX + (x - pinX) * twinkleScale + (p.ParamHairFront ?? 0) * 1.6;
        y = pinY + (y - pinY) * twinkleScale + (p.ParamHairBounceY ?? 0) * 1.4;
        this.rot2D(x, y, pinX, pinY, bob);
        // Frontmost ornament pinned onto bangs (highest positive depth parallax!)
        this.applyHead25DInto(this.outX, this.outY, 0.88, 0.80, 0.050);
        x = this.outX;
        y = this.outY;
      } else if (id === 'ahoge') {
        const ahX = part.meta.pivot[0] * W;
        const ahY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(1 - v, 1.35);
        const bob = p.ParamAhoge * 0.24 + ((smileL + smileR) * 0.5) * 0.08;
        x += p.ParamAhoge * 9.5 * tipPow;
        y += (p.ParamHairBounceY ?? 0) * 2.5 * tipPow;
        this.rot2D(x, y, ahX, ahY, bob);
        this.applyHead25DInto(this.outX, this.outY, 0.56, 0.58, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'face_base') {
        evalCubicWarpDeltaInto(u, v, this.warpDx, this.warpDy, this.tmpWarp);
        x += this.tmpWarp[0];
        y += this.tmpWarp[1];
        const chinLock = 1 - Math.pow(Math.max(0, (v - 0.64) / 0.36), 1.5) * 0.58;
        this.applyHead25DInto(x, y, 0.48 * chinLock, 0.44 * chinLock, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'nose_dot') {
        // Nose protrudes proudly in front of eyes/mouth plane
        this.applyHead25DInto(x, y, 0.82, 0.76, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_sclera' || id === 'eye_R_sclera') {
        const isLeft = id === 'eye_L_sclera';
        const open = isLeft ? openL : openR;
        const lowerLid = isLeft ? lowerLidL : lowerLidR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.pow(Math.max(0, Math.min(1, 1 - open)), 0.88);
        const wideAmt = Math.max(0, open - 1);
        const upperArch = evalBezierPath1D(tEye, 0.34, 1.04, 1.04, 0.34);
        const lowerArch = evalBezierPath1D(tEye, 0.16, 1.0, 1.0, 0.16);
        const upperDrop =
          (closeAmt * 13.8 - wideAmt * 2.2 - smile * 0.45 + gazeUpperFollow * (1 - closeAmt * 0.7)) *
          upperArch;
        const lowerLift =
          (closeAmt * 3.6 + smile * 3.4 + lowerLid * 3.2 + gazeLowerFollow * (1 - closeAmt * 0.6)) *
          lowerArch;

        const topY = 230.4;
        const botY = 247.8;
        const desiredTopY = topY + upperDrop;
        const desiredBotY = botY - lowerLift;
        const meetY = desiredTopY * 0.72 + desiredBotY * 0.28;
        const safeTopY = Math.min(desiredTopY, meetY);
        const safeBotY = Math.max(desiredBotY, meetY);
        if (y <= topY) {
          y += safeTopY - topY;
        } else if (y >= botY) {
          y += safeBotY - botY;
        } else {
          const vEye = (y - topY) / (botY - topY);
          y = safeTopY + (safeBotY - safeTopY) * vEye;
        }

        // Correct far-eye cylindrical foreshortening (ax * sideSign > 0 is receding far eye!)
        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_iris' || id === 'eye_R_iris') {
        const isLeft = id === 'eye_L_iris';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const irisCx = isLeft ? fk.sharedEyeLCx : fk.sharedEyeRCx;
        const irisCy = isLeft ? fk.sharedEyeLCy : fk.sharedEyeRCy;
        const apertureCx = isLeft ? 452.0 : 380.0;

        const gx = gazeX * 5.2 + p.ParamEyeJellyX * 0.55;
        const gy = -gazeY * 3.2 + p.ParamEyeJellyY * 0.45 - smile * 0.45;
        const pupilScale = open > 1.02 ? 1 - (open - 1.02) * 0.12 : 1.0;
        const jellySquashX = (1 + p.ParamEyeJellyX * 0.022 - p.ParamEyeJellyY * 0.015) * irisSphereX;
        const jellySquashY = (1 - p.ParamEyeJellyX * 0.015 + p.ParamEyeJellyY * 0.024) * irisSphereY;

        x = irisCx + (x - irisCx) * pupilScale * jellySquashX + gx;
        y = irisCy + (y - irisCy) * pupilScale * jellySquashY + gy;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_highlight_main' || id === 'eye_R_highlight_main') {
        const isLeft = id === 'eye_L_highlight_main';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const irisCx = isLeft ? fk.sharedEyeLCx : fk.sharedEyeRCx;
        const irisCy = isLeft ? fk.sharedEyeLCy : fk.sharedEyeRCy;
        const apertureCx = isLeft ? 452.0 : 380.0;

        const gx = gazeX * 5.2 + p.ParamEyeJellyX * 1.15;
        const gy = -gazeY * 3.2 + p.ParamEyeJellyY * 0.95 - smile * 0.45;
        const blinkSquishY = 0.80 + Math.min(1, open) * 0.20;
        const blinkSpreadX = 1 + (1 - Math.min(1, open)) * 0.08;

        x = irisCx + (x - irisCx) * blinkSpreadX * irisSphereX + gx;
        y = irisCy + (y - irisCy) * blinkSquishY * irisSphereY + gy;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_highlight_sub' || id === 'eye_R_highlight_sub') {
        const isLeft = id === 'eye_L_highlight_sub';
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        x += gazeX * 5.2 + p.ParamEyeJellyX * 0.85;
        y += -gazeY * 3.2 + p.ParamEyeJellyY * 0.75 - smile * 0.45;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_starry' || id === 'eye_R_starry') {
        const isLeft = id === 'eye_L_starry';
        const smile = isLeft ? smileL : smileR;
        const irisCx = isLeft ? fk.sharedEyeLCx : fk.sharedEyeRCx;
        const irisCy = isLeft ? fk.sharedEyeLCy : fk.sharedEyeRCy;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const twinkle = 0.90 + 0.07 * Math.sin(timeSec * 4.5 + (isLeft ? 0.8 : 0));
        const starRot = Math.sin(timeSec * 2.2 + (isLeft ? 0.5 : 0)) * 0.07;
        const gx = gazeX * 5.2 + p.ParamEyeJellyX * 0.95;
        const gy = -gazeY * 3.2 + p.ParamEyeJellyY * 0.80 - smile * 0.45;

        x = irisCx + (x - irisCx) * twinkle * irisSphereX;
        y = irisCy + (y - irisCy) * twinkle * irisSphereY;
        this.rot2D(x, y, irisCx, irisCy, starRot);
        x = this.outX + gx;
        y = this.outY + gy;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_lashes_upper' || id === 'eye_R_lashes_upper') {
        const isLeft = id === 'eye_L_lashes_upper';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.pow(Math.max(0, Math.min(1, 1 - open)), 0.88);
        const wideAmt = Math.max(0, open - 1);
        const upperArch = evalBezierPath1D(tEye, 0.34, 1.04, 1.04, 0.34);
        y +=
          (closeAmt * 13.8 - wideAmt * 2.2 - smile * 0.45 + gazeUpperFollow * (1 - closeAmt * 0.7)) *
          upperArch;

        // Restrained outer cat-eye wing micro-flutter (keeps sleek horizontal wing smooth!)
        const outerT = isLeft ? tEye : 1 - tEye;
        const wingWeight = smoothstep(0.60, 1.0, outerT);
        y += p.ParamLashWiggle * 0.45 * wingWeight;
        x += p.ParamLashWiggle * 0.16 * wingWeight * (isLeft ? 1 : -1);

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_lashes_lower' || id === 'eye_R_lashes_lower') {
        const isLeft = id === 'eye_L_lashes_lower';
        const open = isLeft ? openL : openR;
        const lowerLid = isLeft ? lowerLidL : lowerLidR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.pow(Math.max(0, Math.min(1, 1 - open)), 0.88);
        const lowerArch = evalBezierPath1D(tEye, 0.16, 1.0, 1.0, 0.16);
        y -=
          (closeAmt * 3.6 + smile * 3.4 + lowerLid * 3.2 + gazeLowerFollow * (1 - closeAmt * 0.6)) *
          lowerArch;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_crease' || id === 'eye_R_crease') {
        const isLeft = id === 'eye_L_crease';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.pow(Math.max(0, Math.min(1, 1 - open)), 0.88);
        const wideAmt = Math.max(0, open - 1);
        const upperArch = evalBezierPath1D(tEye, 0.34, 1.04, 1.04, 0.34);
        y +=
          (closeAmt * 13.8 - wideAmt * 2.2 - smile * 0.45 + gazeUpperFollow * (1 - closeAmt * 0.7)) *
          upperArch *
          0.78;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'eye_L_closed' || id === 'eye_R_closed') {
        const isLeft = id === 'eye_L_closed';
        const smile = isLeft ? smileL : smileR;
        const lowerLid = isLeft ? lowerLidL : lowerLidR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        // Neutral blink sits relaxed (~241); happy smile arches gracefully upward (~235.5)
        const arch = evalBezierPath1D(tEye, 0.24, 1.05, 1.05, 0.24);
        y += (0.76 - smile - lowerLid * 0.22) * 4.8 * arch;

        const sideSign = isLeft ? 1 : -1;
        const farEye = Math.max(0, ax * sideSign);
        x = apertureCx + (x - apertureCx) * (1 - farEye * 0.12);
        this.applyHead25DInto(x, y, 0.70, 0.66, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'brow_L' || id === 'brow_R') {
        const isLeft = id === 'brow_L';
        const browY = isLeft ? p.ParamBrowLY : p.ParamBrowRY;
        const browAngle = isLeft ? p.ParamBrowLAngle : p.ParamBrowRAngle;
        const browForm = isLeft ? p.ParamBrowLForm : p.ParamBrowRForm;
        const cx = b.x + b.w * 0.5;
        const cy = b.y + b.h * 0.5;

        const archCurve = evalBezierPath1D(u, -0.3, 1.0, 1.0, -0.3);
        y -= browForm * 2.8 * archCurve;

        const angleRad = browAngle * 0.22 * (isLeft ? -1 : 1);
        this.rot2D(x, y, cx, cy, angleRad);
        x = this.outX;
        y = this.outY - browY * 6.8;

        this.applyHead25DInto(x, y, 0.72, 0.68, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'mouth_closed') {
        const cx = 416.0;
        const tMouth = Math.max(0, Math.min(1, (x - 406.0) / 20.0));
        const s = (tMouth - 0.5) * 2.0; // -1 at viewer-left (char right), +1 at viewer-right (char left)
        const smileAmt = Math.max(0, Math.min(1, (mouthForm - 0.22) / 0.78));
        const frownAmt = Math.max(0, Math.min(1, (0.22 - mouthForm) / 1.22));
        const cornerAvg = (mouthCornerL + mouthCornerR) * 0.5;
        const widthFactor = Math.max(
          0.56,
          0.96 + smileAmt * 0.14 + cornerAvg * 0.08 - frownAmt * 0.10 - mouthPucker * 0.26
        );

        x = cx + (x - cx) * widthFactor + mouthShiftX;
        if (smileAmt > 0.001) {
          // Option B: refined gentle cat-mouth (ω) smile — corners lift smoothly, soft dip on lobes
          const sinPi = Math.sin(s * Math.PI);
          y += (-2.5 * s * s + 1.40 * sinPi * sinPi) * smileAmt;
        }
        if (frownAmt > 0.001) {
          y += 2.3 * s * s * frownAmt;
        }
        // Independent Left (s > 0) & Right (s < 0) mouth corner lift/drop!
        const leftCornerW = Math.max(0, s);
        const rightCornerW = Math.max(0, -s);
        y -= mouthCornerL * leftCornerW * leftCornerW * 2.8;
        y -= mouthCornerR * rightCornerW * rightCornerW * 2.8;
        y -= mouthX * s * 1.4;

        this.applyHead25DInto(x, y, 0.68, 0.62, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'mouth_pout') {
        // Distinct U (compact puckered oval) vs O (tall full rounded oval)
        const cx = 416.0;
        const cy = 278.6;
        const poutScaleX = Math.max(0.54, 0.74 + mouthFunnel * 0.34 - mouthPucker * 0.22);
        const poutScaleY = Math.max(
          0.52,
          0.52 + mouthOpen * 0.62 + mouthFunnel * 0.24 - mouthPucker * 0.14
        );
        x = cx + (x - cx) * poutScaleX + mouthShiftX * 0.85;
        y = cy + (y - cy) * poutScaleY;
        this.applyHead25DInto(x, y, 0.68, 0.62, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'mouth_cavity' || id === 'mouth_lip_open') {
        const cx = 416.0;
        const topY = 272.2;
        const tMouth = Math.max(0, Math.min(1, (x - 403.5) / 25.0));
        const s = (tMouth - 0.5) * 2.0;
        const vLip = Math.max(0, Math.min(1, (y - 271.5) / 16.5));
        const cornerLift = s * s * (1 - vLip * 0.62);
        const leftCornerW = Math.max(0, s);
        const rightCornerW = Math.max(0, -s);

        x = cx + (x - cx) * Math.max(0.45, mouthScaleX) + mouthShiftX;
        y = topY + (y - topY) * mouthScaleY - mouthForm * 2.4 * cornerLift;
        y -=
          (mouthCornerL * leftCornerW * leftCornerW + mouthCornerR * rightCornerW * rightCornerW) *
          (1 - vLip * 0.55) *
          2.6;
        y -= mouthX * s * 1.4;

        this.applyHead25DInto(x, y, 0.68, 0.62, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'mouth_teeth') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.22;
        x = cx + (x - cx) * Math.max(0.55, mouthScaleX * 0.92) + mouthShiftX * 0.85;
        y = topY + (y - topY) * (0.55 + mouthOpen * 0.45) - mouthForm * 1.1;

        this.applyHead25DInto(x, y, 0.68, 0.62, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'mouth_tongue') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.15;
        x = cx + (x - cx) * Math.max(0.5, mouthScaleX * 0.95) + mouthShiftX * 0.8;
        y = topY + (y - topY) * (0.40 + mouthOpen * 0.78) + mouthOpen * 2.0 + mouthPucker * 1.4;

        this.applyHead25DInto(x, y, 0.68, 0.62, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'hair_side_R' || id === 'hair_side_L') {
        // 3-Stage Side Hair (v=0 strictly pinned -> root -> mid -> tip + vertical bounce)
        const isLeft = id === 'hair_side_L';
        const sideSign = isLeft ? 1 : -1;
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const hs1 = p.ParamHairSide1;
        const hs2 = p.ParamHairSide2;
        const hs3 = p.ParamHairSide3 ?? hs2;
        const bounceY = p.ParamHairBounceY ?? 0;

        // Bernstein 3-stage displacement: strictly 0 at v=0, cascading smoothly through mid & tip
        const s = 1 - v;
        const rootW = 3 * s * s * v;
        const midW = 3 * s * v * v;
        const tipW = v * v * v;
        const asym = isLeft ? 1.04 : 0.96;

        x += (hs1 * 6.5 * rootW + hs2 * 13.5 * midW + hs3 * 22.0 * tipW) * asym;
        y += bounceY * 4.2 * (midW * 0.5 + tipW) - Math.abs(hs3) * 3.4 * tipW;
        this.rot2D(x, y, rootX, rootY, hs1 * 0.042 * v);
        x = this.outX;
        y = this.outY;

        // Near side wraps gently forward, far side tucks behind cheek cleanly
        const parallaxX = 0.66 - ax * sideSign * 0.07;
        this.applyHead25DInto(x, y, parallaxX, 0.62, 0.048);
        x = this.outX;
        y = this.outY;
      } else if (id === 'hair_bangs') {
        // 3-Stage Front Bangs (v<=0.12 strictly pinned at scalp -> mid -> tip + vertical bounce)
        const vt = Math.max(0, (v - 0.10) / 0.90);
        const s = 1 - vt;
        const hf1 = p.ParamHairFront;
        const hf2 = p.ParamHairFrontMid ?? hf1;
        const hf3 = p.ParamHairFrontTip ?? hf2;
        const bounceY = p.ParamHairBounceY ?? 0;

        const rootW = 3 * s * s * vt;
        const midW = 3 * s * vt * vt;
        const tipW = vt * vt * vt;
        // Subtle strand-to-strand phase fanning across u so bangs feel layered, not rigid!
        const strandFan = 1 + (u - 0.5) * 0.18;

        x += (hf1 * 3.4 * rootW + hf2 * 7.8 * midW + hf3 * 12.2 * tipW) * strandFan;
        y += bounceY * 3.4 * (midW * 0.45 + tipW) - Math.abs(hf3) * 1.9 * tipW;

        // Bangs sit in FRONT of forehead & eyes (depthX=0.84 > eyes 0.70 -> authentic 3D parallax!)
        this.applyHead25DInto(x, y, 0.84, 0.76, 0.050);
        x = this.outX;
        y = this.outY;
      }

      dst[i] = x;
      dst[i + 1] = y;
    }
  }

  private drawPartMesh(
    part: LoadedPart,
    opacity: number,
    ledGlow: number,
    cheekBlush: number,
    sparkleBoost: number,
    lidShadow: number,
    mode: 0 | 1 | 2 | 3,
    offsetX = 0,
    offsetY = 0,
    uploadVertices = true
  ): void {
    const gl = this.gl;

    gl.bindVertexArray(mode === 1 ? part.wireVao : part.vao);
    if (uploadVertices) {
      gl.bindBuffer(gl.ARRAY_BUFFER, part.vertexBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.deformedPositions);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, part.texture);
    gl.uniform1i(this.uTex, 0);
    gl.uniform2f(this.uOffsetPx, offsetX, offsetY);
    gl.uniform1f(this.uOpacity, opacity);
    gl.uniform1f(this.uAlphaCutoff, 0.32);
    gl.uniform1f(this.uLedGlow, ledGlow);
    gl.uniform1f(this.uCheekBlush, cheekBlush);
    gl.uniform1f(this.uSparkleBoost, sparkleBoost);
    gl.uniform1f(this.uLidShadow, lidShadow);
    gl.uniform1i(this.uMode, mode);

    if (mode === 1) {
      gl.drawElements(gl.LINES, part.wireIndexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.drawElements(gl.TRIANGLES, part.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  public render(params: ParamValues, options: RenderOptions): void {
    const gl = this.gl;
    const manifest = this.manifest;
    if (!manifest || this.parts.length === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const displayW = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const displayH = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== displayW || this.canvas.height !== displayH) {
      this.canvas.width = displayW;
      this.canvas.height = displayH;
    }

    gl.viewport(0, 0, displayW, displayH);
    gl.clearStencil(0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.uniform2f(this.uCanvasSize, manifest.canvasWidth, manifest.canvasHeight);
    gl.uniform2f(this.uViewportSize, displayW, displayH);
    gl.uniform1f(this.uZoom, options.zoom);
    gl.uniform2f(this.uPan, options.panX, options.panY);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const timeSec = performance.now() / 1000;
    this.prepareFrameKinematics(params, manifest);

    // Deform all active meshes once and upload each visible buffer once
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (!part.meta.visible) {
        part.state.opacity = 0;
        continue;
      }
      this.deformPart(part, params, timeSec);
      if (part.state.opacity > 0.002 || part.meta.id === 'eye_L_sclera' || part.meta.id === 'eye_R_sclera' || part.meta.id === 'face_base' || part.meta.id === 'hair_bangs') {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.vertexBuffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.deformedPositions);
      }
    }

    const axNorm = this.fk.ax;
    const bangsPart = this.partMap.get('hair_bangs');

    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (!part.meta.visible) continue;
      const st = part.state;
      if (st.opacity <= 0.004) continue;

      if (part.meta.clipBy) {
        const maskPart = this.partMap.get(part.meta.clipBy);
        if (maskPart && maskPart.meta.visible && maskPart.state.opacity > 0.01) {
          gl.enable(gl.STENCIL_TEST);
          gl.clear(gl.STENCIL_BUFFER_BIT);
          gl.colorMask(false, false, false, false);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
          this.drawPartMesh(maskPart, 1, 0, 0, 0, 0, 2, 0, 0, false);

          gl.colorMask(true, true, true, true);
          gl.stencilFunc(gl.EQUAL, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          this.drawPartMesh(
            part,
            st.opacity,
            st.ledGlow,
            st.cheekBlush,
            st.sparkleBoost,
            st.lidShadow,
            0,
            0,
            0,
            false
          );
          gl.disable(gl.STENCIL_TEST);
        }
      } else {
        this.drawPartMesh(
          part,
          st.opacity,
          st.ledGlow,
          st.cheekBlush,
          st.sparkleBoost,
          st.lidShadow,
          0,
          0,
          0,
          false
        );
      }

      // Anime Pass 1: Subtle Forehead Cast Shadow from Bangs (clipped strictly inside face_base!)
      if (part.meta.id === 'face_base' && bangsPart && bangsPart.meta.visible) {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 0, 2, 0, 0, false);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.drawPartMesh(
          bangsPart,
          0.12 * bangsPart.meta.opacity,
          0,
          0,
          0,
          0,
          3,
          -axNorm * 2.8,
          5.0,
          false
        );
        gl.disable(gl.STENCIL_TEST);
      }

      // Anime Pass 2: Crisp Translucent "透眉 & 透眼尾" Over-Bangs Pass (matches master_front.png!)
      if (part.meta.id === 'hair_bangs') {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 0, 2, 0, 0, false);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

        for (let k = 0; k < OVER_BANGS_LAYERS.length; k++) {
          const [bid, mult] = OVER_BANGS_LAYERS[k];
          const bp = this.partMap.get(bid);
          if (bp && bp.meta.visible && bp.state.opacity > 0.02) {
            this.drawPartMesh(bp, bp.state.opacity * mult, 0, 0, 0, 0, 0, 0, 0, false);
          }
        }

        gl.disable(gl.STENCIL_TEST);
      }
    }

    if (options.showMeshWireframe) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (let i = 0; i < this.parts.length; i++) {
        const part = this.parts[i];
        if (!part.meta.visible || part.state.opacity <= 0.05) continue;
        this.drawPartMesh(part, 0.45, 0, 0, 0, 0, 1, 0, 0, false);
      }
    }

    gl.bindVertexArray(null);
  }

  public captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  public dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    for (const p of this.parts) {
      gl.deleteVertexArray(p.vao);
      gl.deleteVertexArray(p.wireVao);
      gl.deleteTexture(p.texture);
      gl.deleteBuffer(p.vertexBuffer);
      gl.deleteBuffer(p.uvBuffer);
      gl.deleteBuffer(p.indexBuffer);
      gl.deleteBuffer(p.wireIndexBuffer);
    }
    gl.deleteProgram(this.program);
  }
}
