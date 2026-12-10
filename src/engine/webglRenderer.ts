import type { Live2DPartMeta, ParamValues, RenderOptions, RigManifest } from '../types/live2d';
import { evalBezierPath1D, evalCubicWarpDelta } from './bezierWarp';

interface LoadedPart {
  meta: Live2DPartMeta;
  texture: WebGLTexture;
  vertexBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  wireIndexBuffer: WebGLBuffer;
  indexCount: number;
  wireIndexCount: number;
  basePositions: Float32Array;
  deformedPositions: Float32Array;
  uvs: Float32Array;
}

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

function rotate2D(x: number, y: number, px: number, py: number, rad: number): [number, number] {
  const dx = x - px;
  const dy = y - py;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private manifest: RigManifest | null = null;
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private disposed = false;
  private tailPhase = 0;
  private lastRenderTimeSec = -1;

  private warpDx = new Float32Array(16);
  private warpDy = new Float32Array(16);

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
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
  }

  public async loadRig(manifest: RigManifest): Promise<void> {
    const gl = this.gl;
    for (const old of this.parts) {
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

      const loaded: LoadedPart = {
        meta: { ...meta },
        texture: tex,
        vertexBuffer,
        uvBuffer,
        indexBuffer,
        wireIndexBuffer,
        indexCount: indices.length,
        wireIndexCount: wireIndices.length,
        basePositions,
        deformedPositions,
        uvs,
      };
      this.parts.push(loaded);
      this.partMap.set(meta.id, loaded);
    }
  }

  public updatePartState(partStates: Record<string, { visible: boolean; opacity: number }>): void {
    for (const p of this.parts) {
      const st = partStates[p.meta.id];
      if (st) {
        p.meta.visible = st.visible;
        p.meta.opacity = st.opacity;
      }
    }
  }

  private deformPart(
    part: LoadedPart,
    p: ParamValues,
    manifest: RigManifest,
    timeSec: number
  ): { opacity: number; ledGlow: number; cheekBlush: number; sparkleBoost: number } {
    const W = manifest.canvasWidth;
    const H = manifest.canvasHeight;
    const id = part.meta.id;

    const ax = p.ParamAngleX / 30;
    const ay = p.ParamAngleY / 30;
    const azRad = (p.ParamAngleZ * Math.PI) / 180;
    const bx = p.ParamBodyAngleX / 15;
    const by = p.ParamBodyAngleY / 10;
    const bzRad = (p.ParamBodyAngleZ * Math.PI) / 180;
    const breath = p.ParamBreath;

    const bodyPivotX = W * 0.5;
    const bodyPivotY = H * 0.945; // Planted at feet/ankles for full-body standing!
    const neckBase0X = manifest.neckPivot[0] * W;
    const neckBase0Y = manifest.neckPivot[1] * H;
    const headBase0X = manifest.headPivot[0] * W;
    const headBase0Y = manifest.headPivot[1] * H;

    // ------------------------------------------------------------------
    // 1. UNIFIED FULL-BODY FORWARD KINEMATICS (feet planted, hips/torso sway)
    // ------------------------------------------------------------------
    const calcUpperW = (canvasY: number): number =>
      Math.max(0, Math.min(1.06, (bodyPivotY - canvasY) / Math.max(200, bodyPivotY - headBase0Y)));

    const evalBodyPoint = (
      xIn: number,
      yIn: number,
      depthParallax = 1.0,
      applyBreathLift = true
    ): [number, number] => {
      const uw = calcUpperW(yIn);
      // Smooth S-curve weight: ankles near 0, knees gentle, waist/torso full sway
      const swayW = Math.pow(uw, 1.32);
      const breathW = Math.max(0, Math.min(1, (H * 0.58 - yIn) / (H * 0.34)));
      let nx = xIn + bx * 18 * swayW * depthParallax;
      let ny = yIn - by * 8.5 * swayW * depthParallax - (applyBreathLift ? breath * 5.8 * breathW : 0);
      const relX = nx - bodyPivotX;
      nx = bodyPivotX + relX * (1 - Math.abs(bx) * 0.048 * swayW);
      const rollTheta = bzRad * 0.46 * swayW;
      return rotate2D(nx, ny, bodyPivotX, bodyPivotY, rollTheta);
    };

    const [liveNeckBaseX, liveNeckBaseY] = evalBodyPoint(neckBase0X, neckBase0Y, 1.0, true);
    const neckBaseUW = Math.pow(calcUpperW(neckBase0Y), 1.32);
    const liveBodyRollAtNeck = bzRad * 0.46 * neckBaseUW;

    // ------------------------------------------------------------------
    // 2. TWO-TIER NECK → HEAD FORWARD KINEMATICS (0.00px detachment!)
    // ------------------------------------------------------------------
    const neckRoll = azRad * 0.30;
    const neckFollowX = ax * 4.5;
    const neckLenScale = 1 + ay * 0.12;
    const neckVecX = headBase0X - neckBase0X + neckFollowX;
    const neckVecY = (headBase0Y - neckBase0Y) * neckLenScale;
    const [liveHeadPivotX, liveHeadPivotY] = rotate2D(
      liveNeckBaseX + neckVecX,
      liveNeckBaseY + neckVecY,
      liveNeckBaseX,
      liveNeckBaseY,
      liveBodyRollAtNeck + neckRoll
    );
    const totalHeadRoll = liveBodyRollAtNeck + azRad * 0.78;

    // ------------------------------------------------------------------
    // 3. SHARED ARTICULATED ARM FORWARD KINEMATICS (Upper → Sleeve → Chain!)
    // ------------------------------------------------------------------
    const evalArmTransform = (
      xIn: number,
      yIn: number,
      isLeft: boolean,
      shX: number,
      shY: number,
      elbowX: number,
      elbowY: number,
      applyElbow: boolean,
      vNorm: number
    ): [number, number] => {
      const armParam = isLeft ? p.ParamArmL : p.ParamArmR;
      const breathSwing = (breath - 0.5) * 0.042 * (isLeft ? -1 : 1);
      const physicsSwing = p.ParamSkirtSway * 0.042 + bzRad * 0.16;
      const manualSwing = armParam * 0.32 * (isLeft ? -1 : 1);
      const upperRot = breathSwing + physicsSwing + manualSwing;

      let x = xIn;
      let y = yIn;
      if (applyElbow) {
        const elbowRot = p.ParamRibbonSway * 0.065 + armParam * 0.12 * (isLeft ? -1 : 1);
        const cuffWeight = Math.pow(vNorm, 1.55);
        x += p.ParamRibbonSway * 5.0 * cuffWeight;
        [x, y] = rotate2D(x, y, elbowX, elbowY, elbowRot);
      }

      [x, y] = rotate2D(x, y, shX, shY, upperRot);
      const [liveShX, liveShY] = evalBodyPoint(shX, shY, 1.0, true);
      const shRoll = bzRad * 0.46 * Math.pow(calcUpperW(shY), 1.32);
      const [rxArm, ryArm] = rotate2D(x - shX, y - shY, 0, 0, shRoll);
      return [liveShX + rxArm, liveShY + ryArm];
    };

    const base = part.basePositions;
    const dst = part.deformedPositions;
    const uvs = part.uvs;
    const b = part.meta.bounds;

    let opacity = part.meta.opacity;
    let ledGlow = 0;
    let cheekBlush = 0;
    let sparkleBoost = 0;

    const openL = Math.max(0, Math.min(1.25, p.ParamEyeLOpen));
    const openR = Math.max(0, Math.min(1.25, p.ParamEyeROpen));
    const smileL = Math.max(0, Math.min(1, p.ParamEyeLSmile));
    const smileR = Math.max(0, Math.min(1, p.ParamEyeRSmile));
    const starry = Math.max(0, Math.min(1, p.ParamEyeStarry));
    const mouthOpen = Math.max(0, Math.min(1, p.ParamMouthOpenY));
    const mouthForm = Math.max(-1, Math.min(1, p.ParamMouthForm));
    const mouthFunnel = Math.max(0, Math.min(1, p.ParamMouthFunnel));
    const mouthPucker = Math.max(0, Math.min(1, p.ParamMouthPucker));
    const mouthX = Math.max(-1, Math.min(1, p.ParamMouthX));
    const cheekPuff = Math.max(0, Math.min(1, p.ParamCheekPuff));

    // Tight smoothstep for crisp zero-ghosting blink switch (no muddy double-eyelash overlap!)
    const smoothstep = (e0: number, e1: number, x: number): number => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const closedFactorL = Math.max(
      smoothstep(0.11, 0.04, openL),
      smileL > 0.78 && openL < 0.22 ? smoothstep(0.22, 0.10, openL) : 0
    );
    const closedFactorR = Math.max(
      smoothstep(0.11, 0.04, openR),
      smileR > 0.78 && openR < 0.22 ? smoothstep(0.22, 0.10, openR) : 0
    );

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

    // 3-Mode Mouth Crossfade
    const poutBlend = Math.max(
      0,
      Math.min(1, Math.max((mouthPucker - 0.30) * 2.2, (mouthFunnel - 0.42) * 2.1))
    );
    const openAlpha = Math.max(0, Math.min(1, (mouthOpen - 0.06) * 6.5));

    if (id === 'mouth_closed') opacity *= Math.max(0, Math.min(1, 1 - (mouthOpen - 0.04) * 7.0));
    if (id === 'mouth_pout') opacity *= openAlpha * poutBlend;
    if (
      id === 'mouth_cavity' ||
      id === 'mouth_tongue' ||
      id === 'mouth_teeth' ||
      id === 'mouth_lip_open'
    ) {
      opacity *= openAlpha * (1 - poutBlend * 0.96);
    }
    if (id === 'mouth_teeth') {
      // Never show teeth when smiling (either mouth-corner smile or eye-smile active)
      const smileTeethSuppress = Math.max(
        smoothstep(0.26, 0.50, mouthForm),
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

    // Helper: 2.5D head-space transform anchored strictly to (liveHeadPivotX, liveHeadPivotY)
    const applyHeadTransform = (
      x: number,
      y: number,
      depthParallaxX: number,
      depthParallaxY: number,
      perspScale = 0.055
    ): [number, number] => {
      let rx = x - headBase0X + ax * 11.5 * depthParallaxX;
      let ry = y - headBase0Y - ay * 8.2 * depthParallaxY;
      const shrinkX = 1 - Math.abs(ax) * perspScale;
      const symCurveY = -Math.pow(rx / 140, 2) * ay * 1.8 * depthParallaxX;
      rx = rx * shrinkX;
      ry = ry + symCurveY;
      const [rotX, rotY] = rotate2D(rx, ry, 0, 0, totalHeadRoll);
      return [liveHeadPivotX + rotX, liveHeadPivotY + rotY];
    };

    // Helper: 3-tier anatomical neck deformation
    const neckCollarY = neckBase0Y + 12;
    const applyNeckDeform = (xIn: number, yIn: number): [number, number] => {
      const neckSpan = Math.max(24, neckCollarY - headBase0Y);
      const neckT = Math.max(0, Math.min(1.4, (neckCollarY - yIn) / neckSpan));
      if (neckT <= 0.0001) {
        return evalBodyPoint(xIn, yIn, 1.0, true);
      }
      const clampedT = Math.min(1, neckT);
      const smoothW = clampedT * clampedT * (3 - 2 * clampedT);
      const overTab = Math.max(0, neckT - 1);

      let lx = xIn - neckBase0X;
      let ly = yIn - neckBase0Y;
      const tabTaper = 1 - overTab * (0.14 + Math.abs(ax) * 0.16);
      lx *= tabTaper;
      ly *= 1 + ay * 0.14 * clampedT;
      lx += neckFollowX * smoothW;

      const localBend = neckRoll * smoothW + azRad * 0.36 * overTab;
      const [bxLocal, byLocal] = rotate2D(lx, ly, 0, 0, localBend);
      const [rootX, rootY] = evalBodyPoint(neckBase0X, neckBase0Y, 1.0, true);
      const [finalDx, finalDy] = rotate2D(bxLocal, byLocal, 0, 0, liveBodyRollAtNeck);
      return [rootX + finalDx, rootY + finalDy];
    };

    // Precompute 4x4 Cubic Bezier Warp Grids for face_base, back hair layers & ruffled skirt tiers!
    if (id === 'face_base') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const puffX = cheekPuff * 8.5;
      const jawDrop = mouthOpen * 4.2;
      const turnCheek = ax * 4.5;
      const smileCheek = Math.max(
        0,
        Math.min(1, (smileL + smileR) * 0.35 + Math.max(0, mouthForm - 0.25) * 0.45)
      );
      this.warpDx[8] = -puffX - smileCheek * 2.0 + turnCheek * 0.65;
      this.warpDx[9] = -puffX * 0.3 - smileCheek * 0.6 + turnCheek;
      this.warpDx[10] = puffX * 0.3 + smileCheek * 0.6 + turnCheek;
      this.warpDx[11] = puffX + smileCheek * 2.0 + turnCheek * 0.65;
      this.warpDy[8] = cheekPuff * 2.0 - smileCheek * 1.5;
      this.warpDy[9] = -smileCheek * 1.1;
      this.warpDy[10] = -smileCheek * 1.1;
      this.warpDy[11] = cheekPuff * 2.0 - smileCheek * 1.5;
      this.warpDx[12] = -puffX * 0.4 + turnCheek * 0.22;
      this.warpDx[13] = turnCheek * 0.18;
      this.warpDx[14] = turnCheek * 0.18;
      this.warpDx[15] = puffX * 0.4 + turnCheek * 0.22;
      this.warpDy[13] = jawDrop - smileCheek * 0.5;
      this.warpDy[14] = jawDrop - smileCheek * 0.5;
    } else if (id === 'back_hair_center' || id === 'back_hair_outer_R' || id === 'back_hair_outer_L') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const outerBoost = id === 'back_hair_center' ? 0.78 : 1.18;
      const sideBias = id === 'back_hair_outer_R' ? -1 : id === 'back_hair_outer_L' ? 1 : 0;
      const s1 = p.ParamHairBack1 * 18 * outerBoost;
      const s2 = p.ParamHairBack2 * 36 * outerBoost;
      const breathSpread = breath * 5.5;
      for (let c = 0; c < 4; c++) {
        const side = id === 'back_hair_center' ? (c - 1.5) / 1.5 : sideBias * (0.4 + (id === 'back_hair_outer_L' ? c / 3 : (3 - c) / 3) * 0.7);
        this.warpDx[4 + c] = s1 * 0.48;
        this.warpDx[8 + c] = s1 * 0.95 + side * breathSpread * 0.55;
        this.warpDx[12 + c] = s2 + side * breathSpread;
        this.warpDy[8 + c] = -Math.abs(s1) * 0.12;
        this.warpDy[12 + c] = -Math.abs(s2) * 0.18;
      }
    } else if (id === 'skirt_ruffle_lower' || id === 'skirt_ruffle_upper') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const tierMult = id === 'skirt_ruffle_lower' ? 1.15 : 0.72;
      const sway1 = p.ParamSkirtSway * 15 * tierMult;
      const sway2 = p.ParamSkirtSway * 32 * tierMult;
      const flare = Math.abs(p.ParamSkirtSway) * 14 * tierMult + breath * 3.5;
      for (let c = 0; c < 4; c++) {
        const side = (c - 1.5) / 1.5;
        this.warpDx[4 + c] = sway1 * 0.45 + side * flare * 0.25;
        this.warpDx[8 + c] = sway1 * 0.95 + side * flare * 0.65;
        this.warpDx[12 + c] = sway2 + side * flare;
        this.warpDy[8 + c] = -Math.abs(sway1) * 0.12 - side * p.ParamSkirtSway * 3.0;
        this.warpDy[12 + c] = -Math.abs(sway2) * 0.18 - side * p.ParamSkirtSway * 5.2;
      }
    }

    const mouthScaleX = 0.88 + mouthForm * 0.26 - mouthFunnel * 0.30 - mouthPucker * 0.36;
    const mouthScaleY = 0.26 + mouthOpen * 0.90 + mouthFunnel * 0.22 - mouthPucker * 0.15;
    const mouthShiftX = mouthX * 4.5;

    const sharedEyeLCx = manifest.eyeLCenter[0] * W;
    const sharedEyeLCy = manifest.eyeLCenter[1] * H;
    const sharedEyeRCx = manifest.eyeRCenter[0] * W;
    const sharedEyeRCy = manifest.eyeRCenter[1] * H;

    const armRSh = [338, 355];
    const armREl = [286, 466];
    const armLSh = [494, 355];
    const armLEl = [546, 466];

    for (let i = 0; i < base.length; i += 2) {
      const bx0 = base[i];
      const by0 = base[i + 1];
      const u = uvs[i];
      const v = uvs[i + 1];

      let x = bx0;
      let y = by0;

      if (id === 'shoe_R' || id === 'shoe_L') {
        // Planted firmly on the ground with minimal weight-shift follow
        [x, y] = evalBodyPoint(x, y, 0.35, false);
      } else if (id === 'leg_R' || id === 'leg_L' || id === 'hip_shorts') {
        [x, y] = evalBodyPoint(x, y, 0.95, false);
      } else if (id === 'neck_body') {
        if (by0 < neckCollarY) {
          [x, y] = applyNeckDeform(x, y);
        } else {
          [x, y] = evalBodyPoint(x, y, 1.0, true);
        }
      } else if (id === 'neck_shadow') {
        [x, y] = applyNeckDeform(x + ax * 3.2, y - ay * 3.0);
      } else if (id === 'torso_bodice') {
        const chestBell = Math.sin(Math.min(1, Math.max(0, (by0 - neckCollarY) / 170)) * Math.PI);
        x += (u - 0.5) * chestBell * breath * 3.8;
        [x, y] = evalBodyPoint(x, y, 1.02, true);
      } else if (id === 'waist_belt') {
        x += (u - 0.5) * breath * 2.2;
        [x, y] = evalBodyPoint(x, y, 1.04, true);
      } else if (id === 'chest_star_brooch') {
        const px = part.meta.pivot[0] * W;
        const py = part.meta.pivot[1] * H;
        const twinkle = 1 + 0.014 * Math.sin(timeSec * 2.8);
        x = px + (x - px) * twinkle;
        y = py + (y - py) * twinkle - breath * 1.4;
        [x, y] = evalBodyPoint(x, y, 1.06, true);
      } else if (id === 'tail') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const happyAmp = 1 + (smileL + smileR) * 0.48;
        const ambientWag = Math.sin(this.tailPhase) * (0.08 * happyAmp);
        const wagAngle = ambientWag + p.ParamRibbonSway * 0.16 + p.ParamSkirtSway * 0.10;
        const tipDist = Math.min(1, Math.hypot(x - rootX, y - rootY) / 210);
        const tipCurve = Math.pow(tipDist, 1.4);
        y -= Math.sin(this.tailPhase * 1.45) * 3.0 * tipCurve * happyAmp;
        x += p.ParamRibbonSway * 13 * tipCurve;
        [x, y] = rotate2D(x, y, rootX, rootY, wagAngle * (0.35 + 0.65 * tipCurve));
        [x, y] = evalBodyPoint(x, y, 0.92, false);
      } else if (id === 'cape_center' || id === 'cape_wing_R' || id === 'cape_wing_L') {
        const isWing = id !== 'cape_center';
        const wingSign = id === 'cape_wing_R' ? -1 : id === 'cape_wing_L' ? 1 : 0;
        const billow = Math.pow(v, 1.55);
        const spread = (isWing ? wingSign * (breath * 5.2 + Math.abs(bx) * 4.5) : (u - 0.5) * breath * 4.0) * (0.2 + v * 0.8);
        const hemSway = (p.ParamSkirtSway * 16 + p.ParamRibbonSway * (isWing ? 11 : 4)) * billow;
        x += spread + hemSway;
        y -= Math.abs(p.ParamSkirtSway) * 3.5 * billow;
        [x, y] = evalBodyPoint(x, y, 0.96, true);
      } else if (id === 'skirt_ruffle_lower' || id === 'skirt_ruffle_upper') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx * 0.62;
        y += wdy * 0.62;
        [x, y] = evalBodyPoint(x, y, 1.02, true);
      } else if (id === 'skirt_panel_R' || id === 'skirt_panel_L' || id === 'skirt_apron_center') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const sideMult = id === 'skirt_apron_center' ? 0.65 : 1.0;
        const tipPow = Math.pow(v, 1.45);
        x += p.ParamSkirtSway * 12 * sideMult * tipPow;
        y -= Math.abs(p.ParamSkirtSway) * 2.2 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamSkirtSway * 0.055 * sideMult);
        [x, y] = evalBodyPoint(x, y, 1.04, true);
      } else if (id === 'skirt_strap_R' || id === 'skirt_strap_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.5);
        x += p.ParamRibbonSway * 18 * tipPow + p.ParamSkirtSway * 7 * v;
        y -= Math.abs(p.ParamRibbonSway) * 3.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamRibbonSway * 0.11 + p.ParamSkirtSway * 0.04);
        [x, y] = evalBodyPoint(x, y, 1.06, true);
      } else if (id === 'waist_charm_R' || id === 'waist_charm_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.45);
        x += p.ParamRibbonSway * 15 * tipPow + p.ParamSkirtSway * 6 * v;
        y -= Math.abs(p.ParamRibbonSway) * 2.8 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamRibbonSway * 0.13 + p.ParamSkirtSway * 0.045);
        [x, y] = evalBodyPoint(x, y, 1.07, true);
      } else if (id === 'arm_R_upper') {
        [x, y] = evalArmTransform(x, y, false, armRSh[0], armRSh[1], armREl[0], armREl[1], false, v);
      } else if (id === 'arm_L_upper') {
        [x, y] = evalArmTransform(x, y, true, armLSh[0], armLSh[1], armLEl[0], armLEl[1], false, v);
      } else if (id === 'arm_R_sleeve_hand') {
        [x, y] = evalArmTransform(x, y, false, armRSh[0], armRSh[1], armREl[0], armREl[1], true, v);
      } else if (id === 'arm_L_sleeve_hand') {
        [x, y] = evalArmTransform(x, y, true, armLSh[0], armLSh[1], armLEl[0], armLEl[1], true, v);
      } else if (id === 'sleeve_chain_R' || id === 'sleeve_chain_L') {
        const isLeft = id === 'sleeve_chain_L';
        const anchorX = part.meta.pivot[0] * W;
        const anchorY = part.meta.pivot[1] * H;
        const sh = isLeft ? armLSh : armRSh;
        const el = isLeft ? armLEl : armREl;
        // Apply light pendulum swing around sleeve attachment point BEFORE arm FK!
        const tipPow = Math.pow(v, 1.4);
        x += p.ParamRibbonSway * 16 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 3.0 * tipPow;
        [x, y] = rotate2D(x, y, anchorX, anchorY, p.ParamRibbonSway * 0.16);
        [x, y] = evalArmTransform(x, y, isLeft, sh[0], sh[1], el[0], el[1], true, 0.35);
      } else if (id === 'back_hair_center' || id === 'back_hair_outer_R' || id === 'back_hair_outer_L') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx * 0.85;
        y += wdy * 0.85;
        [x, y] = applyHeadTransform(x, y, -0.26, -0.18, 0.038);
      } else if (id === 'cat_ear_L' || id === 'cat_ear_R') {
        const isLeft = id === 'cat_ear_L';
        const earPivotX = part.meta.pivot[0] * W;
        const earPivotY = part.meta.pivot[1] * H;
        const perk = ((smileL + smileR) * 0.5 * 0.095 + p.ParamCatEarBounce * 0.11) * (isLeft ? 1 : -1);
        const squash = 1 + p.ParamCatEarBounce * 0.042;
        y = earPivotY + (y - earPivotY) * squash;
        [x, y] = rotate2D(x, y, earPivotX, earPivotY, perk);
        const sideFactor = isLeft ? 1 : -1;
        x = earPivotX + (x - earPivotX) * (1 + ax * sideFactor * 0.05);
        [x, y] = applyHeadTransform(x, y, 0.50, 0.54, 0.048);
      } else if (id === 'ribbon_R' || id === 'ribbon_L') {
        const isLeft = id === 'ribbon_L';
        const sideSign = isLeft ? 1 : -1;
        const rpX = part.meta.pivot[0] * W;
        const rpY = part.meta.pivot[1] * H;
        const bounce = p.ParamCatEarBounce * 0.065 + p.ParamHairSide1 * 0.055;
        x = rpX + (x - rpX) * Math.max(0.84, 1 + ax * sideSign * 0.07);
        [x, y] = rotate2D(x, y, rpX, rpY, bounce * sideSign);
        [x, y] = applyHeadTransform(x, y, 0.44, 0.48, 0.046);
      } else if (id === 'earring_R' || id === 'earring_L') {
        const epX = part.meta.pivot[0] * W;
        const epY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.35);
        // Gravity counter-rotation + lively hair/head inertia sway!
        const swingRad = -totalHeadRoll * 0.65 + p.ParamHairSide1 * 0.16 + p.ParamRibbonSway * 0.10;
        x += p.ParamHairSide2 * 6.5 * tipPow;
        [x, y] = rotate2D(x, y, epX, epY, swingRad);
        [x, y] = applyHeadTransform(x, y, 0.52, 0.50, 0.048);
      } else if (id === 'star_hairpin') {
        const pinX = part.meta.pivot[0] * W;
        const pinY = part.meta.pivot[1] * H;
        const bob = p.ParamAhoge * 0.08 + p.ParamCatEarBounce * 0.055 + ((smileL + smileR) * 0.5) * 0.05;
        const twinkleScale = 1 + 0.018 * Math.sin(timeSec * 3.0) + Math.abs(p.ParamCatEarBounce) * 0.02;
        x = pinX + (x - pinX) * twinkleScale;
        y = pinY + (y - pinY) * twinkleScale;
        [x, y] = rotate2D(x, y, pinX, pinY, bob);
        [x, y] = applyHeadTransform(x, y, 0.62, 0.60, 0.048);
      } else if (id === 'ahoge') {
        const ahX = part.meta.pivot[0] * W;
        const ahY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(1 - v, 1.35);
        const bob = p.ParamAhoge * 0.22 + ((smileL + smileR) * 0.5) * 0.08;
        x += p.ParamAhoge * 9.0 * tipPow;
        [x, y] = rotate2D(x, y, ahX, ahY, bob);
        [x, y] = applyHeadTransform(x, y, 0.58, 0.60, 0.048);
      } else if (id === 'face_base') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx;
        y += wdy;
        const chinLock = 1 - Math.pow(Math.max(0, (v - 0.64) / 0.36), 1.5) * 0.58;
        [x, y] = applyHeadTransform(x, y, 0.46 * chinLock, 0.42 * chinLock, 0.048);
      } else if (id === 'nose_dot') {
        [x, y] = applyHeadTransform(x, y, 0.78, 0.72, 0.048);
      } else if (id === 'eye_L_sclera' || id === 'eye_R_sclera') {
        const isLeft = id === 'eye_L_sclera';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.max(0, Math.min(1, 1 - open));
        const wideAmt = Math.max(0, open - 1);
        const upperArch = evalBezierPath1D(tEye, 0.34, 1.04, 1.04, 0.34);
        const lowerArch = evalBezierPath1D(tEye, 0.16, 1.0, 1.0, 0.16);
        const upperDrop = closeAmt * 13.8 * upperArch - wideAmt * 2.2 * upperArch - smile * 0.45 * upperArch;
        const lowerLift = closeAmt * 3.6 * lowerArch + smile * 3.8 * lowerArch;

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

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_iris' || id === 'eye_R_iris') {
        const isLeft = id === 'eye_L_iris';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const irisCx = isLeft ? sharedEyeLCx : sharedEyeRCx;
        const irisCy = isLeft ? sharedEyeLCy : sharedEyeRCy;
        const apertureCx = isLeft ? 452.0 : 380.0;

        const gazeX = p.ParamEyeBallX * 5.2 + p.ParamEyeJellyX * 0.55;
        const gazeY = -p.ParamEyeBallY * 3.2 + p.ParamEyeJellyY * 0.45 - smile * 0.45;
        const pupilScale = open > 1.02 ? 1 - (open - 1.02) * 0.12 : 1.0;
        const jellySquashX = 1 + p.ParamEyeJellyX * 0.022 - p.ParamEyeJellyY * 0.015;
        const jellySquashY = 1 - p.ParamEyeJellyX * 0.015 + p.ParamEyeJellyY * 0.024;

        x = irisCx + (x - irisCx) * pupilScale * jellySquashX + gazeX;
        y = irisCy + (y - irisCy) * pupilScale * jellySquashY + gazeY;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_highlight_main' || id === 'eye_R_highlight_main') {
        const isLeft = id === 'eye_L_highlight_main';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const irisCx = isLeft ? sharedEyeLCx : sharedEyeRCx;
        const irisCy = isLeft ? sharedEyeLCy : sharedEyeRCy;
        const apertureCx = isLeft ? 452.0 : 380.0;

        const gazeX = p.ParamEyeBallX * 5.2 + p.ParamEyeJellyX * 1.15;
        const gazeY = -p.ParamEyeBallY * 3.2 + p.ParamEyeJellyY * 0.95 - smile * 0.45;
        const blinkSquishY = 0.80 + Math.min(1, open) * 0.20;
        const blinkSpreadX = 1 + (1 - Math.min(1, open)) * 0.08;

        x = irisCx + (x - irisCx) * blinkSpreadX + gazeX;
        y = irisCy + (y - irisCy) * blinkSquishY + gazeY;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_highlight_sub' || id === 'eye_R_highlight_sub') {
        const isLeft = id === 'eye_L_highlight_sub';
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        x += p.ParamEyeBallX * 5.2 + p.ParamEyeJellyX * 0.85;
        y += -p.ParamEyeBallY * 3.2 + p.ParamEyeJellyY * 0.75 - smile * 0.45;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_starry' || id === 'eye_R_starry') {
        const isLeft = id === 'eye_L_starry';
        const smile = isLeft ? smileL : smileR;
        const irisCx = isLeft ? sharedEyeLCx : sharedEyeRCx;
        const irisCy = isLeft ? sharedEyeLCy : sharedEyeRCy;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const twinkle = 0.90 + 0.07 * Math.sin(timeSec * 4.5 + (isLeft ? 0.8 : 0));
        const starRot = Math.sin(timeSec * 2.2 + (isLeft ? 0.5 : 0)) * 0.07;
        const gazeX = p.ParamEyeBallX * 5.2 + p.ParamEyeJellyX * 0.95;
        const gazeY = -p.ParamEyeBallY * 3.2 + p.ParamEyeJellyY * 0.80 - smile * 0.45;

        x = irisCx + (x - irisCx) * twinkle;
        y = irisCy + (y - irisCy) * twinkle;
        [x, y] = rotate2D(x, y, irisCx, irisCy, starRot);
        x += gazeX;
        y += gazeY;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_lashes_upper' || id === 'eye_R_lashes_upper') {
        const isLeft = id === 'eye_L_lashes_upper';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.max(0, Math.min(1, 1 - open));
        const wideAmt = Math.max(0, open - 1);
        const upperArch = evalBezierPath1D(tEye, 0.34, 1.04, 1.04, 0.34);
        y += closeAmt * 13.8 * upperArch - wideAmt * 2.2 * upperArch - smile * 0.45 * upperArch;

        // Gentle outer cat-eye wing micro-flutter (restrained so the sleek tail stays smooth!)
        const outerT = isLeft ? tEye : 1 - tEye;
        const wingWeight = smoothstep(0.60, 1.0, outerT);
        y += p.ParamLashWiggle * 0.45 * wingWeight;
        x += p.ParamLashWiggle * 0.16 * wingWeight * (isLeft ? 1 : -1);

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_lashes_lower' || id === 'eye_R_lashes_lower') {
        const isLeft = id === 'eye_L_lashes_lower';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.max(0, Math.min(1, 1 - open));
        const lowerArch = evalBezierPath1D(tEye, 0.16, 1.0, 1.0, 0.16);
        y -= closeAmt * 3.6 * lowerArch + smile * 3.8 * lowerArch;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_crease' || id === 'eye_R_crease') {
        const isLeft = id === 'eye_L_crease';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        const closeAmt = Math.max(0, Math.min(1, 1 - open));
        const wideAmt = Math.max(0, open - 1);
        const upperArch = evalBezierPath1D(tEye, 0.34, 1.04, 1.04, 0.34);
        y += (closeAmt * 13.8 * upperArch - wideAmt * 2.2 * upperArch - smile * 0.45 * upperArch) * 0.78;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'eye_L_closed' || id === 'eye_R_closed') {
        const isLeft = id === 'eye_L_closed';
        const smile = isLeft ? smileL : smileR;
        const apertureCx = isLeft ? 452.0 : 380.0;
        const eyeXMin = isLeft ? 433.0 : 356.0;
        const eyeXMax = isLeft ? 476.0 : 399.0;
        const tEye = Math.max(0, Math.min(1, (x - eyeXMin) / (eyeXMax - eyeXMin)));

        // Neutral blink sits low/relaxed (~241); happy smile arches gracefully upward (~235.5)
        const arch = evalBezierPath1D(tEye, 0.24, 1.05, 1.05, 0.24);
        y += (0.76 - smile) * 4.8 * arch;

        const sideSign = isLeft ? 1 : -1;
        x = apertureCx + (x - apertureCx) * (1 - Math.max(0, -ax * sideSign) * 0.08);
        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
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
        [x, y] = rotate2D(x, y, cx, cy, angleRad);
        y -= browY * 6.8;

        [x, y] = applyHeadTransform(x, y, 0.68, 0.64, 0.048);
      } else if (id === 'mouth_closed') {
        const cx = 416.0;
        const tMouth = Math.max(0, Math.min(1, (x - 406.0) / 20.0));
        const s = (tMouth - 0.5) * 2.0; // -1 at left corner, 0 at center, +1 at right corner
        const smileAmt = Math.max(0, Math.min(1, (mouthForm - 0.22) / 0.78));
        const frownAmt = Math.max(0, Math.min(1, (0.22 - mouthForm) / 1.22));
        const widthFactor = Math.max(0.58, 0.96 + smileAmt * 0.14 - frownAmt * 0.10 - mouthPucker * 0.26);

        x = cx + (x - cx) * widthFactor + mouthShiftX;
        if (smileAmt > 0.001) {
          // Option B: refined gentle cat-mouth (ω) smile — corners lift smoothly, subtle soft dip on lobes
          const sinPi = Math.sin(s * Math.PI);
          y += (-2.5 * s * s + 1.40 * sinPi * sinPi) * smileAmt;
        }
        if (frownAmt > 0.001) {
          y += 2.3 * s * s * frownAmt;
        }
        y -= mouthX * s * 1.6;

        [x, y] = applyHeadTransform(x, y, 0.64, 0.58, 0.048);
      } else if (id === 'mouth_pout') {
        const cx = b.x + b.w * 0.5;
        const cy = b.y + b.h * 0.5;
        const poutScaleX = 0.78 + mouthFunnel * 0.34 - mouthPucker * 0.14;
        const poutScaleY = 0.60 + mouthOpen * 0.58 + mouthFunnel * 0.14 - mouthPucker * 0.08;
        x = cx + (x - cx) * poutScaleX + mouthShiftX * 0.85;
        y = cy + (y - cy) * poutScaleY;
        [x, y] = applyHeadTransform(x, y, 0.64, 0.58, 0.048);
      } else if (id === 'mouth_cavity' || id === 'mouth_lip_open') {
        const cx = 416.0;
        const topY = 272.2;
        const tMouth = Math.max(0, Math.min(1, (x - 403.5) / 25.0));
        const s = (tMouth - 0.5) * 2.0;
        const vLip = Math.max(0, Math.min(1, (y - 271.5) / 16.5));
        const cornerLift = s * s * (1 - vLip * 0.62);
        x = cx + (x - cx) * Math.max(0.45, mouthScaleX) + mouthShiftX;
        y = topY + (y - topY) * mouthScaleY - mouthForm * 2.5 * cornerLift;
        y -= mouthX * s * 1.5;

        [x, y] = applyHeadTransform(x, y, 0.64, 0.58, 0.048);
      } else if (id === 'mouth_teeth') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.22;
        x = cx + (x - cx) * Math.max(0.55, mouthScaleX * 0.92) + mouthShiftX * 0.85;
        y = topY + (y - topY) * (0.55 + mouthOpen * 0.45) - mouthForm * 1.1;

        [x, y] = applyHeadTransform(x, y, 0.64, 0.58, 0.048);
      } else if (id === 'mouth_tongue') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.15;
        x = cx + (x - cx) * Math.max(0.5, mouthScaleX * 0.95) + mouthShiftX * 0.8;
        y = topY + (y - topY) * (0.40 + mouthOpen * 0.78) + mouthOpen * 2.0 + mouthPucker * 1.4;

        [x, y] = applyHeadTransform(x, y, 0.64, 0.58, 0.048);
      } else if (id === 'hair_side_R' || id === 'hair_side_L') {
        const isLeft = id === 'hair_side_L';
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const midW = Math.sin(v * Math.PI * 0.85);
        const tipW = Math.pow(v, 1.75);
        const asym = isLeft ? 1.04 : 0.96;
        const swayX = (p.ParamHairSide1 * 9.5 * midW + p.ParamHairSide2 * 16 * tipW) * asym;
        const liftY = -Math.abs(p.ParamHairSide2) * 3.2 * tipW;
        x += swayX;
        y += liftY;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamHairSide1 * 0.05);

        const sideSign = isLeft ? 1 : -1;
        const parallaxX = 0.58 + ax * sideSign * 0.05;
        [x, y] = applyHeadTransform(x, y, parallaxX, 0.56, 0.048);
      } else if (id === 'hair_bangs') {
        const tipW = Math.pow(Math.max(0, (v - 0.24) / 0.76), 1.65);
        x += p.ParamHairFront * 9.0 * tipW;
        y -= Math.abs(p.ParamHairFront) * 1.6 * tipW;
        [x, y] = applyHeadTransform(x, y, 0.62, 0.58, 0.048);
      }

      dst[i] = x;
      dst[i + 1] = y;
    }

    return { opacity, ledGlow, cheekBlush, sparkleBoost };
  }

  private drawPartMesh(
    part: LoadedPart,
    opacity: number,
    ledGlow: number,
    cheekBlush: number,
    sparkleBoost: number,
    mode: 0 | 1 | 2 | 3,
    offsetX = 0,
    offsetY = 0
  ): void {
    const gl = this.gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, part.vertexBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.deformedPositions);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, part.uvBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, part.texture);
    gl.uniform1i(this.uTex, 0);
    gl.uniform2f(this.uOffsetPx, offsetX, offsetY);
    gl.uniform1f(this.uOpacity, opacity);
    gl.uniform1f(this.uAlphaCutoff, 0.32);
    gl.uniform1f(this.uLedGlow, ledGlow);
    gl.uniform1f(this.uCheekBlush, cheekBlush);
    gl.uniform1f(this.uSparkleBoost, sparkleBoost);
    gl.uniform1i(this.uMode, mode);

    if (mode === 1) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.wireIndexBuffer);
      gl.drawElements(gl.LINES, part.wireIndexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.indexBuffer);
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
    const renderDt =
      this.lastRenderTimeSec < 0
        ? 0.016
        : Math.min(0.05, Math.max(0.001, timeSec - this.lastRenderTimeSec));
    this.lastRenderTimeSec = timeSec;
    const smileAvg = Math.max(0, Math.min(1, (params.ParamEyeLSmile + params.ParamEyeRSmile) * 0.5));
    this.tailPhase += renderDt * (2.2 + smileAvg * 1.15);

    const states = new Map<
      string,
      { opacity: number; ledGlow: number; cheekBlush: number; sparkleBoost: number }
    >();
    for (const part of this.parts) {
      states.set(part.meta.id, this.deformPart(part, params, manifest, timeSec));
    }

    const axNorm = params.ParamAngleX / 30;
    const bangsPart = this.partMap.get('hair_bangs');

    for (const part of this.parts) {
      if (!part.meta.visible) continue;
      const st = states.get(part.meta.id)!;
      if (st.opacity <= 0.004) continue;

      if (part.meta.clipBy) {
        const maskPart = this.partMap.get(part.meta.clipBy);
        const maskState = maskPart ? states.get(maskPart.meta.id) : null;
        if (maskPart && maskPart.meta.visible && maskState && maskState.opacity > 0.01) {
          gl.enable(gl.STENCIL_TEST);
          gl.clear(gl.STENCIL_BUFFER_BIT);
          gl.colorMask(false, false, false, false);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
          this.drawPartMesh(maskPart, 1, 0, 0, 0, 2);

          gl.colorMask(true, true, true, true);
          gl.stencilFunc(gl.EQUAL, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, 0);
          gl.disable(gl.STENCIL_TEST);
        }
      } else {
        this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, 0);
      }

      // Anime Pass 1: Subtle Forehead Cast Shadow from Bangs (clipped strictly inside face_base!)
      if (part.meta.id === 'face_base' && bangsPart && bangsPart.meta.visible) {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 2);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.drawPartMesh(bangsPart, 0.12 * bangsPart.meta.opacity, 0, 0, 0, 3, -axNorm * 2.5, 5);
        gl.disable(gl.STENCIL_TEST);
      }

      // Anime Pass 2: Crisp Translucent "透眉 & 透眼尾" Over-Bangs Pass (matches master_front.png cat-eye tips!)
      if (part.meta.id === 'hair_bangs') {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 2);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

        const overBangsLayers: Array<[string, number]> = [
          ['brow_R', 0.65],
          ['brow_L', 0.65],
          ['eye_R_lashes_upper', 0.72],
          ['eye_L_lashes_upper', 0.72],
          ['eye_R_closed', 0.72],
          ['eye_L_closed', 0.72],
        ];
        for (const [bid, mult] of overBangsLayers) {
          const bp = this.partMap.get(bid);
          const bst = bp ? states.get(bid) : null;
          if (bp && bp.meta.visible && bst && bst.opacity > 0.02) {
            this.drawPartMesh(bp, bst.opacity * mult, 0, 0, 0, 0);
          }
        }

        gl.disable(gl.STENCIL_TEST);
      }
    }

    if (options.showMeshWireframe) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const part of this.parts) {
        if (!part.meta.visible) continue;
        const st = states.get(part.meta.id)!;
        if (st.opacity <= 0.05) continue;
        this.drawPartMesh(part, 0.45, 0, 0, 0, 1);
      }
    }
  }

  public captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  public dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    for (const p of this.parts) {
      gl.deleteTexture(p.texture);
      gl.deleteBuffer(p.vertexBuffer);
      gl.deleteBuffer(p.uvBuffer);
      gl.deleteBuffer(p.indexBuffer);
      gl.deleteBuffer(p.wireIndexBuffer);
    }
    gl.deleteProgram(this.program);
  }
}
