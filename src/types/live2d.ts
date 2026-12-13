export type ParamId =
  | 'ParamAngleX'
  | 'ParamAngleY'
  | 'ParamAngleZ'
  | 'ParamEyeLOpen'
  | 'ParamEyeROpen'
  | 'ParamEyeLLowerLid'
  | 'ParamEyeRLowerLid'
  | 'ParamEyeLSmile'
  | 'ParamEyeRSmile'
  | 'ParamEyeBallX'
  | 'ParamEyeBallY'
  | 'ParamEyeStarry'
  | 'ParamBrowLY'
  | 'ParamBrowRY'
  | 'ParamBrowLAngle'
  | 'ParamBrowRAngle'
  | 'ParamBrowLForm'
  | 'ParamBrowRForm'
  | 'ParamMouthOpenY'
  | 'ParamMouthForm'
  | 'ParamMouthCornerL'
  | 'ParamMouthCornerR'
  | 'ParamMouthFunnel'
  | 'ParamMouthPucker'
  | 'ParamMouthX'
  | 'ParamCheekPuff'
  | 'ParamCheek'
  | 'ParamBodyAngleX'
  | 'ParamBodyAngleY'
  | 'ParamBodyAngleZ'
  | 'ParamArmL'
  | 'ParamArmR'
  | 'ParamBreath'
  | 'ParamCatEarGlow'
  // Live2D Physics3 Multi-Stage Pendulum Outputs (Root -> Mid -> Tip)
  | 'ParamHairFront'
  | 'ParamHairFrontMid'
  | 'ParamHairFrontTip'
  | 'ParamHairSide1'
  | 'ParamHairSide2'
  | 'ParamHairSide3'
  | 'ParamHairBack1'
  | 'ParamHairBack2'
  | 'ParamHairBack3'
  | 'ParamHairBounceY'
  | 'ParamAhoge'
  | 'ParamCatEarBounce'
  | 'ParamCatEarL'
  | 'ParamCatEarR'
  | 'ParamEyeJellyX'
  | 'ParamEyeJellyY'
  | 'ParamLashWiggle'
  | 'ParamSkirtSway'
  | 'ParamSkirtLower'
  | 'ParamTailBase'
  | 'ParamTailTip'
  | 'ParamEarringSway'
  | 'ParamRibbonSway'
  | 'ParamBodyFollowX'
  | 'ParamBodyFollowZ';

export type ParamGroupId = 'head' | 'eyes' | 'brows' | 'mouth' | 'body' | 'physics';

export interface ParamDefinition {
  id: ParamId;
  label: string;
  labelZh: string;
  group: ParamGroupId;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  unit?: string;
  readOnlyPhysics?: boolean;
}

export type ParamValues = Record<ParamId, number>;

export interface PartRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StudioCharacter {
  id: 'langcore';
  name: string;
  studioTitle: string;
  rigUrl: string;
}

export const STUDIO_CHARACTERS: StudioCharacter[] = [
  { id: 'langcore', name: '星穹猫娘', studioTitle: '星穹猫娘 Live2D Studio', rigUrl: './model/rig.json' },
];

export interface Live2DPartMeta {
  id: string;
  name: string;
  nameZh: string;
  group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
  src: string;
  zIndex: number;
  pivot: [number, number];
  bounds: PartRect;
  meshCols: number;
  meshRows: number;
  visible: boolean;
  opacity: number;
  clipBy?: string;
}

export interface RigManifest {
  modelName: string;
  version: string;
  canvasWidth: number;
  canvasHeight: number;
  headPivot: [number, number];
  neckPivot: [number, number];
  eyeLCenter: [number, number];
  eyeRCenter: [number, number];
  mouthCenter: [number, number];
  parts: Live2DPartMeta[];
}

export interface ExpressionPreset {
  id: string;
  name: string;
  nameZh: string;
  accent: string;
  description: string;
  params: Partial<ParamValues>;
}

export interface VowelPreset {
  id: 'A' | 'I' | 'U' | 'E' | 'O' | 'REST';
  label: string;
  kana: string;
  params: Partial<ParamValues>;
}

export interface PhysicsConfig {
  enabled: boolean;
  hairStiffness: number;
  hairDamping: number;
  eyeJellyIntensity: number;
  clothIntensity: number;
  earBounce: number;
  breathEnabled: boolean;
  breathSpeed: number;
  breathAmp: number;
  autoBlink: boolean;
  blinkInterval: number;
  ledPulse: boolean;
}

export type TrackingMode = 'manual' | 'cursor' | 'demo' | 'webcam';

export interface FaceTrackingConfig {
  mode: TrackingMode;
  mirror: boolean;
  privacyMode: boolean;
  smoothing: number;
  headSensitivity: number;
  eyeSensitivity: number;
  mouthSensitivity: number;
  showLandmarks: boolean;
  audioLipSync: boolean;
}

export interface TrackingTelemetry {
  active: boolean;
  fps: number;
  latencyMs?: number;
  delegate?: 'GPU' | 'CPU';
  faceDetected: boolean;
  confidence: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
  eyeBlinkL: number;
  eyeBlinkR: number;
  error?: string;
}

export interface RenderOptions {
  showMeshWireframe: boolean;
  showPivots: boolean;
  showBounds: boolean;
  backgroundStyle: 'studio' | 'transparent' | 'dark' | 'chroma';
  zoom: number;
  panX: number;
  panY: number;
}

export const PARAM_DEFINITIONS: ParamDefinition[] = [
  // Head
  { id: 'ParamAngleX', label: 'Angle X', labelZh: '左右转 (X)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleY', label: 'Angle Y', labelZh: '上下抬 (Y)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleZ', label: 'Angle Z', labelZh: '倾斜 (Z)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },

  // Eyes
  { id: 'ParamEyeLOpen', label: 'Left Eye Open', labelZh: '左眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeROpen', label: 'Right Eye Open', labelZh: '右眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeLLowerLid', label: 'Left Lower Lid', labelZh: '左下眼睑', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeRLowerLid', label: 'Right Lower Lid', labelZh: '右下眼睑', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeLSmile', label: 'Left Eye Smile', labelZh: '左眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeRSmile', label: 'Right Eye Smile', labelZh: '右眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallX', label: 'Gaze X', labelZh: '视线水平', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallY', label: 'Gaze Y', labelZh: '视线垂直', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeStarry', label: 'Starry Eyes', labelZh: '星星眼', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },

  // Brows
  { id: 'ParamBrowLY', label: 'Left Brow Y', labelZh: '左眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRY', label: 'Right Brow Y', labelZh: '右眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLAngle', label: 'Left Brow Angle', labelZh: '左眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRAngle', label: 'Right Brow Angle', labelZh: '右眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLForm', label: 'Left Brow Arch', labelZh: '左眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRForm', label: 'Right Brow Arch', labelZh: '右眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },

  // Mouth
  { id: 'ParamMouthOpenY', label: 'Mouth Open', labelZh: '张口幅度', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthForm', label: 'Mouth Form', labelZh: '嘴角弧度', group: 'mouth', min: -1, max: 1, defaultValue: 0.25, step: 0.01 },
  { id: 'ParamMouthCornerL', label: 'Left Mouth Corner', labelZh: '左嘴角扬起', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthCornerR', label: 'Right Mouth Corner', labelZh: '右嘴角扬起', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthFunnel', label: 'Mouth Funnel', labelZh: '圆唇 (O)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthPucker', label: 'Mouth Pucker', labelZh: '嘟嘴 (U)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthX', label: 'Mouth X', labelZh: '嘴角偏移', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheekPuff', label: 'Cheek Puff', labelZh: '鼓腮', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheek', label: 'Cheek Blush', labelZh: '脸颊红晕', group: 'mouth', min: 0, max: 1, defaultValue: 0.22, step: 0.01 },

  // Body & FX
  { id: 'ParamBodyAngleX', label: 'Body X', labelZh: '身体左右转', group: 'body', min: -15, max: 15, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleY', label: 'Body Y', labelZh: '身体前后仰', group: 'body', min: -10, max: 10, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleZ', label: 'Body Z', labelZh: '身体倾斜', group: 'body', min: -12, max: 12, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamArmL', label: 'Left Arm', labelZh: '左臂摆动', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamArmR', label: 'Right Arm', labelZh: '右臂摆动', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamBreath', label: 'Breath', labelZh: '呼吸', group: 'body', min: 0, max: 1, defaultValue: 0.5, step: 0.01 },
  { id: 'ParamCatEarGlow', label: 'Star Glow', labelZh: '星芒微光', group: 'body', min: 0, max: 1.5, defaultValue: 0.9, step: 0.01 },

  // Physics Outputs (Multi-Stage Root -> Mid -> Tip)
  { id: 'ParamHairFront', label: 'Bangs Root', labelZh: '前刘海根部', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairFrontMid', label: 'Bangs Mid', labelZh: '前刘海中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairFrontTip', label: 'Bangs Tip', labelZh: '前刘海发梢', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide1', label: 'Side Hair Root', labelZh: '侧发根部', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide2', label: 'Side Hair Mid', labelZh: '侧发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide3', label: 'Side Hair Tip', labelZh: '侧发发梢', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack1', label: 'Back Hair Root', labelZh: '后发根部', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack2', label: 'Back Hair Mid', labelZh: '后发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack3', label: 'Back Hair Tip', labelZh: '后发发尾', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBounceY', label: 'Hair Bounce Y', labelZh: '发丝垂弹', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamAhoge', label: 'Ahoge & Pin', labelZh: '呆毛与发夹', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamCatEarBounce', label: 'Cat Ear', labelZh: '猫耳弹性', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamCatEarL', label: 'Left Cat Ear', labelZh: '左猫耳摆动', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamCatEarR', label: 'Right Cat Ear', labelZh: '右猫耳摆动', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyX', label: 'Eye Jelly X', labelZh: '眼部高光 X', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyY', label: 'Eye Jelly Y', labelZh: '眼部高光 Y', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamLashWiggle', label: 'Lash Wiggle', labelZh: '睫毛微颤', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamSkirtSway', label: 'Skirt Upper', labelZh: '裙摆上层', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamSkirtLower', label: 'Skirt Hem', labelZh: '裙摆下沿', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamTailBase', label: 'Tail Base', labelZh: '猫尾根部', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamTailTip', label: 'Tail Tip', labelZh: '猫尾尾尖', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEarringSway', label: 'Earrings', labelZh: '耳饰与丝带', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamRibbonSway', label: 'Charms & Straps', labelZh: '腰链与缎带', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBodyFollowX', label: 'Torso Follow X', labelZh: '胸腔随动 X', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBodyFollowZ', label: 'Torso Follow Z', labelZh: '胸腔随动 Z', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
];

export function createDefaultParams(): ParamValues {
  const out = {} as ParamValues;
  for (const def of PARAM_DEFINITIONS) {
    out[def.id] = def.defaultValue;
  }
  return out;
}

export const VOWEL_PRESETS: VowelPreset[] = [
  {
    id: 'REST',
    label: '闭',
    kana: '–',
    params: {
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.25,
      ParamMouthCornerL: 0,
      ParamMouthCornerR: 0,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
    },
  },
  {
    id: 'A',
    label: 'A',
    kana: 'あ',
    params: {
      ParamMouthOpenY: 0.96,
      ParamMouthForm: 0.30,
      ParamMouthCornerL: 0.08,
      ParamMouthCornerR: 0.08,
      ParamMouthFunnel: 0.16,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
    },
  },
  {
    id: 'I',
    label: 'I',
    kana: 'い',
    params: {
      ParamMouthOpenY: 0.28,
      ParamMouthForm: 1.0,
      ParamMouthCornerL: 0.45,
      ParamMouthCornerR: 0.45,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
    },
  },
  {
    id: 'U',
    label: 'U',
    kana: 'う',
    params: {
      ParamMouthOpenY: 0.34,
      ParamMouthForm: -0.55,
      ParamMouthCornerL: -0.18,
      ParamMouthCornerR: -0.18,
      ParamMouthFunnel: 0.32,
      ParamMouthPucker: 0.98,
      ParamMouthX: 0,
    },
  },
  {
    id: 'E',
    label: 'E',
    kana: 'え',
    params: {
      ParamMouthOpenY: 0.58,
      ParamMouthForm: 0.68,
      ParamMouthCornerL: 0.26,
      ParamMouthCornerR: 0.26,
      ParamMouthFunnel: 0.04,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
    },
  },
  {
    id: 'O',
    label: 'O',
    kana: 'お',
    params: {
      ParamMouthOpenY: 0.88,
      ParamMouthForm: -0.32,
      ParamMouthCornerL: -0.10,
      ParamMouthCornerR: -0.10,
      ParamMouthFunnel: 0.96,
      ParamMouthPucker: 0.42,
      ParamMouthX: 0,
    },
  },
];

export const EXPRESSION_PRESETS: ExpressionPreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    nameZh: '默认',
    accent: '#2E66E5',
    description: '标准 Live2D 中性待机表情',
    params: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamEyeLLowerLid: 0,
      ParamEyeRLowerLid: 0,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
      ParamBrowLAngle: 0,
      ParamBrowRAngle: 0,
      ParamBrowLForm: 0,
      ParamBrowRForm: 0,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.25,
      ParamMouthCornerL: 0,
      ParamMouthCornerR: 0,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.22,
      ParamCatEarGlow: 0.9,
    },
  },
  {
    id: 'happy',
    name: 'Happy',
    nameZh: '开心',
    accent: '#3BA0F2',
    description: '温柔猫嘴微笑 · 笑眼弯弯',
    params: {
      ParamEyeLOpen: 0.85,
      ParamEyeROpen: 0.85,
      ParamEyeLLowerLid: 0.34,
      ParamEyeRLowerLid: 0.34,
      ParamEyeLSmile: 0.85,
      ParamEyeRSmile: 0.85,
      ParamEyeStarry: 0.22,
      ParamBrowLY: 0.2,
      ParamBrowRY: 0.2,
      ParamBrowLAngle: 0.16,
      ParamBrowRAngle: 0.16,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: 0.25,
      ParamMouthOpenY: 0,
      ParamMouthForm: 1.0,
      ParamMouthCornerL: 0.32,
      ParamMouthCornerR: 0.32,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.72,
      ParamCatEarGlow: 1.32,
    },
  },
  {
    id: 'focused',
    name: 'Focused',
    nameZh: '专注',
    accent: '#1D2C59',
    description: '冷静思索 · 设定集 FOCUSED',
    params: {
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamEyeLLowerLid: 0.14,
      ParamEyeRLowerLid: 0.14,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.35,
      ParamBrowRY: -0.35,
      ParamBrowLAngle: -0.45,
      ParamBrowRAngle: -0.45,
      ParamBrowLForm: -0.35,
      ParamBrowRForm: -0.35,
      ParamMouthOpenY: 0,
      ParamMouthForm: -0.38,
      ParamMouthCornerL: -0.18,
      ParamMouthCornerR: -0.18,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0.18,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.1,
      ParamCatEarGlow: 1.05,
    },
  },
  {
    id: 'amused',
    name: 'Amused',
    nameZh: '俏皮眨眼',
    accent: '#6EF24C',
    description: '单眼 Wink + 歪嘴俏皮笑 · AMUSED',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 1.02,
      ParamEyeLLowerLid: 0.35,
      ParamEyeRLowerLid: 0.22,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 0.4,
      ParamEyeStarry: 0.25,
      ParamBrowLY: 0.22,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.32,
      ParamBrowRAngle: 0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.52,
      ParamMouthForm: 0.92,
      ParamMouthCornerL: 0.55,
      ParamMouthCornerR: 0.14,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0.45,
      ParamCheekPuff: 0,
      ParamCheek: 0.72,
      ParamCatEarGlow: 1.28,
    },
  },
  {
    id: 'sleepy',
    name: 'Sleepy',
    nameZh: '困倦',
    accent: '#7E93BE',
    description: '轻闭双眼微张嘴 · SLEEPY',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLLowerLid: 0.08,
      ParamEyeRLowerLid: 0.08,
      ParamEyeLSmile: 0.12,
      ParamEyeRSmile: 0.12,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.28,
      ParamBrowRY: -0.28,
      ParamBrowLAngle: 0.45,
      ParamBrowRAngle: 0.45,
      ParamBrowLForm: -0.15,
      ParamBrowRForm: -0.15,
      ParamMouthOpenY: 0.24,
      ParamMouthForm: -0.22,
      ParamMouthCornerL: -0.10,
      ParamMouthCornerR: -0.10,
      ParamMouthFunnel: 0.55,
      ParamMouthPucker: 0.35,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.52,
      ParamCatEarGlow: 0.32,
    },
  },
  {
    id: 'shy',
    name: 'Pout / Shy',
    nameZh: '鼓腮害羞',
    accent: '#F472B6',
    description: '脸颊鼓起 + 泛红害羞嘟嘴',
    params: {
      ParamEyeLOpen: 0.92,
      ParamEyeROpen: 0.92,
      ParamEyeLLowerLid: 0.16,
      ParamEyeRLowerLid: 0.16,
      ParamEyeLSmile: 0.25,
      ParamEyeRSmile: 0.25,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.2,
      ParamBrowRY: 0.2,
      ParamBrowLAngle: 0.55,
      ParamBrowRAngle: 0.55,
      ParamBrowLForm: 0.4,
      ParamBrowRForm: 0.4,
      ParamMouthOpenY: 0.18,
      ParamMouthForm: -0.5,
      ParamMouthCornerL: -0.25,
      ParamMouthCornerR: -0.25,
      ParamMouthFunnel: 0.4,
      ParamMouthPucker: 0.95,
      ParamMouthX: -0.25,
      ParamCheekPuff: 0.92,
      ParamCheek: 1.0,
      ParamCatEarGlow: 0.72,
    },
  },
  {
    id: 'surprised',
    name: 'Starry / Wow',
    nameZh: '星芒惊喜',
    accent: '#5FD3F3',
    description: '异色瞳四芒星亮眼 + 圆唇 O 型 + 摇尾与星芒微光',
    params: {
      ParamEyeLOpen: 1.22,
      ParamEyeROpen: 1.22,
      ParamEyeLLowerLid: -0.24,
      ParamEyeRLowerLid: -0.24,
      ParamEyeLSmile: 0.15,
      ParamEyeRSmile: 0.15,
      ParamEyeStarry: 1.0,
      ParamBrowLY: 0.9,
      ParamBrowRY: 0.9,
      ParamBrowLAngle: 0.35,
      ParamBrowRAngle: 0.35,
      ParamBrowLForm: 0.65,
      ParamBrowRForm: 0.65,
      ParamMouthOpenY: 0.86,
      ParamMouthForm: -0.25,
      ParamMouthCornerL: -0.05,
      ParamMouthCornerR: -0.05,
      ParamMouthFunnel: 0.94,
      ParamMouthPucker: 0.42,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.58,
      ParamCatEarGlow: 1.5,
    },
  },
  {
    id: 'smug',
    name: 'Smug',
    nameZh: '得意坏笑',
    accent: '#A78BFA',
    description: '半眯眼 + 歪嘴自信笑',
    params: {
      ParamEyeLOpen: 0.72,
      ParamEyeROpen: 0.66,
      ParamEyeLLowerLid: 0.24,
      ParamEyeRLowerLid: 0.30,
      ParamEyeLSmile: 0.45,
      ParamEyeRSmile: 0.45,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.32,
      ParamBrowRY: -0.22,
      ParamBrowLAngle: -0.35,
      ParamBrowRAngle: -0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: -0.25,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.72,
      ParamMouthCornerL: 0.72,
      ParamMouthCornerR: -0.18,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0.55,
      ParamCheekPuff: 0,
      ParamCheek: 0.32,
      ParamCatEarGlow: 1.2,
    },
  },
];
