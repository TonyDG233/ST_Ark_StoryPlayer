export interface HostAudioDiagnostics {
  bgm: string | null;
  introUrl: string | null;
  loopUrl: string | null;
  scriptBgmVolume: number;
  masterBgm: number;
  masterSfx: number;
  muted: boolean;
  autoplayBlocked?: boolean;
  sfxChannels: string[];
  backend: string;
}

export interface HostMetrics {
  frame: { width: number; height: number };
  slots: Array<{
    slot: number;
    active: boolean;
    focused: boolean;
    dimmed: boolean;
    zIndex: number;
    filter: string;
    left: number;
    top: number;
    width: number;
    height: number;
    centerX: number;
    mediaTag: string | null;
    mediaClass: string | null;
    mediaSrc: string | null;
    canvasSize: { width: number; height: number } | null;
  }>;
  cameraContainsCaption: boolean;
  cameraFilter: string;
  skinFilter: string;
  bgTransform: string;
  bgFilter: string;
  spriteFilter: string;
  cgTransform: string;
  cutinCount: number;
  interludeCount: number;
  cgItemCount: number;
  animTexts: string[];
  theaterMode: boolean;
  curtains: Array<{ direction: number; width: number; height: number }>;
  subtitle: string;
  stickers: Array<{
    id: string;
    text: string;
    left?: number;
    top?: number;
    width?: number;
    fontSize?: number;
  }>;
  largeBg?: {
    visible: boolean;
    layout: string | null;
    transform: string;
    tiles: Array<{
      id: string;
      left: number;
      top: number;
      width: number;
      height: number;
      rect: {
        top: number;
        right: number;
        bottom: number;
        left: number;
        width: number;
        height: number;
      };
    }>;
  };
  overlayRect?: {
    top: number;
    right: number;
    bottom: number;
    left: number;
    opacity: number;
  } | null;
  cgRect?: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  } | null;
  richSpans?: Array<{
    text: string;
    color: string;
    fontWeight: string;
    fontStyle: string;
    fontSize: string;
  }>;
  item: {
    boxWidth: number;
    boxHeight: number;
    imgWidth: number;
    imgHeight: number;
    naturalWidth: number;
  } | null;
  popupText: string;
  effects: {
    activeBgEffects: string[];
    activeOneshotEffects: string[];
    bgHasDrawn: boolean;
    fgHasDrawn: boolean;
  } | null;
  audio: HostAudioDiagnostics | null;
  hudBtns: Array<{ icon?: string; hasSvg: boolean; rect: { width: number; height: number } }>;
  speaker: string;
  text: string;
  progress: string;
  snapshot: {
    phase: string;
    dialogueIndex: number;
    totalDialogues: number;
    typing?: boolean;
    auto: boolean;
    hiddenUi: boolean;
    overlay: string;
    decisionOptions: string[] | null;
  } | null;
}

export interface HostApi {
  ready: Promise<void>;
  loadPreset(
    name: string,
    options?: { instant?: boolean },
  ): Promise<{ warnings: string[]; applied: number }>;
  playDsl(
    dsl: string,
    label?: string,
    options?: { instant?: boolean; maxOps?: number },
  ): Promise<{ warnings: string[]; applied: number }>;
  loadStory(
    relPath: string,
    options?: { instant?: boolean; maxOps?: number },
  ): Promise<{ warnings: string[]; applied: number }>;
  runDirector?: (
    payload?: Record<string, unknown>,
    options?: { instant?: boolean; autoPlay?: boolean },
  ) => Promise<Record<string, unknown>>;
  getDirectorMeta?: () => Record<string, unknown> | null;
  getLayoutMetrics(): HostMetrics;
}

declare global {
  interface Window {
    __ARK_LOCAL_HOST__?: HostApi;
  }
}
