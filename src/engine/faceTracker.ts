import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { FaceTrackingConfig, ParamId, ParamValues, TrackingTelemetry } from '../types/live2d';
import { OneEuroFilter } from './bezierWarp';

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
}

const WASM_LOCAL = './mediapipe/wasm';
const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const MODEL_LOCAL = './mediapipe/face_landmarker.task';
const MODEL_CDN =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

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

async function fetchModelBuffer(
  onProgress?: (stage: string) => void
): Promise<Uint8Array> {
  const tryFetch = async (url: string, label: string, timeoutMs: number): Promise<Uint8Array> => {
    onProgress?.(label);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 100_000) throw new Error('模型文件不完整');
      return new Uint8Array(buf);
    } finally {
      window.clearTimeout(timer);
    }
  };

  try {
    return await tryFetch(MODEL_LOCAL, '加载面捕模型 (3.6MB)...', 22_000);
  } catch {
    return await tryFetch(MODEL_CDN, '切换备用源加载面捕模型...', 22_000);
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
 * Hardened for desktop & mobile browsers:
 * - Step-by-step progress callbacks
 * - Strict per-stage timeouts (never hangs forever on "Starting...")
 * - Automatic desktop getUserMedia fallback for USB & virtual cameras
 * - Local -> CDN dual fallback for MediaPipe WASM & model buffer
 * - Automatic GPU -> CPU delegate fallback (prevents WebGL2 contention hangs on desktop!)
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastVideoTime = -1;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private lastRawPose = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private filters = new Map<ParamId, OneEuroFilter>();
  private smoothed: Partial<ParamValues> = {};
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];

  public async start(
    videoEl: HTMLVideoElement,
    onProgress?: (stage: string) => void
  ): Promise<void> {
    this.stop();
    this.video = videoEl;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前浏览器环境不支持摄像头访问（需要 HTTPS 或 localhost）');
    }

    try {
      // 1. Open camera with desktop-safe constraint fallback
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
        // Fallback for desktop USB / OBS virtual cameras that reject facingMode or frameRate
        onProgress?.('使用兼容模式连接摄像头...');
        this.stream = await withTimeout(
          navigator.mediaDevices.getUserMedia({ video: true, audio: false }),
          12_000,
          '摄像头连接超时，可能正被其他软件（如微信/OBS/会议软件）占用'
        );
      }

      // 2. Attach stream & ensure video frame is actually ready
      onProgress?.('等待摄像头画面就绪...');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.srcObject = this.stream;

      await withTimeout(
        new Promise<void>((resolve, reject) => {
          if (videoEl.readyState >= 2) {
            resolve();
            return;
          }
          const onReady = () => {
            cleanup();
            resolve();
          };
          const onErr = () => {
            cleanup();
            reject(new Error('摄像头视频流读取失败'));
          };
          const cleanup = () => {
            videoEl.removeEventListener('loadeddata', onReady);
            videoEl.removeEventListener('canplay', onReady);
            videoEl.removeEventListener('error', onErr);
          };
          videoEl.addEventListener('loadeddata', onReady, { once: true });
          videoEl.addEventListener('canplay', onReady, { once: true });
          videoEl.addEventListener('error', onErr, { once: true });
          void videoEl.play().catch(() => {
            // Autoplay promise may settle after loadeddata
          });
        }),
        8_000,
        '摄像头画面启动超时，请确认摄像头未被占用'
      );
      await videoEl.play().catch(() => {});

      // 3. Load MediaPipe WASM & FaceLandmarker with Local -> CDN and GPU -> CPU fallbacks
      if (!this.landmarker) {
        onProgress?.('加载面捕引擎 WASM (首次约需数秒)...');
        let fileset;
        try {
          fileset = await withTimeout(
            FilesetResolver.forVisionTasks(WASM_LOCAL),
            20_000,
            '本地 WASM 加载超时'
          );
        } catch {
          onProgress?.('切换 CDN 加载面捕引擎...');
          fileset = await withTimeout(
            FilesetResolver.forVisionTasks(WASM_CDN),
            20_000,
            '面捕引擎 WASM 加载超时，请检查网络连接'
          );
        }

        const modelBuffer = await fetchModelBuffer(onProgress);

        onProgress?.('初始化推理引擎 (GPU)...');
        try {
          this.landmarker = await withTimeout(
            FaceLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetBuffer: modelBuffer.slice(),
                delegate: 'GPU',
              },
              outputFaceBlendshapes: true,
              outputFacialTransformationMatrixes: true,
              runningMode: 'VIDEO',
              numFaces: 1,
            }),
            8_000,
            'GPU 推理初始化超时'
          );
        } catch (gpuErr) {
          console.warn('[FaceTracker] GPU delegate unavailable or timed out, falling back to CPU:', gpuErr);
          onProgress?.('切换 CPU 兼容推理引擎...');
          this.landmarker = await withTimeout(
            FaceLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetBuffer: modelBuffer.slice(),
                delegate: 'CPU',
              },
              outputFaceBlendshapes: true,
              outputFacialTransformationMatrixes: true,
              runningMode: 'VIDEO',
              numFaces: 1,
            }),
            15_000,
            '面捕推理引擎初始化超时，请刷新页面重试'
          );
        }
      }

      this.running = true;
      this.lastVideoTime = -1;
      this.lastStepMs = performance.now();
      this.fpsTimestamp = performance.now();
      this.frameCounter = 0;
      this.filters.clear();
    } catch (err) {
      // Ensure camera hardware LED shuts off cleanly if startup fails at any stage!
      this.stop();
      throw err;
    }
  }

  public stop(): void {
    this.running = false;
    this.latestLandmarks = [];
    this.filters.clear();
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

  public step(
    config: FaceTrackingConfig
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    if (!this.running || !this.video || !this.landmarker || this.video.readyState < 2) {
      return {
        params: null,
        telemetry: {
          active: this.running,
          fps: this.currentFps,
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

    let result;
    try {
      result = this.landmarker.detectForVideo(this.video, now);
    } catch {
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        telemetry: {
          active: true,
          fps: this.currentFps,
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

    const hasFace = result.faceLandmarks && result.faceLandmarks.length > 0;

    if (!hasFace) {
      this.latestLandmarks = [];
      return {
        params: null,
        telemetry: {
          active: true,
          fps: this.currentFps,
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

    // Eyes
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;

    const rawEyeOpenL = clamp(1 - blinkL * 1.38 * eyeSens + wideL * 0.42, 0, 1.25);
    const rawEyeOpenR = clamp(1 - blinkR * 1.38 * eyeSens + wideR * 0.42, 0, 1.25);
    const mappedEyeLOpen = config.mirror ? rawEyeOpenR : rawEyeOpenL;
    const mappedEyeROpen = config.mirror ? rawEyeOpenL : rawEyeOpenR;

    const smileScoreL = clamp((bs.mouthSmileLeft ?? 0) * 0.72 + squintL * 0.65, 0, 1);
    const smileScoreR = clamp((bs.mouthSmileRight ?? 0) * 0.72 + squintR * 0.65, 0, 1);

    // Gaze
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const gazeX = clamp(((lookOutR - lookInR) + (lookInL - lookOutL)) * 0.95 * eyeSens * mirrorSign, -1, 1);

    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDown = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) * 0.5;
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

    // VBridger Extended Mouth & Cheek ARKit Channels
    const mouthOpenY = clamp((rawJaw - this.calibration.mouthOpen * 0.5) * 1.78 * mouthSens, 0, 1);
    const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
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
      const isSnappy = key.includes('Eye') || key.includes('Mouth');
      const minC = isSnappy ? baseMinCutoff * 1.65 : baseMinCutoff;
      const beta = isSnappy ? baseBeta * 1.8 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }

    return {
      params: this.smoothed,
      telemetry: {
        active: true,
        fps: this.currentFps,
        faceDetected: true,
        confidence: 0.97,
        headYaw: yawDeg,
        headPitch: pitchDeg,
        headRoll: rollDeg,
        jawOpen: mouthOpenY,
        eyeBlinkL: blinkL,
        eyeBlinkR: blinkR,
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
