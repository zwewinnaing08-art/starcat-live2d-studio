import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut, Sparkles } from 'lucide-react';
import {
  createDefaultParams,
  EXPRESSION_PRESETS,
  STUDIO_CHARACTERS,
  VOWEL_PRESETS,
  type FaceTrackingConfig,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type RigManifest,
  type StudioCharacter,
  type TrackingMode,
  type TrackingTelemetry,
  type VowelPreset,
} from './types/live2d';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { AudioLipSyncAnalyzer, WebcamFaceTracker } from './engine/faceTracker';
import { TopToolbar } from './components/TopToolbar';
import { TrackingDock } from './components/TrackingDock';
import { InspectorPanel } from './components/InspectorPanel';
import { MobileStudioChrome, type MobileSheetId } from './components/MobileStudioChrome';
import { useI18n } from './i18n/translations';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 1024;
}

export function App() {
  const { t } = useI18n();
  const [activeCharacterId, setActiveCharacterId] = useState<StudioCharacter['id']>('langcore');
  const [isMobile, setIsMobile] = useState<boolean>(getIsMobileViewport);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetId>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [trackingMode, setTrackingMode] = useState<TrackingMode>('cursor');
  const [activeExpressionId, setActiveExpressionId] = useState<string>('default');
  const [activeVowelId, setActiveVowelId] = useState<VowelPreset['id'] | null>('REST');
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    backgroundStyle: 'studio',
    zoom: getIsMobileViewport() ? 1.18 : 0.88,
    panX: 0,
    panY: getIsMobileViewport() ? -0.02 : -0.06,
  }));

  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>({
    enabled: true,
    hairStiffness: 1.0,
    hairDamping: 0.96,
    eyeJellyIntensity: 0.95,
    clothIntensity: 0.95,
    earBounce: 0.9,
    breathEnabled: true,
    breathSpeed: 1.0,
    breathAmp: 1.0,
    autoBlink: true,
    blinkInterval: 3.4,
    ledPulse: true,
  });

  const [trackingConfig, setTrackingConfig] = useState<FaceTrackingConfig>({
    mode: 'cursor',
    mirror: true,
    privacyMode: false,
    smoothing: 0.35,
    headSensitivity: 1.15,
    eyeSensitivity: 1.15,
    mouthSensitivity: 1.15,
    showLandmarks: true,
    audioLipSync: false,
  });

  const [partStates, setPartStates] = useState<Record<string, { visible: boolean; opacity: number }>>({});
  const [uiParams, setUiParams] = useState<ParamValues>(() => createDefaultParams());
  const [renderFps, setRenderFps] = useState(60);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraStartStage, setCameraStartStage] = useState<string | null>(null);
  const [audioActive, setAudioActive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [telemetry, setTelemetry] = useState<TrackingTelemetry>({
    active: false,
    fps: 0,
    faceDetected: false,
    confidence: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  });

  const stageRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraStartingRef = useRef(false);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetExprRef = useRef<Partial<ParamValues> | null>(null);
  const liveParamsRef = useRef<ParamValues>(createDefaultParams());
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cursorSmoothRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const touchGestureRef = useRef<{
    mode: 'none' | 'single' | 'pinch';
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    lastTapTime: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startZoom: 1,
    lastTapTime: 0,
  });

  const sheetAutoOffsetRef = useRef({ panY: 0, zoomAdd: 0 });
  const mockTrackingRef = useRef<{
    enabled: boolean;
    params: Partial<ParamValues>;
    telemetry: TrackingTelemetry;
    landmarks: Array<{ x: number; y: number; z: number }>;
  } | null>(null);
  const lastTrackedParamsRef = useRef<Partial<ParamValues>>({});
  const trackingBlendRef = useRef(0);
  const perfStatsRef = useRef({
    renderFps: 60,
    avgRenderMs: 0,
    p95RenderMs: 0,
    minFps: 999,
    maxPhysicsAbs: 0,
    nanDetected: false,
    frameSamples: [] as number[],
  });
  const [qaHud, setQaHud] = useState<string | null>(null);

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const mobileSheetRef = useRef(mobileSheet);
  mobileSheetRef.current = mobileSheet;
  const trackingModeRef = useRef(trackingMode);
  trackingModeRef.current = trackingMode;
  const physicsConfigRef = useRef(physicsConfig);
  physicsConfigRef.current = physicsConfig;
  const trackingConfigRef = useRef(trackingConfig);
  trackingConfigRef.current = trackingConfig;
  const renderOptionsRef = useRef(renderOptions);
  renderOptionsRef.current = renderOptions;
  const audioActiveRef = useRef(audioActive);
  audioActiveRef.current = audioActive;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 2400);
  }, []);

  // Responsive breakpoint listener (switches cleanly between desktop >=1024px & mobile <1024px)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      setRenderOptions((p) => ({
        ...p,
        zoom: e.matches ? 1.18 : 0.88,
        panX: 0,
        panY: e.matches ? -0.02 : -0.06,
      }));
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Initialize persistent WebGL2 renderer once
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      trackerRef.current.stop();
      audioRef.current.stop();
    };
  }, []);

  // Keep browser document.title synced with active character & locale
  useEffect(() => {
    document.title = t.charNames[activeCharacterId].studioTitle;
  }, [activeCharacterId, t]);

  // Load or hot-swap active Live2D character rig
  useEffect(() => {
    let cancelled = false;
    const activeChar = STUDIO_CHARACTERS.find((c) => c.id === activeCharacterId) ?? STUDIO_CHARACTERS[0];

    async function loadCharacter() {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(activeChar.rigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: RigManifest = await res.json();
        if (cancelled) return;

        setManifest(data);
        const initialParts: Record<string, { visible: boolean; opacity: number }> = {};
        for (const p of data.parts) {
          initialParts[p.id] = { visible: p.visible, opacity: p.opacity };
        }
        setPartStates(initialParts);
        physicsRef.current.reset();

        if (rendererRef.current) {
          await rendererRef.current.loadRig(data);
        }
        if (!cancelled) {
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    }
    void loadCharacter();
    return () => {
      cancelled = true;
    };
  }, [activeCharacterId]);

  useEffect(() => {
    rendererRef.current?.updatePartState(partStates);
  }, [partStates]);

  // Mouse pointer look-at on desktop (touch devices drive cursorTarget directly from canvas touch handlers)
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -((e.clientY / window.innerHeight) * 2 - 1);
      cursorTargetRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      };
    };
    window.addEventListener('pointermove', onPointerMove);
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // Optional showcase demo bridge + inert URL-query QA harness (?qa=<scenario>)
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__studioDemo = {
      setMockTracking: (
        payload: {
          enabled: boolean;
          params?: Partial<ParamValues>;
          telemetry?: TrackingTelemetry;
          landmarks?: Array<{ x: number; y: number; z: number }>;
        } | null
      ) => {
        if (!payload || !payload.enabled) {
          mockTrackingRef.current = null;
          setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, fps: 0 }));
          return;
        }
        mockTrackingRef.current = {
          enabled: true,
          params: payload.params ?? {},
          telemetry: payload.telemetry ?? {
            active: true,
            fps: 30,
            latencyMs: 6.2,
            delegate: 'GPU',
            faceDetected: true,
            confidence: 0.98,
            headYaw: 0,
            headPitch: 0,
            headRoll: 0,
            jawOpen: 0,
            eyeBlinkL: 0,
            eyeBlinkR: 0,
          },
          landmarks: payload.landmarks ?? [],
        };
        setTrackingMode('webcam');
        setTrackingConfig((c) => ({ ...c, privacyMode: true, showLandmarks: true }));
      },
      setParams: (patch: Partial<ParamValues>) => {
        targetExprRef.current = null;
        Object.assign(manualParamsRef.current, patch);
        setTrackingMode('manual');
      },
      setExpression: (id: string) => {
        const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
        if (preset) {
          setActiveExpressionId(id);
          Object.assign(manualParamsRef.current, preset.params);
        }
      },
      setVowel: (id: VowelPreset['id']) => {
        const v = VOWEL_PRESETS.find((item) => item.id === id);
        if (v) {
          setActiveVowelId(id);
          Object.assign(manualParamsRef.current, v.params);
        }
      },
      setRenderView: (zoom: number, panX = 0, panY = -0.06) => {
        setRenderOptions((p) => ({ ...p, zoom, panX, panY }));
      },
      setCursorTarget: (x: number, y: number) => {
        cursorTargetRef.current = { x, y };
      },
      getMetrics: () => {
        const st = perfStatsRef.current;
        const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        return {
          renderFps: st.renderFps,
          minFps: st.minFps === 999 ? st.renderFps : st.minFps,
          avgRenderMs: Number(st.avgRenderMs.toFixed(2)),
          p95RenderMs: Number(st.p95RenderMs.toFixed(2)),
          maxPhysicsAbs: Number(st.maxPhysicsAbs.toFixed(3)),
          nanDetected: st.nanDetected,
          heapMB: perfMem ? Number((perfMem.usedJSHeapSize / 1_048_576).toFixed(1)) : null,
          params: { ...liveParamsRef.current },
        };
      },
    };

    // Inert unless ?qa=<scenario> is explicitly present in URL (used for reproducible visual & stress QA)
    const qaCase = new URLSearchParams(window.location.search).get('qa');
    let qaTimer = 0;
    if (qaCase) {
      const applyStaticPose = (
        patch: Partial<ParamValues>,
        zoom = 2.15,
        panY = -0.66,
        panX = 0,
        disableBlink = true
      ) => {
        const def = createDefaultParams();
        manualParamsRef.current = { ...def, ...patch };
        targetExprRef.current = null;
        setTrackingMode('manual');
        if (disableBlink) {
          setPhysicsConfig((c) => ({ ...c, autoBlink: false }));
        }
        setRenderOptions((p) => ({ ...p, zoom, panX, panY }));
      };

      const exprParams = (id: string) =>
        EXPRESSION_PRESETS.find((e) => e.id === id)?.params ?? {};
      const vowelParams = (id: VowelPreset['id']) =>
        VOWEL_PRESETS.find((v) => v.id === id)?.params ?? {};

      if (qaCase === 'front_closeup') {
        applyStaticPose({}, 1.88, -0.48);
      } else if (qaCase === 'extreme_right') {
        applyStaticPose({ ParamAngleX: 30, ParamBodyAngleX: 12, ParamEyeBallX: 0.35 }, 1.88, -0.48);
      } else if (qaCase === 'extreme_left') {
        applyStaticPose({ ParamAngleX: -30, ParamBodyAngleX: -12, ParamEyeBallX: -0.35 }, 1.88, -0.48);
      } else if (qaCase === 'diag_up_right') {
        applyStaticPose(
          {
            ParamAngleX: 28,
            ParamAngleY: 24,
            ParamAngleZ: 15,
            ParamBodyAngleX: 10,
            ParamBodyAngleY: 8,
            ParamBodyAngleZ: 7,
            ParamEyeBallX: 0.45,
            ParamEyeBallY: 0.55,
          },
          1.85,
          -0.46
        );
      } else if (qaCase === 'diag_down_left') {
        applyStaticPose(
          {
            ParamAngleX: -28,
            ParamAngleY: -24,
            ParamAngleZ: -15,
            ParamBodyAngleX: -10,
            ParamBodyAngleY: -8,
            ParamBodyAngleZ: -7,
            ParamEyeBallX: -0.45,
            ParamEyeBallY: -0.55,
          },
          1.85,
          -0.46
        );
      } else if (qaCase === 'wink_half') {
        applyStaticPose(
          {
            ParamEyeLOpen: 0,
            ParamEyeLSmile: 0.95,
            ParamEyeROpen: 0.52,
            ParamEyeRLowerLid: 0.28,
            ParamEyeBallX: -0.72,
            ParamEyeBallY: -0.48,
            ParamMouthForm: 0.65,
            ParamMouthCornerL: 0.52,
            ParamMouthCornerR: 0.1,
            ParamCheek: 0.55,
          },
          2.05,
          -0.54
        );
      } else if (qaCase === 'vowel_a') {
        applyStaticPose(vowelParams('A'), 2.15, -0.56);
      } else if (qaCase === 'vowel_i') {
        applyStaticPose(vowelParams('I'), 2.15, -0.56);
      } else if (qaCase === 'vowel_u') {
        applyStaticPose(vowelParams('U'), 2.15, -0.56);
      } else if (qaCase === 'vowel_e') {
        applyStaticPose(vowelParams('E'), 2.15, -0.56);
      } else if (qaCase === 'vowel_o') {
        applyStaticPose(vowelParams('O'), 2.15, -0.56);
      } else if (qaCase === 'combo_happy_cat') {
        applyStaticPose(
          {
            ...exprParams('happy'),
            ParamAngleX: 18,
            ParamAngleY: 10,
            ParamAngleZ: 12,
            ParamBodyAngleX: 7,
            ParamBodyAngleZ: 5,
          },
          1.92,
          -0.48
        );
      } else if (qaCase === 'combo_smug') {
        applyStaticPose(
          {
            ...exprParams('smug'),
            ParamAngleX: -18,
            ParamAngleY: -6,
            ParamAngleZ: -10,
            ParamBodyAngleX: -7,
            ParamBodyAngleZ: -5,
          },
          1.92,
          -0.48
        );
      } else if (qaCase === 'combo_shy') {
        applyStaticPose(
          {
            ...exprParams('shy'),
            ParamAngleX: 12,
            ParamAngleY: -10,
            ParamAngleZ: 10,
          },
          1.92,
          -0.48
        );
      } else if (qaCase === 'whip_physics' || qaCase === 'stress' || qaCase === 'tracking_loss') {
        const startMs = performance.now();
        setRenderOptions((p) => ({
          ...p,
          zoom: qaCase === 'whip_physics' ? 0.96 : 1.15,
          panX: 0,
          panY: qaCase === 'whip_physics' ? -0.05 : -0.18,
        }));
        setTrackingMode('webcam');
        setTrackingConfig((c) => ({ ...c, privacyMode: true, showLandmarks: true }));

        qaTimer = window.setInterval(() => {
          const sec = (performance.now() - startMs) / 1000;
          if (qaCase === 'tracking_loss') {
            // 0..2.2s tracked angled pose -> 2.2..4.4s face lost (graceful decay!) -> 4.4s+ recovered
            const lost = sec >= 2.2 && sec < 4.4;
            mockTrackingRef.current = {
              enabled: true,
              params: lost
                ? {}
                : {
                    ParamAngleX: 24,
                    ParamAngleY: 12,
                    ParamAngleZ: 12,
                    ParamBodyAngleX: 9,
                    ParamBodyAngleZ: 6,
                    ParamEyeLOpen: sec % 1.4 < 0.16 ? 0 : 1,
                    ParamEyeROpen: sec % 1.4 < 0.16 ? 0 : 1,
                    ParamMouthOpenY: 0.45,
                    ParamMouthForm: 0.7,
                  },
              telemetry: {
                active: true,
                fps: 30,
                latencyMs: 7.4,
                delegate: 'GPU',
                faceDetected: !lost,
                confidence: lost ? 0 : 0.98,
                headYaw: lost ? 0 : 24,
                headPitch: lost ? 0 : 12,
                headRoll: lost ? 0 : 12,
                jawOpen: lost ? 0 : 0.45,
                eyeBlinkL: sec % 1.4 < 0.16 ? 1 : 0,
                eyeBlinkR: sec % 1.4 < 0.16 ? 1 : 0,
              },
              landmarks: [],
            };
          } else {
            // Rapid whip turns, multi-axis sweep, rapid blinks & vowel cycle
            const phase = sec * (qaCase === 'whip_physics' ? 3.8 : 2.9);
            const yaw = Math.sin(phase) * 30;
            const pitch = Math.cos(phase * 0.77) * 22;
            const roll = Math.sin(phase * 0.63 + 0.5) * 18;
            const blinkPulse = (sec % 0.65) < 0.11 ? 0 : 1;
            const vowelIdx = Math.floor(sec * 1.6) % VOWEL_PRESETS.length;
            const vP = VOWEL_PRESETS[vowelIdx].params;
            mockTrackingRef.current = {
              enabled: true,
              params: {
                ...vP,
                ParamAngleX: yaw,
                ParamAngleY: pitch,
                ParamAngleZ: roll,
                ParamBodyAngleX: yaw * 0.4,
                ParamBodyAngleY: pitch * 0.3,
                ParamBodyAngleZ: roll * 0.45,
                ParamEyeLOpen: blinkPulse,
                ParamEyeROpen: qaCase === 'stress' && Math.floor(sec) % 3 === 0 ? 1 : blinkPulse,
                ParamEyeBallX: Math.sin(phase * 1.2) * 0.85,
                ParamEyeBallY: Math.cos(phase * 0.9) * 0.65,
              },
              telemetry: {
                active: true,
                fps: 30,
                latencyMs: 6.8,
                delegate: 'GPU',
                faceDetected: true,
                confidence: 0.98,
                headYaw: yaw,
                headPitch: pitch,
                headRoll: roll,
                jawOpen: vP.ParamMouthOpenY ?? 0,
                eyeBlinkL: 1 - blinkPulse,
                eyeBlinkR: 1 - blinkPulse,
              },
              landmarks: [],
            };
          }
        }, 33);
      }

      const hudPoll = window.setInterval(() => {
        const st = perfStatsRef.current;
        const lp = liveParamsRef.current;
        const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        const heapStr = perfMem ? ` | Heap ${(perfMem.usedJSHeapSize / 1_048_576).toFixed(1)}MB` : '';
        setQaHud(
          `QA:${qaCase} | Render ${st.renderFps}fps (min ${st.minFps === 999 ? st.renderFps : st.minFps}, avg ${st.avgRenderMs.toFixed(2)}ms, p95 ${st.p95RenderMs.toFixed(2)}ms) | PhysMax ${st.maxPhysicsAbs.toFixed(2)} | NaN:${st.nanDetected ? 'YES' : 'NO'} | HairT:${(lp.ParamHairBack3 ?? 0).toFixed(2)} TailT:${(lp.ParamTailTip ?? 0).toFixed(2)}${heapStr}`
        );
      }, 250);

      return () => {
        window.clearInterval(qaTimer);
        window.clearInterval(hudPoll);
        delete win.__studioDemo;
      };
    }

    return () => {
      delete win.__studioDemo;
    };
  }, []);

  const drawLandmarksOverlay = useCallback(
    (landmarks: Array<{ x: number; y: number; z: number }>, privacyMode: boolean) => {
      const cv = overlayCanvasRef.current;
      if (!cv) return;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, cv.width, cv.height);
      if (!landmarks.length) return;

      const drawContour = (indices: number[], color: string, lineWidth: number, closed = false) => {
        ctx.beginPath();
        let started = false;
        for (const idx of indices) {
          const lm = landmarks[idx];
          if (!lm) continue;
          const x = lm.x * cv.width;
          const y = lm.y * cv.height;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (closed) ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      };

      if (privacyMode) {
        const faceOval = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
        const leftEye = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
        const rightEye = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382];
        const leftBrow = [70, 63, 105, 66, 107];
        const rightBrow = [300, 293, 334, 296, 336];
        const outerLip = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
        const noseBridge = [168, 6, 197, 195, 5, 4, 1];

        drawContour(faceOval, 'rgba(95, 211, 243, 0.45)', 1.2, true);
        drawContour(leftBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(rightBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(leftEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(rightEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(outerLip, 'rgba(95, 211, 243, 0.9)', 1.4, true);
        drawContour(noseBridge, 'rgba(95, 211, 243, 0.55)', 1.1, false);
      }

      ctx.fillStyle = privacyMode ? 'rgba(95, 211, 243, 0.5)' : 'rgba(95, 211, 243, 0.78)';
      const step = privacyMode ? 4 : 3;
      for (let i = 0; i < landmarks.length; i += step) {
        const lm = landmarks[i];
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 1.1 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#6EF24C';
      const keyIndices = [33, 133, 159, 145, 362, 263, 386, 374, 13, 14, 61, 291, 1, 468, 473];
      for (const idx of keyIndices) {
        const lm = landmarks[idx];
        if (!lm) continue;
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 2.4 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    []
  );

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let uiSyncAccum = 0;
    let lastDetectedState = false;
    let fpsFrames = 0;
    let fpsTimer = performance.now();

    const frame = (now: number) => {
      rafId = requestAnimationFrame(frame);
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.0005), 0.05);
      lastTime = now;

      fpsFrames++;
      if (now - fpsTimer >= 600) {
        const curFps = Math.round((fpsFrames * 1000) / (now - fpsTimer));
        setRenderFps(curFps);
        const st = perfStatsRef.current;
        st.renderFps = curFps;
        if (st.frameSamples.length >= 20 && curFps > 0) {
          st.minFps = Math.min(st.minFps, curFps);
        }
        fpsFrames = 0;
        fpsTimer = now;
      }

      if (targetExprRef.current) {
        const alpha = 1 - Math.exp(-11 * dt);
        let maxDiff = 0;
        for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
          const id = k as ParamId;
          const cur = manualParamsRef.current[id];
          const next = lerp(cur, targetVal as number, alpha);
          manualParamsRef.current[id] = next;
          maxDiff = Math.max(maxDiff, Math.abs(next - (targetVal as number)));
        }
        if (maxDiff < 0.004) {
          for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
            manualParamsRef.current[k as ParamId] = targetVal as number;
          }
          targetExprRef.current = null;
        }
      }

      const mode = trackingModeRef.current;
      const working: ParamValues = { ...manualParamsRef.current };
      let allowAutoBlink = true;
      const allowIdleLife = mode === 'cursor' || mode === 'demo';

      if (mode === 'cursor') {
        const cAlpha = 1 - Math.exp(-8.5 * dt);
        cursorSmoothRef.current.x = lerp(cursorSmoothRef.current.x, cursorTargetRef.current.x, cAlpha);
        cursorSmoothRef.current.y = lerp(cursorSmoothRef.current.y, cursorTargetRef.current.y, cAlpha);
        const cx = cursorSmoothRef.current.x;
        const cy = cursorSmoothRef.current.y;

        working.ParamAngleX = cx * 24;
        working.ParamAngleY = cy * 18;
        working.ParamAngleZ = cx * -7.5;
        working.ParamBodyAngleX = cx * 9.5;
        working.ParamBodyAngleY = cy * 4.5;
        working.ParamBodyAngleZ = cx * -5.5;
        working.ParamEyeBallX = cx * 0.88;
        working.ParamEyeBallY = cy * 0.75;
        working.ParamArmL = -cx * 0.14 + cy * 0.08;
        working.ParamArmR = cx * 0.14 + cy * 0.08;
      } else if (mode === 'demo') {
        const t = now / 1000;
        working.ParamAngleX = Math.sin(t * 0.92) * 16 + Math.sin(t * 0.37) * 4;
        working.ParamAngleY = Math.sin(t * 1.2) * 8;
        working.ParamAngleZ = Math.cos(t * 0.78) * 7.5;
        working.ParamBodyAngleX = Math.sin(t * 0.92 - 0.35) * 7.5;
        working.ParamBodyAngleY = Math.sin(t * 1.2 - 0.4) * 3.5;
        working.ParamBodyAngleZ = Math.cos(t * 0.78 - 0.32) * 5.2;
        working.ParamArmL = Math.sin(t * 1.15) * 0.2;
        working.ParamArmR = Math.sin(t * 1.15 + 0.6) * 0.2;
        working.ParamEyeBallX = Math.sin(t * 1.35) * 0.7;
        working.ParamEyeBallY = Math.sin(t * 0.85) * 0.32;
        const talkGate = Math.max(0, Math.sin(t * 0.85));
        const syllable = Math.max(0, Math.sin(t * 5.2) * 0.5 + 0.5) * talkGate;
        working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
        working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, Math.max(0, Math.cos(t * 2.1)) * 0.4 * talkGate);
        working.ParamMouthForm = lerp(working.ParamMouthForm, 0.35 + Math.sin(t * 1.7) * 0.5, talkGate * 0.6);
      }

      let latestTelemetry: TrackingTelemetry | null = null;
      let trackedIncoming: Partial<ParamValues> | null = null;
      let faceNowDetected = false;

      if (mode === 'webcam' && mockTrackingRef.current?.enabled) {
        const mock = mockTrackingRef.current;
        latestTelemetry = mock.telemetry;
        faceNowDetected = mock.telemetry.faceDetected;
        if (faceNowDetected) {
          trackedIncoming = mock.params;
        }
        drawLandmarksOverlay(mock.landmarks, trackingConfigRef.current.privacyMode);
      } else if (mode === 'webcam' && trackerRef.current.isRunning()) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current
        );
        latestTelemetry = tel;
        faceNowDetected = Boolean(tracked && tel.faceDetected);
        if (faceNowDetected && tracked) {
          trackedIncoming = tracked;
        }
        drawLandmarksOverlay(
          trackerRef.current.getLandmarks(),
          trackingConfigRef.current.privacyMode
        );
      }

      // Graceful tracking-loss decay & smooth re-engagement (zero 1-frame snap when face leaves frame!)
      if (mode === 'webcam') {
        if (faceNowDetected && trackedIncoming) {
          allowAutoBlink = false;
          const reengageAlpha = 1 - Math.exp(-16 * dt);
          trackingBlendRef.current = lerp(trackingBlendRef.current, 1, reengageAlpha);
          for (const key of Object.keys(trackedIncoming) as ParamId[]) {
            const val = trackedIncoming[key];
            if (val !== undefined) {
              lastTrackedParamsRef.current[key] = val;
            }
          }
        } else {
          // Decay smoothly back to neutral pose over ~0.65s when face is lost
          trackingBlendRef.current *= Math.exp(-4.5 * dt);
          if (trackingBlendRef.current < 0.005) {
            trackingBlendRef.current = 0;
          }
        }
        const blend = trackingBlendRef.current;
        if (blend > 0.004) {
          const cached = lastTrackedParamsRef.current;
          for (const key of Object.keys(cached) as ParamId[]) {
            const val = cached[key];
            if (val !== undefined) {
              working[key] = lerp(working[key], val, blend);
            }
          }
        }
      } else {
        trackingBlendRef.current = 0;
      }

      if (audioActiveRef.current) {
        const lip = audioRef.current.getMouthOpen();
        if (lip > 0.03) {
          working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, lip);
        }
      }

      const workStart = performance.now();
      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        allowAutoBlink,
        allowIdleLife
      );
      liveParamsRef.current = finalParams;

      // Smart mobile auto-framing: gently lifts character above open bottom sheet while keeping cat ears clear of top bar
      const sheetOpen = isMobileRef.current && mobileSheetRef.current !== null;
      const targetPanYOffset = sheetOpen
        ? mobileSheetRef.current === 'expr' || mobileSheetRef.current === 'params'
          ? 0.1
          : 0.08
        : 0;
      const targetZoomAdd = 0;
      const camAlpha = 1 - Math.exp(-9 * dt);
      sheetAutoOffsetRef.current.panY = lerp(sheetAutoOffsetRef.current.panY, targetPanYOffset, camAlpha);
      sheetAutoOffsetRef.current.zoomAdd = lerp(sheetAutoOffsetRef.current.zoomAdd, targetZoomAdd, camAlpha);

      const baseOpts = renderOptionsRef.current;
      const effectiveOpts: RenderOptions = sheetOpen || Math.abs(sheetAutoOffsetRef.current.panY) > 0.002
        ? {
            ...baseOpts,
            zoom: baseOpts.zoom + sheetAutoOffsetRef.current.zoomAdd,
            panY: baseOpts.panY + sheetAutoOffsetRef.current.panY,
          }
        : baseOpts;

      rendererRef.current?.render(finalParams, effectiveOpts);
      const workMs = performance.now() - workStart;

      // Lightweight ring-buffer telemetry for CPU render + physics frame time & physics safety bounds
      const st = perfStatsRef.current;
      st.frameSamples.push(workMs);
      if (st.frameSamples.length > 120) st.frameSamples.shift();
      st.avgRenderMs = st.avgRenderMs === 0 ? workMs : st.avgRenderMs * 0.92 + workMs * 0.08;
      if (st.frameSamples.length <= 4 || st.frameSamples.length % 4 === 0) {
        const sorted = [...st.frameSamples].sort((a, b) => a - b);
        st.p95RenderMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
      }
      const pCheck = Math.max(
        Math.abs(finalParams.ParamHairFrontTip ?? 0),
        Math.abs(finalParams.ParamHairSide3 ?? 0),
        Math.abs(finalParams.ParamHairBack3 ?? 0),
        Math.abs(finalParams.ParamTailTip ?? 0),
        Math.abs(finalParams.ParamSkirtLower ?? 0)
      );
      if (Number.isNaN(pCheck) || !Number.isFinite(pCheck)) {
        st.nanDetected = true;
      } else if (pCheck > st.maxPhysicsAbs) {
        st.maxPhysicsAbs = pCheck;
      }

      uiSyncAccum += dt;
      const detectedChanged =
        latestTelemetry !== null && latestTelemetry.faceDetected !== lastDetectedState;
      if (uiSyncAccum >= 0.066 || detectedChanged) {
        if (uiSyncAccum >= 0.066) {
          uiSyncAccum = 0;
          setUiParams({ ...finalParams });
        }
        if (latestTelemetry) {
          lastDetectedState = latestTelemetry.faceDetected;
          setTelemetry(latestTelemetry);
        }
      }
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [drawLandmarksOverlay]);

  const startWebcam = useCallback(async () => {
    if (cameraStartingRef.current) return;
    let videoEl = videoRef.current;
    if (!videoEl) {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      videoEl = videoRef.current;
    }
    if (!videoEl) {
      const msg = '摄像头预览元素未就绪，请重试';
      setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, error: msg }));
      showToast(msg);
      return;
    }
    cameraStartingRef.current = true;
    setCameraStarting(true);
    setCameraStartStage('请求摄像头权限...');
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      await trackerRef.current.start(videoEl, (stage) => {
        setCameraStartStage(stage);
      });
      if (!trackerRef.current.isRunning()) return;
      setTrackingMode('webcam');
      setTelemetry((prev) => ({ ...prev, active: true, error: undefined }));
      showToast(t.toastTrackingOn);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.toastCameraFailed;
      setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, error: msg }));
      if (trackingModeRef.current === 'webcam') {
        setTrackingMode('cursor');
      }
      showToast(msg || t.toastCameraFailed);
    } finally {
      cameraStartingRef.current = false;
      setCameraStarting(false);
      setCameraStartStage(null);
    }
  }, [showToast, t.toastCameraFailed, t.toastTrackingOn]);

  const stopWebcam = useCallback(() => {
    trackerRef.current.stop();
    cameraStartingRef.current = false;
    setCameraStarting(false);
    setCameraStartStage(null);
    setTelemetry((prev) => ({
      ...prev,
      active: false,
      faceDetected: false,
      fps: 0,
      error: undefined,
    }));
    if (trackingModeRef.current === 'webcam') {
      setTrackingMode('cursor');
    }
    showToast(t.toastTrackingOff);
  }, [showToast, t.toastTrackingOff]);

  const handleToggleCamera = useCallback(() => {
    if (trackerRef.current.isRunning() || cameraStartingRef.current) {
      stopWebcam();
    } else {
      void startWebcam();
    }
  }, [startWebcam, stopWebcam]);

  const handleChangeMode = useCallback(
    (mode: TrackingMode) => {
      setTrackingMode(mode);
      if (mode === 'webcam' && !trackerRef.current.isRunning() && !cameraStartingRef.current) {
        if (isMobileRef.current) {
          setMobileSheet('tracking');
        }
        void startWebcam();
      }
    },
    [startWebcam]
  );

  const handleSelectExpression = useCallback((id: string) => {
    setActiveExpressionId(id);
    setActiveVowelId(null);
    const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
    if (preset) {
      targetExprRef.current = { ...preset.params };
    }
  }, []);

  const handleSelectVowel = useCallback((vowel: VowelPreset) => {
    setActiveVowelId(vowel.id);
    targetExprRef.current = { ...vowel.params };
  }, []);

  const handleChangeParam = useCallback((id: ParamId, value: number) => {
    targetExprRef.current = null;
    manualParamsRef.current[id] = value;
    setUiParams((prev) => ({ ...prev, [id]: value }));
    if (
      (trackingModeRef.current === 'cursor' || trackingModeRef.current === 'demo') &&
      (id.startsWith('ParamAngle') ||
        id.startsWith('ParamBody') ||
        id.startsWith('ParamEyeBall') ||
        id.startsWith('ParamArm'))
    ) {
      setTrackingMode('manual');
    }
  }, []);

  const handleResetParams = useCallback(() => {
    const def = createDefaultParams();
    manualParamsRef.current = def;
    targetExprRef.current = null;
    physicsRef.current.reset();
    setActiveExpressionId('default');
    setActiveVowelId('REST');
    setUiParams(def);
    showToast(t.toastParamsReset);
  }, [showToast, t.toastParamsReset]);

  const handleResetView = useCallback(() => {
    setRenderOptions((p) => ({
      ...p,
      zoom: isMobileRef.current ? 1.18 : 0.88,
      panX: 0,
      panY: isMobileRef.current ? -0.02 : -0.06,
    }));
  }, []);

  const handleToggleAudioLipSync = useCallback(async () => {
    if (audioActive) {
      audioRef.current.stop();
      setAudioActive(false);
      showToast('已关闭音频口型');
    } else {
      try {
        await audioRef.current.start();
        setAudioActive(true);
        showToast('音频口型已开启');
      } catch {
        showToast('无法访问麦克风，请检查权限');
      }
    }
  }, [audioActive, showToast]);

  const handleSnapshot = useCallback(() => {
    const dataUrl = rendererRef.current?.captureSnapshot();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `starcat-live2d-${Date.now()}.png`;
    a.click();
    showToast('已保存快照');
  }, [showToast]);

  const handleExportRigJson = useCallback(() => {
    if (!manifest) return;
    const payload = {
      ...manifest,
      currentParams: liveParamsRef.current,
      physicsConfig,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'starcat-live2d-rig.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 Rig 配置');
  }, [manifest, physicsConfig, showToast]);

  // Desktop mouse wheel zoom (non-passive listener so preventDefault never triggers console errors)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.07 : 0.93;
      setRenderOptions((prev) => ({
        ...prev,
        zoom: Math.max(0.55, Math.min(2.6, prev.zoom * factor)),
      }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: renderOptions.panX,
      panY: renderOptions.panY,
    };
  };

  const handleStageMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = ((e.clientX - dragStartRef.current.x) / window.innerWidth) * 2;
    const dy = -((e.clientY - dragStartRef.current.y) / window.innerHeight) * 2;
    setRenderOptions((prev) => ({
      ...prev,
      panX: Math.max(-0.8, Math.min(0.8, dragStartRef.current.panX + dx)),
      panY: Math.max(-0.8, Math.min(0.8, dragStartRef.current.panY + dy)),
    }));
  };

  const handleStageMouseUp = () => {
    isDraggingRef.current = false;
  };

  // Mobile native multi-touch gestures: 1-finger follow/pan, 2-finger pinch-zoom & pan, double-tap reset
  const handleStageTouchStart = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (e.touches.length === 1) {
      const t = e.touches[0];
      const now = Date.now();
      if (now - g.lastTapTime < 280) {
        handleResetView();
        g.lastTapTime = 0;
        g.mode = 'none';
        return;
      }
      g.lastTapTime = now;
      g.mode = 'single';
      g.startX = t.clientX;
      g.startY = t.clientY;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;

      if (trackingModeRef.current === 'cursor') {
        const nx = (t.clientX / window.innerWidth) * 2 - 1;
        const ny = -((t.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      }
    } else if (e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      g.mode = 'pinch';
      g.startDist = Math.max(10, dist);
      g.startZoom = renderOptionsRef.current.zoom;
      g.startX = (t0.clientX + t1.clientX) * 0.5;
      g.startY = (t0.clientY + t1.clientY) * 0.5;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (g.mode === 'single' && e.touches.length === 1) {
      const t = e.touches[0];
      if (trackingModeRef.current === 'cursor') {
        const nx = (t.clientX / window.innerWidth) * 2 - 1;
        const ny = -((t.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      } else {
        const dx = ((t.clientX - g.startX) / window.innerWidth) * 2;
        const dy = -((t.clientY - g.startY) / window.innerHeight) * 2;
        setRenderOptions((prev) => ({
          ...prev,
          panX: Math.max(-0.85, Math.min(0.85, g.startPanX + dx)),
          panY: Math.max(-0.85, Math.min(0.85, g.startPanY + dy)),
        }));
      }
    } else if (g.mode === 'pinch' && e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const midX = (t0.clientX + t1.clientX) * 0.5;
      const midY = (t0.clientY + t1.clientY) * 0.5;
      const nextZoom = Math.max(0.55, Math.min(2.6, g.startZoom * (dist / g.startDist)));
      const dx = ((midX - g.startX) / window.innerWidth) * 2;
      const dy = -((midY - g.startY) / window.innerHeight) * 2;
      setRenderOptions((prev) => ({
        ...prev,
        zoom: nextZoom,
        panX: Math.max(-0.85, Math.min(0.85, g.startPanX + dx)),
        panY: Math.max(-0.85, Math.min(0.85, g.startPanY + dy)),
      }));
    }
  };

  const handleStageTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      touchGestureRef.current.mode = 'none';
    }
  };

  const stageBgClass =
    renderOptions.backgroundStyle === 'transparent'
      ? 'checker-backdrop'
      : renderOptions.backgroundStyle === 'studio'
        ? 'studio-stage-grid'
        : '';

  const stageBgStyle: React.CSSProperties =
    renderOptions.backgroundStyle === 'dark'
      ? { background: 'radial-gradient(circle at 50% 40%, #17223a 0%, #090d16 100%)' }
      : renderOptions.backgroundStyle === 'chroma'
        ? { background: '#00b140' }
        : {};

  return (
    <div className="relative w-screen h-[100dvh] overflow-hidden select-none">
      {/* Desktop Chrome (>= 1024px) */}
      {!isMobile && (
        <>
          <TopToolbar
            activeCharacterId={activeCharacterId}
            onSelectCharacter={setActiveCharacterId}
            trackingMode={trackingMode}
            onChangeMode={handleChangeMode}
            renderOptions={renderOptions}
            onChangeRenderOptions={(patch) => setRenderOptions((p) => ({ ...p, ...patch }))}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            onSnapshot={handleSnapshot}
            faceDetected={telemetry.faceDetected}
          />

          <TrackingDock
            activeExpressionId={activeExpressionId}
            onSelectExpression={handleSelectExpression}
            activeVowelId={activeVowelId}
            onSelectVowel={handleSelectVowel}
            trackingConfig={trackingConfig}
            onChangeTrackingConfig={(patch) => setTrackingConfig((c) => ({ ...c, ...patch }))}
            telemetry={telemetry}
            cameraStarting={cameraStarting}
            cameraStartStage={cameraStartStage}
            onToggleCamera={handleToggleCamera}
            onCalibrate={() => {
              trackerRef.current.calibrateNeutral();
              showToast('已校准');
            }}
            onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
            audioActive={audioActive}
            videoRef={videoRef}
            overlayCanvasRef={overlayCanvasRef}
          />

          <InspectorPanel
            params={uiParams}
            onChangeParam={handleChangeParam}
            onResetParams={handleResetParams}
            manifest={manifest}
            partStates={partStates}
            onChangePartState={(id, patch) =>
              setPartStates((prev) => ({
                ...prev,
                [id]: { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch },
              }))
            }
            physicsConfig={physicsConfig}
            onChangePhysics={(patch) => setPhysicsConfig((p) => ({ ...p, ...patch }))}
            onExportRigJson={handleExportRigJson}
          />
        </>
      )}

      {/* Mobile & Compact Tablet Chrome (< 1024px) */}
      {isMobile && (
        <MobileStudioChrome
          activeCharacterId={activeCharacterId}
          onSelectCharacter={setActiveCharacterId}
          activeSheet={mobileSheet}
          onChangeSheet={setMobileSheet}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          renderOptions={renderOptions}
          onChangeRenderOptions={(patch) => setRenderOptions((p) => ({ ...p, ...patch }))}
          onResetView={handleResetView}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onSnapshot={handleSnapshot}
          renderFps={renderFps}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          activeVowelId={activeVowelId}
          onSelectVowel={handleSelectVowel}
          trackingConfig={trackingConfig}
          onChangeTrackingConfig={(patch) => setTrackingConfig((c) => ({ ...c, ...patch }))}
          telemetry={telemetry}
          cameraStarting={cameraStarting}
          cameraStartStage={cameraStartStage}
          onToggleCamera={handleToggleCamera}
          onCalibrate={() => {
            trackerRef.current.calibrateNeutral();
            showToast('已校准');
          }}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={audioActive}
          videoRef={videoRef}
          overlayCanvasRef={overlayCanvasRef}
          params={uiParams}
          onChangeParam={handleChangeParam}
          onResetParams={handleResetParams}
          manifest={manifest}
          partStates={partStates}
          onChangePartState={(id, patch) =>
            setPartStates((prev) => ({
              ...prev,
              [id]: { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch },
            }))
          }
          physicsConfig={physicsConfig}
          onChangePhysics={(patch) => setPhysicsConfig((p) => ({ ...p, ...patch }))}
          onExportRigJson={handleExportRigJson}
        />
      )}

      {/* Full-Bleed Live2D WebGL2 Stage (Mouse + Multi-Touch Pinch/Pan/Follow) */}
      <main
        ref={stageRef}
        className={`relative w-full h-full flex items-center justify-center touch-none cursor-grab active:cursor-grabbing ${stageBgClass}`}
        style={stageBgStyle}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        onDoubleClick={handleResetView}
        onTouchStart={handleStageTouchStart}
        onTouchMove={handleStageTouchMove}
        onTouchEnd={handleStageTouchEnd}
        onTouchCancel={handleStageTouchEnd}
      >
        <canvas ref={canvasRef} className="w-full h-full block relative z-10" />

        {loading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3">
            <div className="w-10 h-10 rounded-full border-[3px] border-[var(--md-sys-color-primary)] border-t-transparent animate-spin" />
            <p className="text-[13px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.loadingModel}
            </p>
          </div>
        )}

        {loadError && (
          <div
            className="absolute z-20 px-4 py-3 rounded-[16px] text-[13px] font-medium"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            {t.loadFailed}: {loadError}
          </div>
        )}

        {/* Desktop Floating Bottom Stage HUD Pill */}
        {!isMobile && (
          <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 h-10 px-2 rounded-full hig-material flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => ({ ...p, zoom: Math.max(0.55, p.zoom - 0.12) }))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomOut}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <span className="font-mono-num text-[11px] font-semibold w-11 text-center">
              {Math.round(renderOptions.zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => ({ ...p, zoom: Math.min(2.6, p.zoom + 0.12) }))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomIn}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 mx-1" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={handleResetView}
              className="md3-interactive px-2 h-7 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.recenter}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{t.recenter}</span>
            </button>

            <div className="w-px h-4 mx-1" style={{ background: 'var(--hig-separator)' }} />

            <div
              className="flex items-center gap-1.5 px-2 text-[11px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]"
              title="WebGL2 渲染帧率 (Render FPS)"
            >
              <span className="w-2 h-2 rounded-full" style={{ background: '#49C936' }} />
              <span>{renderFps} FPS</span>
            </div>
          </div>
        )}
      </main>

      {/* Inert QA Telemetry Banner (strictly hidden unless ?qa=<case> query param is set) */}
      {qaHud && (
        <div
          id="qa-metrics-hud"
          className="fixed bottom-[60px] left-1/2 -translate-x-1/2 z-50 px-3 py-1 rounded-full text-[11px] font-mono-num font-semibold pointer-events-none whitespace-nowrap"
          style={{
            background: 'rgba(10, 16, 28, 0.86)',
            color: '#76CCF8',
            border: '1px solid rgba(118, 204, 248, 0.35)',
          }}
        >
          {qaHud}
        </div>
      )}

      {/* Adaptive Toast Notification (Top on mobile so never blocked by sheets, bottom on desktop) */}
      {toastMsg && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full hig-material-elevated flex items-center gap-2 text-[12px] font-medium whitespace-nowrap"
          style={{
            color: 'var(--md-sys-color-on-surface)',
            ...(isMobile
              ? { top: 'calc(max(8px, env(safe-area-inset-top)) + 58px)' }
              : { bottom: '64px' }),
          }}
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}

export default App;
