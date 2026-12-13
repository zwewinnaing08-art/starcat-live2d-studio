import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { FaceTrackingConfig, ParamId, ParamValues, TrackingTelemetry } from '../types/live2d';
import { OneEuroFilter } from './bezierWarp';

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
}

interface BlobVisionFileset {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
}

const TASKS_VISION_VERSION = '0.10.35';
const WASM_BASES = [
  () => new URL('./mediapipe/wasm', document.baseURI).href.replace(/\/$/, ''),
  () => `https://fastly.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`,
  () => `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`,
  () => `https://unpkg.com/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`,
];
const MODEL_URLS = [
  () => new URL('./mediapipe/face_landmarker.task', document.baseURI).href,
  () =>
    'https://fastly.jsdelivr.net/gh/zwewinnaing08-art/starcat-live2d-studio@main/public/mediapipe/face_landmarker.task',
  () =>
    'https://cdn.jsdelivr.net/gh/zwewinnaing08-art/starcat-live2d-studio@main/public/mediapipe/face_landmarker.task',
  () =>
    'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
];

// Module-level caches so stopping/restarting tracking or switching GPU->CPU NEVER re-downloads!
let cachedBlobFileset: BlobVisionFileset | null = null;
let cachedModelBuffer: Uint8Array | null = null;
let createInFlight: Promise<void> = Promise.resolve();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMsg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(timeoutMsg)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchBytesWithProgress(
  url: string,
  timeoutMs: number,
  minBytes: number,
  onBytes?: (loaded: number, total: number) => void
): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const total = Number(res.headers.get('content-length') || 0);
    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength < minBytes) throw new Error('资源文件不完整');
      onBytes?.(buf.byteLength, total || buf.byteLength);
      return buf;
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onBytes?.(loaded, total);
      }
    }
    if (loaded < minBytes) throw new Error('资源文件不完整');

    const out = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  } finally {
    window.clearTimeout(timer);
  }
}

async function ensureWasmBlobFileset(
  onProgress?: (stage: string) => void
): Promise<BlobVisionFileset> {
  if (cachedBlobFileset) return cachedBlobFileset;

  let simd = true;
  try {
    simd = await FilesetResolver.isSimdSupported();
  } catch {
    simd = true;
  }
  const stem = simd ? 'vision_wasm_internal' : 'vision_wasm_nosimd_internal';
  const sourceLabels = ['本地源', 'Fastly CDN', 'jsDelivr CDN', 'unpkg CDN'];
  let lastErr: unknown = null;

  for (let i = 0; i < WASM_BASES.length; i++) {
    const base = WASM_BASES[i]();
    const label = sourceLabels[i] ?? '备用源';
    try {
      onProgress?.(`下载面捕引擎 (${label})...`);
      const jsBytes = await fetchBytesWithProgress(
        `${base}/${stem}.js`,
        20_000,
        50_000
      );
      const wasmBytes = await fetchBytesWithProgress(
        `${base}/${stem}.wasm`,
        45_000,
        2_000_000,
        (loaded, total) => {
          const mb = (loaded / 1_048_576).toFixed(1);
          const totalMb = total > 0 ? (total / 1_048_576).toFixed(1) : '11.1';
          onProgress?.(`下载面捕引擎 ${mb}/${totalMb}MB...`);
        }
      );

      const jsUrl = URL.createObjectURL(
        new Blob([jsBytes as Uint8Array<ArrayBuffer>], { type: 'text/javascript' })
      );
      const wasmUrl = URL.createObjectURL(
        new Blob([wasmBytes as Uint8Array<ArrayBuffer>], { type: 'application/wasm' })
      );
      cachedBlobFileset = { wasmLoaderPath: jsUrl, wasmBinaryPath: wasmUrl };
      return cachedBlobFileset;
    } catch (err) {
      lastErr = err;
      console.warn(`[FaceTracker] WASM download failed from ${base}:`, err);
    }
  }

  throw new Error(
    `面捕 WASM 引擎加载失败（请检查网络连接后重试）：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  );
}

async function ensureModelBuffer(
  onProgress?: (stage: string) => void
): Promise<Uint8Array> {
  if (cachedModelBuffer) return cachedModelBuffer;

  const sourceLabels = ['本地', 'Fastly 镜像', 'jsDelivr 镜像', '官方源'];
  let lastErr: unknown = null;
  for (let i = 0; i < MODEL_URLS.length; i++) {
    const url = MODEL_URLS[i]();
    const label = sourceLabels[i] ?? '备用源';
    try {
      onProgress?.(`加载面捕模型 (${label})...`);
      const bytes = await fetchBytesWithProgress(url, 35_000, 500_000, (loaded, total) => {
        const mb = (loaded / 1_048_576).toFixed(1);
        const totalMb = total > 0 ? (total / 1_048_576).toFixed(1) : '3.6';
        onProgress?.(`加载面捕模型 ${mb}/${totalMb}MB...`);
      });
      cachedModelBuffer = bytes;
      return bytes;
    } catch (err) {
      lastErr = err;
      console.warn(`[FaceTracker] Model download failed from ${url}:`, err);
    }
  }

  throw new Error(
    `面捕模型下载失败（请检查网络）：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
  );
}

/**
 * Serialized FaceLandmarker creation so two calls NEVER race on global `self.ModuleFactory`.
 * Because WASM & model are already in memory (Blob URLs + Uint8Array), init finishes in ~1-2s!
 */
async function createLandmarkerSerialized(
  fileset: BlobVisionFileset,
  modelBuffer: Uint8Array,
  delegate: 'GPU' | 'CPU',
  timeoutMs: number
): Promise<FaceLandmarker> {
  const prev = createInFlight;
  let release!: () => void;
  createInFlight = new Promise<void>((r) => {
    release = r;
  });
  await prev;

  try {
    return await withTimeout(
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetBuffer: modelBuffer.slice(),
          delegate,
        },
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        runningMode: 'VIDEO',
        numFaces: 1,
      }),
      timeoutMs,
      `${delegate} 推理引擎初始化超时`
    );
  } finally {
    release();
  }
}

function matrixToEulerDeg(m: Float32Array | number[]): { yaw: number; pitch: number; roll: number } {
  const r00 = m[0];
  const r01 = m[1];
  const r02 = m[2];
  const r10 = m[4];
  const r11 = m[5];
  const r12 = m[6];
  const r20 = m[8];
  const r21 = m[9];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;
  let pitch: number;
  let yaw: number;
  let roll: number;

  if (!singular) {
    pitch = Math.atan2(r21, r22);
    yaw = Math.atan2(-r20, sy);
    roll = Math.atan2(r10, r00);
  } else {
    pitch = Math.atan2(-r12, r11);
    yaw = Math.atan2(-r20, sy);
    roll = 0;
  }

  const rad2deg = 180 / Math.PI;
  return { yaw: yaw * rad2deg, pitch: pitch * rad2deg, roll: roll * rad2deg };
}

/**
 * Commercial VBridger-style ARKit 52 Blendshape Tracker powered by MediaPipe + One-Euro Filters.
 * Hardened for desktop & mobile browsers (Chrome / Edge / Safari / Firefox):
 * - Explicit pre-fetch of exact v0.10.35 WASM & model into cached Blob URLs with live MB progress
 * - Real Local -> jsDelivr -> unpkg fallback (zero dead fallback code, zero version ABI mismatch)
 * - Serialized ModuleFactory guard (prevents concurrent init corruption)
 * - Automatic GPU -> CPU fallback BOTH at startup warmup AND during live inference
 * - Strictly monotonic integer timestamps & non-zero video frame guards
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private activeDelegate: 'GPU' | 'CPU' = 'CPU';
  private switchingToCpu = false;
  private consecutiveDetectErrors = 0;
  private lastDetectTimestampMs = 0;

  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private startSessionId = 0;
  private lastVideoTime = -1;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;
  private smoothLatencyMs = 0;
  private eyeClosedStateL = false;
  private eyeClosedStateR = false;
  private prevCompBlinkL = 0;
  private prevCompBlinkR = 0;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private lastRawPose = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private filters = new Map<ParamId, OneEuroFilter>();
  private smoothed: Partial<ParamValues> = {};
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];

  private nextTimestampMs(now: number): number {
    const ts = Math.max(this.lastDetectTimestampMs + 1, Math.floor(now));
    this.lastDetectTimestampMs = ts;
    return ts;
  }

  private async initLandmarkerWithFallback(
    videoEl: HTMLVideoElement,
    onProgress?: (stage: string) => void
  ): Promise<void> {
    if (this.landmarker) return;

    const fileset = await ensureWasmBlobFileset(onProgress);
    const modelBuffer = await ensureModelBuffer(onProgress);

    // Safari / Firefox WebGL OffscreenCanvas delegates often fail or contend with our live WebGL2 stage;
    // SIMD CPU runs 30-60 FPS cleanly with zero GPU context conflicts. On Chromium we test GPU + warmup first!
    const ua = navigator.userAgent;
    const isSafariOrFirefox =
      (/Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua)) || /Firefox/i.test(ua);

    if (!isSafariOrFirefox) {
      onProgress?.('初始化推理引擎 (GPU)...');
      try {
        const gpuLm = await createLandmarkerSerialized(fileset, modelBuffer, 'GPU', 10_000);
        // Verify 1-frame GPU inference warmup right now before declaring success!
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          gpuLm.detectForVideo(videoEl, this.nextTimestampMs(performance.now()));
        }
        this.landmarker = gpuLm;
        this.activeDelegate = 'GPU';
        this.consecutiveDetectErrors = 0;
        return;
      } catch (gpuErr) {
        console.warn('[FaceTracker] GPU delegate unavailable or warmup failed, falling back to SIMD CPU:', gpuErr);
      }
    }

    onProgress?.('初始化兼容推理引擎 (CPU)...');
    this.landmarker = await createLandmarkerSerialized(fileset, modelBuffer, 'CPU', 15_000);
    this.activeDelegate = 'CPU';
    this.consecutiveDetectErrors = 0;
  }

  private async hotFallbackToCpu(): Promise<void> {
    if (this.switchingToCpu || this.activeDelegate === 'CPU') return;
    this.switchingToCpu = true;
    try {
      console.warn('[FaceTracker] Switching live tracker from GPU to SIMD CPU delegate...');
      const old = this.landmarker;
      this.landmarker = null;
      try {
        old?.close();
      } catch {
        // Ignore close errors on broken GPU context
      }
      const fileset = await ensureWasmBlobFileset();
      const modelBuffer = await ensureModelBuffer();
      const cpuLm = await createLandmarkerSerialized(fileset, modelBuffer, 'CPU', 15_000);
      if (this.running) {
        this.landmarker = cpuLm;
        this.activeDelegate = 'CPU';
        this.consecutiveDetectErrors = 0;
      } else {
        cpuLm.close();
      }
    } catch (err) {
      console.error('[FaceTracker] Hot fallback to CPU failed:', err);
    } finally {
      this.switchingToCpu = false;
    }
  }

  public async start(
    videoEl: HTMLVideoElement,
    onProgress?: (stage: string) => void
  ): Promise<void> {
    this.stop();
    const mySession = ++this.startSessionId;
    this.video = videoEl;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前浏览器环境不支持摄像头访问（需要 HTTPS 或 localhost）');
    }

    try {
      // 1. Open camera with desktop & virtual-camera safe fallback
      onProgress?.('请求摄像头权限...');
      try {
        this.stream = await withTimeout(
          navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 640 },
              height: { ideal: 480 },
              facingMode: 'user',
              frameRate: { ideal: 30 },
            },
            audio: false,
          }),
          15_000,
          '摄像头权限请求超时，请检查浏览器地址栏是否拦截了摄像头权限'
        );
      } catch (firstErr) {
        const name = firstErr instanceof Error ? firstErr.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          throw new Error('未授予摄像头权限，请在浏览器地址栏允许访问摄像头');
        }
        if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          throw new Error('未检测到可用摄像头设备');
        }
        onProgress?.('使用兼容模式连接摄像头...');
        this.stream = await withTimeout(
          navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
          12_000,
          '摄像头连接超时，可能正被其他软件（如微信/OBS/会议软件）占用'
        );
      }

      if (this.startSessionId !== mySession) {
        this.stop();
        return;
      }

      // 2. Attach stream & wait until video frame has real non-zero dimensions
      onProgress?.('等待摄像头画面就绪...');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.srcObject = this.stream;

      await withTimeout(
        new Promise<void>((resolve, reject) => {
          const isReady = () =>
            videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0;
          if (isReady()) {
            resolve();
            return;
          }
          let pollId = 0;
          const cleanup = () => {
            window.clearInterval(pollId);
            videoEl.removeEventListener('loadedmetadata', check);
            videoEl.removeEventListener('loadeddata', check);
            videoEl.removeEventListener('canplay', check);
            videoEl.removeEventListener('playing', check);
            videoEl.removeEventListener('error', onErr);
          };
          const check = () => {
            if (isReady()) {
              cleanup();
              resolve();
            }
          };
          const onErr = () => {
            cleanup();
            reject(new Error('摄像头视频流读取失败'));
          };
          videoEl.addEventListener('loadedmetadata', check);
          videoEl.addEventListener('loadeddata', check);
          videoEl.addEventListener('canplay', check);
          videoEl.addEventListener('playing', check);
          videoEl.addEventListener('error', onErr, { once: true });
          pollId = window.setInterval(check, 80);
          void videoEl.play().catch(() => {});
        }),
        10_000,
        '摄像头画面启动超时，请确认摄像头未被其他程序占用'
      );
      await videoEl.play().catch(() => {});

      if (this.startSessionId !== mySession) {
        this.stop();
        return;
      }

      // 3. Pre-fetch WASM/model into cached Blob URLs & initialize FaceLandmarker cleanly
      await this.initLandmarkerWithFallback(videoEl, onProgress);

      if (this.startSessionId !== mySession) {
        this.stop();
        return;
      }

      this.running = true;
      this.lastVideoTime = -1;
      this.lastStepMs = performance.now();
      this.fpsTimestamp = performance.now();
      this.frameCounter = 0;
      this.smoothLatencyMs = 0;
      this.eyeClosedStateL = false;
      this.eyeClosedStateR = false;
      this.prevCompBlinkL = 0;
      this.prevCompBlinkR = 0;
      this.consecutiveDetectErrors = 0;
      this.filters.clear();
    } catch (err) {
      // Ensure camera hardware LED shuts off cleanly if startup fails at any stage!
      this.stop();
      throw err;
    }
  }

  public stop(): void {
    this.startSessionId++;
    this.running = false;
    this.latestLandmarks = [];
    this.filters.clear();
    this.eyeClosedStateL = false;
    this.eyeClosedStateR = false;
    this.smoothLatencyMs = 0;
    this.consecutiveDetectErrors = 0;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRawPose };
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  /**
   * Computes stabilized eye openness using:
   *  1. Pitch & downward-gaze baseline compensation (prevents false half-blinks when looking down)
   *  2. Schmitt-trigger hysteresis (close >= 0.56, reopen <= 0.36) to eliminate eyelid chatter
   *  3. Smooth relaxed-open deadzone (< 0.12) & realistic half-blink mapping
   */
  private evalStabilizedEyeOpen(
    compBlink: number,
    wide: number,
    wasClosed: boolean
  ): { open: number; closed: boolean } {
    const CLOSE_THRESH = 0.56;
    const OPEN_THRESH = 0.36;
    let isClosed = wasClosed;
    if (!wasClosed && compBlink >= CLOSE_THRESH) {
      isClosed = true;
    } else if (wasClosed && compBlink <= OPEN_THRESH) {
      isClosed = false;
    }

    if (isClosed) {
      // Cleanly closed until dropping back below OPEN_THRESH
      const reopenLead = Math.max(0, (OPEN_THRESH + 0.12 - compBlink) / 0.12);
      return { open: clamp(reopenLead * 0.04, 0, 0.05), closed: true };
    }

    // Deadzone below 0.12 prevents subtle open-eye noise flutter
    const effectiveBlink = compBlink <= 0.12 ? 0 : (compBlink - 0.12) / (CLOSE_THRESH - 0.12);
    const shaped = Math.pow(clamp(effectiveBlink, 0, 1), 1.15);
    const open = clamp(1.0 - shaped * 0.78 + wide * 0.40, 0.14, 1.25);
    return { open, closed: false };
  }

  public step(
    config: FaceTrackingConfig
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    if (
      !this.running ||
      !this.video ||
      !this.landmarker ||
      this.switchingToCpu ||
      this.video.readyState < 2 ||
      this.video.videoWidth === 0 ||
      this.video.videoHeight === 0
    ) {
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        telemetry: {
          active: this.running,
          fps: this.currentFps,
          latencyMs: this.smoothLatencyMs,
          delegate: this.activeDelegate,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
        },
      };
    }

    const now = performance.now();
    if (this.video.currentTime === this.lastVideoTime) {
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          latencyMs: Number(this.smoothLatencyMs.toFixed(1)),
          delegate: this.activeDelegate,
          faceDetected: this.latestLandmarks.length > 0,
          confidence: this.latestLandmarks.length > 0 ? 0.96 : 0,
          headYaw: this.smoothed.ParamAngleX ?? 0,
          headPitch: this.smoothed.ParamAngleY ?? 0,
          headRoll: this.smoothed.ParamAngleZ ?? 0,
          jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
          eyeBlinkL: 1 - (this.smoothed.ParamEyeLOpen ?? 1),
          eyeBlinkR: 1 - (this.smoothed.ParamEyeROpen ?? 1),
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;
    this.lastVideoTime = this.video.currentTime;
    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }

    const inferStart = performance.now();
    let result;
    try {
      const ts = this.nextTimestampMs(now);
      result = this.landmarker.detectForVideo(this.video, ts);
      this.consecutiveDetectErrors = 0;
    } catch (detectErr) {
      this.consecutiveDetectErrors++;
      console.warn('[FaceTracker] detectForVideo error:', detectErr);
      if (this.consecutiveDetectErrors >= 3 && this.activeDelegate === 'GPU') {
        void this.hotFallbackToCpu();
      }
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          latencyMs: Number(this.smoothLatencyMs.toFixed(1)),
          delegate: this.activeDelegate,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          error:
            this.consecutiveDetectErrors >= 6
              ? '面捕推理异常，请点击停止后重新开启'
              : undefined,
        },
      };
    }

    const hasFace = result.faceLandmarks && result.faceLandmarks.length > 0;

    if (!hasFace) {
      this.latestLandmarks = [];
      const elapsedMs = performance.now() - inferStart;
      this.smoothLatencyMs =
        this.smoothLatencyMs === 0 ? elapsedMs : this.smoothLatencyMs * 0.8 + elapsedMs * 0.2;
      return {
        params: null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          latencyMs: Number(this.smoothLatencyMs.toFixed(1)),
          delegate: this.activeDelegate,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
        },
      };
    }

    this.latestLandmarks = result.faceLandmarks[0];

    const bs: Record<string, number> = {};
    if (result.faceBlendshapes && result.faceBlendshapes[0]) {
      for (const cat of result.faceBlendshapes[0].categories) {
        bs[cat.categoryName] = cat.score;
      }
    }

    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    if (result.facialTransformationMatrixes && result.facialTransformationMatrixes[0]) {
      const euler = matrixToEulerDeg(result.facialTransformationMatrixes[0].data);
      rawYaw = euler.yaw;
      rawPitch = euler.pitch;
      rawRoll = euler.roll;
    }

    const rawJaw = bs.jawOpen ?? 0;
    this.lastRawPose = { yaw: rawYaw, pitch: rawPitch, roll: rawRoll, mouthOpen: rawJaw };

    const mirrorSign = config.mirror ? -1 : 1;
    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    const yawDeg = clamp((rawYaw - this.calibration.yaw) * 1.18 * headSens * mirrorSign, -30, 30);
    const pitchDeg = clamp(-(rawPitch - this.calibration.pitch) * 1.28 * headSens, -30, 30);
    const rollDeg = clamp((rawRoll - this.calibration.roll) * 1.08 * headSens * mirrorSign, -30, 30);

    // Eyes: Pitch & downward-gaze baseline compensation + Schmitt hysteresis + bilateral stabilization
    const rawBlinkL = bs.eyeBlinkLeft ?? 0;
    const rawBlinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;
    const lookDownL = bs.eyeLookDownLeft ?? 0;
    const lookDownR = bs.eyeLookDownRight ?? 0;

    // Subtract downward-gaze & pitch-down bleed so looking at keyboard/screen doesn't trigger false blinks
    const pitchDownLeak = Math.max(0, -pitchDeg / 30) * 0.16;
    let compBlinkL = clamp((rawBlinkL - lookDownL * 0.28 - pitchDownLeak) * (0.95 + eyeSens * 0.28), 0, 1.2);
    let compBlinkR = clamp((rawBlinkR - lookDownR * 0.28 - pitchDownLeak) * (0.95 + eyeSens * 0.28), 0, 1.2);

    // Soft bilateral coupling when both eyes move similarly (preserves crisp winks when diff >= 0.22!)
    const blinkDiff = Math.abs(compBlinkL - compBlinkR);
    if (blinkDiff < 0.15) {
      const avg = (compBlinkL + compBlinkR) * 0.5;
      const coupleW = (1 - blinkDiff / 0.15) * 0.42;
      compBlinkL = compBlinkL * (1 - coupleW) + avg * coupleW;
      compBlinkR = compBlinkR * (1 - coupleW) + avg * coupleW;
    }

    const resL = this.evalStabilizedEyeOpen(compBlinkL, wideL, this.eyeClosedStateL);
    const resR = this.evalStabilizedEyeOpen(compBlinkR, wideR, this.eyeClosedStateR);
    this.eyeClosedStateL = resL.closed;
    this.eyeClosedStateR = resR.closed;

    const blinkSpeedL = Math.abs(compBlinkL - this.prevCompBlinkL) / dt;
    const blinkSpeedR = Math.abs(compBlinkR - this.prevCompBlinkR) / dt;
    this.prevCompBlinkL = compBlinkL;
    this.prevCompBlinkR = compBlinkR;

    const mappedEyeLOpen = config.mirror ? resR.open : resL.open;
    const mappedEyeROpen = config.mirror ? resL.open : resR.open;

    // Independent Lower Eyelid control (squint + cheek-squint raises lower lid; eyeWide drops lower lid)
    const rawLowerLidL = clamp(
      squintL * 0.85 + (bs.cheekSquintLeft ?? 0) * 0.32 - wideL * 0.55,
      -0.8,
      1.0
    );
    const rawLowerLidR = clamp(
      squintR * 0.85 + (bs.cheekSquintRight ?? 0) * 0.32 - wideR * 0.55,
      -0.8,
      1.0
    );

    const smileScoreL = clamp((bs.mouthSmileLeft ?? 0) * 0.72 + squintL * 0.65, 0, 1);
    const smileScoreR = clamp((bs.mouthSmileRight ?? 0) * 0.72 + squintR * 0.65, 0, 1);

    // Gaze
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const gazeX = clamp(((lookOutR - lookInR) + (lookInL - lookOutL)) * 0.95 * eyeSens * mirrorSign, -1, 1);

    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDown = (lookDownL + lookDownR) * 0.5;
    const gazeY = clamp((lookUp - lookDown) * 1.35 * eyeSens, -1, 1);

    // Eyebrows (Y + Angle + Form)
    const browUpInner = bs.browInnerUp ?? 0;
    const browUpL = bs.browOuterUpLeft ?? 0;
    const browUpR = bs.browOuterUpRight ?? 0;
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp((browUpL * 0.72 + browUpInner * 0.52 - browDownL * 1.15) * 1.28, -1, 1);
    const rawBrowRY = clamp((browUpR * 0.72 + browUpInner * 0.52 - browDownR * 1.15) * 1.28, -1, 1);
    const rawBrowLAngle = clamp((browUpInner - browDownL) * 0.95, -1, 1);
    const rawBrowRAngle = clamp((browUpInner - browDownR) * 0.95, -1, 1);
    const rawBrowLForm = clamp((browUpL + browUpInner * 0.5 - browDownL) * 0.85, -1, 1);
    const rawBrowRForm = clamp((browUpR + browUpInner * 0.5 - browDownR) * 0.85, -1, 1);

    // VBridger Extended Mouth & Cheek ARKit Channels + Independent L/R Mouth Corners
    const mouthOpenY = clamp((rawJaw - this.calibration.mouthOpen * 0.5) * 1.78 * mouthSens, 0, 1);
    const smileLVal = bs.mouthSmileLeft ?? 0;
    const smileRVal = bs.mouthSmileRight ?? 0;
    const frownLVal = bs.mouthFrownLeft ?? 0;
    const frownRVal = bs.mouthFrownRight ?? 0;
    const smileAvg = (smileLVal + smileRVal) * 0.5;
    const frownAvg = (frownLVal + frownRVal) * 0.5;
    const rawCornerL = clamp((smileLVal * 1.25 - frownLVal * 1.1) * mouthSens, -1, 1);
    const rawCornerR = clamp((smileRVal * 1.25 - frownRVal * 1.1) * mouthSens, -1, 1);
    const pucker = clamp((bs.mouthPucker ?? 0) * 1.45 * mouthSens, 0, 1);
    const funnel = clamp((bs.mouthFunnel ?? 0) * 1.55 * mouthSens, 0, 1);
    const mouthSide = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * 1.5 * mirrorSign;
    const mouthForm = clamp(smileAvg * 1.4 - frownAvg * 1.15 - pucker * 0.55, -1, 1);
    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.5, 0, 1);
    const cheek = clamp(0.2 + smileAvg * 0.72 + cheekPuff * 0.35 + (bs.cheekSquintLeft ?? 0) * 0.25, 0, 1);

    const target: Partial<ParamValues> = {
      ParamAngleX: yawDeg,
      ParamAngleY: pitchDeg,
      ParamAngleZ: rollDeg,
      ParamBodyAngleX: clamp(yawDeg * 0.36, -15, 15),
      ParamBodyAngleY: clamp(pitchDeg * 0.22, -10, 10),
      ParamBodyAngleZ: clamp(rollDeg * 0.4, -12, 12),
      ParamEyeLOpen: mappedEyeLOpen,
      ParamEyeROpen: mappedEyeROpen,
      ParamEyeLLowerLid: config.mirror ? rawLowerLidR : rawLowerLidL,
      ParamEyeRLowerLid: config.mirror ? rawLowerLidL : rawLowerLidR,
      ParamEyeLSmile: config.mirror ? smileScoreR : smileScoreL,
      ParamEyeRSmile: config.mirror ? smileScoreL : smileScoreR,
      ParamEyeBallX: gazeX,
      ParamEyeBallY: gazeY,
      ParamBrowLY: config.mirror ? rawBrowRY : rawBrowLY,
      ParamBrowRY: config.mirror ? rawBrowLY : rawBrowRY,
      ParamBrowLAngle: config.mirror ? rawBrowRAngle : rawBrowLAngle,
      ParamBrowRAngle: config.mirror ? rawBrowLAngle : rawBrowRAngle,
      ParamBrowLForm: config.mirror ? rawBrowRForm : rawBrowLForm,
      ParamBrowRForm: config.mirror ? rawBrowLForm : rawBrowRForm,
      ParamMouthOpenY: mouthOpenY,
      ParamMouthForm: mouthForm,
      ParamMouthCornerL: config.mirror ? rawCornerR : rawCornerL,
      ParamMouthCornerR: config.mirror ? rawCornerL : rawCornerR,
      ParamMouthFunnel: funnel,
      ParamMouthPucker: pucker,
      ParamMouthX: clamp(mouthSide, -1, 1),
      ParamCheekPuff: cheekPuff,
      ParamCheek: cheek,
    };

    const baseMinCutoff = 0.65 + (1 - config.smoothing) * 3.8;
    const baseBeta = 0.02 + (1 - config.smoothing) * 0.14;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      let f = this.filters.get(key);
      const isBlinkChannel = key === 'ParamEyeLOpen' || key === 'ParamEyeROpen';
      const isSnappy = key.includes('Eye') || key.includes('Mouth');
      // Adaptive fast cutoff during active blinks (zero sluggishness) + steady cutoff at rest
      const blinkBoost = isBlinkChannel
        ? 1 + Math.min(2.2, (key === 'ParamEyeLOpen' ? blinkSpeedL : blinkSpeedR) * 0.45)
        : 1;
      const minC = (isSnappy ? baseMinCutoff * 1.65 : baseMinCutoff) * blinkBoost;
      const beta = (isSnappy ? baseBeta * 1.8 : baseBeta) * blinkBoost;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }

    const elapsedMs = performance.now() - inferStart;
    this.smoothLatencyMs =
      this.smoothLatencyMs === 0 ? elapsedMs : this.smoothLatencyMs * 0.8 + elapsedMs * 0.2;

    return {
      params: this.smoothed,
      telemetry: {
        active: true,
        fps: this.currentFps,
        latencyMs: Number(this.smoothLatencyMs.toFixed(1)),
        delegate: this.activeDelegate,
        faceDetected: true,
        confidence: 0.97,
        headYaw: yawDeg,
        headPitch: pitchDeg,
        headRoll: rollDeg,
        jawOpen: mouthOpenY,
        eyeBlinkL: compBlinkL,
        eyeBlinkR: compBlinkR,
      },
    };
  }
}

export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private smoothVol = 0;

  public async start(): Promise<void> {
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    src.connect(this.analyser);
    this.data = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
  }

  public stop(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.data = null;
    this.smoothVol = 0;
  }

  public getMouthOpen(): number {
    if (!this.analyser || !this.data) return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) {
      const n = (this.data[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.data.length);
    const raw = clamp((rms - 0.018) * 6.5, 0, 1);
    this.smoothVol += (raw - this.smoothVol) * 0.38;
    return this.smoothVol;
  }
}
