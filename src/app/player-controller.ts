/**
 * 正式交互式播放状态机（ADR-001 组合根层）：
 * 装配 StageRenderer + AvgSkin + 只读分页打字机 + Predicate 分支过滤 +
 * 历史快照回溯（上一句 / LOG 回跳）+ 自动播放（OFF 绝不误推进）+ 跳过（遇未选 Decision 停靠）。
 * 完全不依赖 SillyTavern 宿主，本地独立预览与酒馆浮层共用同一套本体。
 */

import type { PortraitLayoutTable } from '../core/data/catalogs';
import type { StageOp, StageScript } from '../core/ir/schema';
import { stageAt } from '../core/stage/stage-at';
import { expandStoryMacros, type MacroContext } from '../core/text/macros';
import {
  paginateRichText,
  type RichChar,
  type RichTextPage,
  sliceRichRuns,
} from '../core/text/rich-text';
import type { AssetLoader } from '../ui/asset-loader';
import { createTimerClock, type TimerClock } from '../ui/internal/clock';
import { prefersReducedMotion } from '../ui/internal/motion';
import {
  type AvgSkin,
  createAvgSkin,
  DEFAULT_SKIN_PREFERENCES,
  type SkinDiagnosticsSnapshot,
  type SkinExtensionSettings,
  type SkinHistoryItem,
  type SkinOverlayMode,
  type SkinPortraitCharacterOption,
  type SkinPortraitOverrides,
  type SkinPreferences,
  type SkinUploadedPortraitResult,
} from '../ui/skin/skin';
import type { CustomPortraitMeta } from '../ui/sprites';
import { createStageRenderer, type StageRenderer } from '../ui/stage-renderer';

export interface StoryPlayerControllerOptions {
  readonly doc?: Document;
  readonly container: HTMLElement;
  readonly assetLoader: AssetLoader;
  readonly portraitLayouts?: PortraitLayoutTable;
  readonly clock?: TimerClock;
  readonly instant?: boolean;
  readonly reducedMotion?: boolean;
  readonly preferences?: Partial<SkinPreferences>;
  readonly macros?: MacroContext;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly storageKey?: string;
  readonly extensionSettings?: SkinExtensionSettings;
  readonly onExtensionSettingsChange?: (next: SkinExtensionSettings) => void;
  readonly onClearDirectorCache?: () => Promise<number> | number;
  readonly onGetDiagnostics?: () => Promise<SkinDiagnosticsSnapshot> | SkinDiagnosticsSnapshot;
  readonly onRefreshFloorButton?: () => number | null;
  readonly onJumpToRenderedFloor?: (mesId: number) => void;
  readonly onRedirectActiveFloor?: () => void;
  readonly onReplay?: () => Promise<boolean> | boolean;
  readonly portraitOverrides?: SkinPortraitOverrides;
  readonly onPortraitOverridesChange?: (next: SkinPortraitOverrides) => void | Promise<void>;
  readonly portraitCatalog?: readonly SkinPortraitCharacterOption[];
  readonly onLoadPortraitCatalog?: () =>
    | Promise<readonly SkinPortraitCharacterOption[]>
    | readonly SkinPortraitCharacterOption[];
  readonly onUploadUserPortraitFile?: (
    file: File,
    options?: { readonly removeSolidBg?: boolean },
  ) => Promise<SkinUploadedPortraitResult> | SkinUploadedPortraitResult;
  readonly onExportSidecarArchive?: () => Promise<string> | string;
  readonly onImportSidecarArchive?: (
    rawJson: string,
  ) => Promise<{ readonly hydratedCount: number }> | { readonly hydratedCount: number };
  readonly onCheckUpdates?: () => void;
  readonly onApplyUpdate?: () => void;
  readonly onOverlayChange?: (mode: SkinOverlayMode) => void;
  readonly onExit?: () => void;
  readonly onToggleFullscreen?: () => void;
  readonly onSendReply?: (text: string) => void | Promise<void>;
  readonly onPreferencesChange?: (prefs: SkinPreferences) => void;
  readonly onStateChange?: (snapshot: StoryPlayerSnapshot) => void;
}

export interface AppendOpsMeta {
  readonly isFinal?: boolean;
  readonly allLinesCovered?: boolean;
  readonly batchIndex?: number;
  readonly totalBatches?: number;
  readonly partial?: boolean;
  readonly statusLabel?: string | null;
}

export interface StoryPlayerSnapshot {
  readonly phase:
    | 'idle'
    | 'playing'
    | 'waiting_input'
    | 'waiting_decision'
    | 'waiting_stream'
    | 'ended';
  readonly opIndex: number;
  readonly totalOps: number;
  readonly dialogueIndex: number;
  readonly totalDialogues: number;
  readonly pageIndex: number;
  readonly totalPages: number;
  readonly speaker: string | null;
  readonly text: string;
  readonly typing: boolean;
  readonly auto: boolean;
  readonly hiddenUi: boolean;
  readonly overlay: SkinOverlayMode;
  readonly decisionOptions: readonly string[] | null;
  readonly warnings: readonly string[];
  readonly streaming: boolean;
  readonly streamStatusLabel: string | null;
  readonly playedSliceWatermark: number;
  readonly partialStream: boolean;
}

export interface StoryPlayerController {
  readonly renderer: StageRenderer;
  readonly skin: AvgSkin;
  load(
    script: StageScript,
    options?: {
      readonly startImmediately?: boolean;
      readonly startBeatIndex?: number;
      readonly streaming?: boolean;
      readonly allLinesCovered?: boolean;
      readonly streamStatusLabel?: string | null;
    },
  ): Promise<void>;
  appendOps(newOps: readonly StageOp[], meta?: AppendOpsMeta): Promise<void>;
  advance(): Promise<void>;
  prev(): Promise<void>;
  skip(): Promise<void>;
  replay(): Promise<void>;
  setAuto(on: boolean): void;
  toggleAuto(): void;
  choose(index: number): Promise<void>;
  jumpToHistory(historyIndex: number): Promise<void>;
  setHiddenUi(hidden: boolean): void;
  setOverlay(mode: SkinOverlayMode): void;
  setPreferences(prefs: Partial<SkinPreferences>): void;
  getPreferences(): SkinPreferences;
  setMacros(macros?: MacroContext): void;
  setPortraitLayouts(layouts?: PortraitLayoutTable): void;
  setCustomPortraitMeta(meta: CustomPortraitMeta): void;
  getSnapshot(): StoryPlayerSnapshot;
  dispose(): void;
}

interface HistoryEntry {
  readonly opIndex: number;
  readonly speaker: string | null;
  readonly text: string;
  readonly decisionValue: string | null;
  /** 主时间线未发生分支偏离时，仅记录前缀长度，避免每拍 O(N) 克隆 executedOps。 */
  readonly executedOpCount: number;
  readonly branchedOps: readonly StageOp[] | null;
}

/** 原版 PC 2.7.91 自动播放三档等待公式：`baseMs + perCharMs * length`。 */
const AUTO_SPEED_GEARS: readonly { readonly baseMs: number; readonly perCharMs: number }[] = [
  { baseMs: 1500, perCharMs: 30 },
  { baseMs: 500, perCharMs: 15 },
  { baseMs: 250, perCharMs: 10 },
];

const DEFAULT_STORAGE_KEY = 'ark_story_player_prefs_v1';
const MAX_CHARS_PER_PAGE = 120;

function readStoredPreferences(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  key: string,
): Partial<SkinPreferences> {
  if (storage === null || storage === undefined) {
    return {};
  }
  try {
    const raw = storage.getItem(key);
    if (raw === null) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return {};
    }
    const rec = parsed as Record<string, unknown>;
    const out: Partial<SkinPreferences> = {};
    if (rec.fontSize === 20 || rec.fontSize === 24 || rec.fontSize === 28) {
      (out as { fontSize: 20 | 24 | 28 }).fontSize = rec.fontSize;
    }
    if (rec.lineSpace === 8 || rec.lineSpace === 10 || rec.lineSpace === 15) {
      (out as { lineSpace: 8 | 10 | 15 }).lineSpace = rec.lineSpace;
    }
    if (
      rec.dialogAlpha === 25 ||
      rec.dialogAlpha === 50 ||
      rec.dialogAlpha === 75 ||
      rec.dialogAlpha === 100
    ) {
      (out as { dialogAlpha: 25 | 50 | 75 | 100 }).dialogAlpha = rec.dialogAlpha;
    }
    if (
      rec.typeDelayMs === 60 ||
      rec.typeDelayMs === 40 ||
      rec.typeDelayMs === 16 ||
      rec.typeDelayMs === 0
    ) {
      (out as { typeDelayMs: 60 | 40 | 16 | 0 }).typeDelayMs = rec.typeDelayMs;
    }
    if (rec.autoSpeedLevel === 0 || rec.autoSpeedLevel === 1 || rec.autoSpeedLevel === 2) {
      (out as { autoSpeedLevel: 0 | 1 | 2 }).autoSpeedLevel = rec.autoSpeedLevel;
    }
    if (typeof rec.muted === 'boolean') {
      (out as { muted: boolean }).muted = rec.muted;
    }
    if (typeof rec.bgmVolume === 'number' && Number.isFinite(rec.bgmVolume)) {
      (out as { bgmVolume: number }).bgmVolume = Math.max(0, Math.min(1, rec.bgmVolume));
    }
    if (typeof rec.sfxVolume === 'number' && Number.isFinite(rec.sfxVolume)) {
      (out as { sfxVolume: number }).sfxVolume = Math.max(0, Math.min(1, rec.sfxVolume));
    }
    if (typeof rec.showProgress === 'boolean') {
      (out as { showProgress: boolean }).showProgress = rec.showProgress;
    }
    if (typeof rec.uiMotion === 'boolean') {
      (out as { uiMotion: boolean }).uiMotion = rec.uiMotion;
    }
    if (typeof rec.mobileAutoLandscape === 'boolean') {
      (out as { mobileAutoLandscape: boolean }).mobileAutoLandscape = rec.mobileAutoLandscape;
    }
    return out;
  } catch {
    return {};
  }
}

export function createStoryPlayerController(
  options: StoryPlayerControllerOptions,
): StoryPlayerController {
  const { container, assetLoader } = options;
  const doc = options.doc ?? container.ownerDocument;
  const clock = options.clock ?? createTimerClock(doc);
  const reduced = options.reducedMotion ?? prefersReducedMotion(doc);
  const instantRender = options.instant ?? false;
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  const storage =
    options.storage !== undefined
      ? options.storage
      : (() => {
          try {
            return doc.defaultView?.localStorage ?? null;
          } catch {
            return null;
          }
        })();

  let prefs: SkinPreferences = {
    ...DEFAULT_SKIN_PREFERENCES,
    ...readStoredPreferences(storage, storageKey),
    ...(options.preferences ?? {}),
  };

  const stageWrap = doc.createElement('div');
  stageWrap.className = 'ark-sp-player-stage';
  container.appendChild(stageWrap);

  let activeMacros: MacroContext | undefined = options.macros;

  const renderer = createStageRenderer({
    doc,
    container: stageWrap,
    assetLoader,
    clock,
    instant: instantRender,
    reducedMotion: reduced,
    dialogMode: 'external',
    onOverlayTypingComplete: () => {
      if (disposed || phase !== 'waiting_input') {
        return;
      }
      if (!renderer.getOverlayText().isTyping()) {
        typing = false;
        syncUi();
        scheduleAutoAdvance();
      }
    },
    ...(activeMacros === undefined ? {} : { macros: activeMacros }),
    ...(options.portraitLayouts === undefined ? {} : { portraitLayouts: options.portraitLayouts }),
  });

  function expand(raw: string): string {
    return expandStoryMacros(raw, activeMacros);
  }

  let mutableOps: StageOp[] = [];
  let script: StageScript = { irVersion: 1, source: 'dsl', ops: mutableOps };
  let phase: StoryPlayerSnapshot['phase'] = 'idle';
  let cursor = -1;
  let playedSliceWatermark = -1;
  let streamFinal = true;
  let linesComplete = true;
  let partialStream = false;
  let streamStatusLabel: string | null = null;
  let totalDialogues = 0;
  let activeDecisionValue: string | null = null;
  let predicateActive = true;
  let pendingDecision: Extract<StageOp, { op: 'flow.decision' }> | null = null;
  let executedOps: StageOp[] = [];
  let timelineOps: StageOp[] = [];
  let timelineDiverged = false;
  let history: HistoryEntry[] = [];
  let currentHistoryIndex = -1;
  let currentSpeaker: string | null = null;
  let multilineBuffer = '';
  let multilineOpen = false;
  let currentPages: RichTextPage[] = [];
  let pageIndex = 0;
  let typingChars: readonly RichChar[] = [];
  let revealedCount = 0;
  let typing = false;
  let auto = false;
  let hiddenUi = false;
  let theaterMode = false;
  let labelMap = new Map<string, number>();
  let warpCount = 0;
  let disposed = false;
  let runToken = 0;
  const warnings: string[] = [];
  let typeTimer: unknown = null;
  let typeRafHandle: number | null = null;
  let autoTimer: unknown = null;
  const view = doc.defaultView;
  const useRafTyping =
    options.clock === undefined &&
    view !== null &&
    typeof view.requestAnimationFrame === 'function' &&
    typeof view.cancelAnimationFrame === 'function';

  function clearTypeTimer(): void {
    if (typeTimer !== null) {
      clock.clearTimeout(typeTimer);
      typeTimer = null;
    }
    if (
      typeRafHandle !== null &&
      view !== null &&
      typeof view.cancelAnimationFrame === 'function'
    ) {
      view.cancelAnimationFrame(typeRafHandle);
      typeRafHandle = null;
    }
  }

  function clearAutoTimer(): void {
    if (autoTimer !== null) {
      clock.clearTimeout(autoTimer);
      autoTimer = null;
    }
  }

  function applyAudioPreferences(): void {
    const audio = renderer.getAudio();
    audio.setMuted(prefs.muted);
    audio.setVolume('bgm', prefs.bgmVolume);
    audio.setVolume('sfx', prefs.sfxVolume);
  }

  function persistPreferences(): void {
    if (storage === null) {
      return;
    }
    try {
      storage.setItem(storageKey, JSON.stringify(prefs));
    } catch {
      // 存储受限时降级为本页内存态。
    }
  }

  function recordExecutedOp(op: StageOp): void {
    const idx = executedOps.length;
    executedOps.push(op);
    if (!timelineDiverged) {
      if (idx === timelineOps.length) {
        timelineOps.push(op);
      } else if (timelineOps[idx] !== op) {
        timelineDiverged = true;
      }
    }
  }

  function captureHistoryOps(): {
    readonly executedOpCount: number;
    readonly branchedOps: readonly StageOp[] | null;
  } {
    if (!timelineDiverged && executedOps.length <= timelineOps.length) {
      return { executedOpCount: executedOps.length, branchedOps: null };
    }
    return { executedOpCount: executedOps.length, branchedOps: [...executedOps] };
  }

  function resolveHistoryOps(entry: HistoryEntry): StageOp[] {
    if (entry.branchedOps !== null) {
      return [...entry.branchedOps];
    }
    return timelineOps.slice(0, entry.executedOpCount);
  }

  function currentPageText(): string {
    return currentPages[pageIndex]?.text ?? '';
  }

  function buildHistoryItems(): SkinHistoryItem[] {
    return history.map((entry, idx) => ({
      index: idx,
      speaker: entry.speaker,
      text: entry.text,
      current: idx === currentHistoryIndex,
    }));
  }

  function updateProgressLabel(): void {
    if (totalDialogues === 0) {
      skin.setProgress('');
      return;
    }
    const lineNum = Math.max(0, currentHistoryIndex + 1);
    const pageSuffix =
      currentPages.length > 1 ? ` · 页 ${pageIndex + 1}/${currentPages.length}` : '';
    const streamSuffix = streamFinal || linesComplete ? '' : '+';
    skin.setProgress(`${lineNum} / ${totalDialogues}${streamSuffix}${pageSuffix}`);
  }

  function syncUi(): void {
    skin.setAuto(auto);
    skin.setPrevDisabled(currentHistoryIndex <= 0 && pageIndex <= 0);
    skin.setSkipDisabled(
      phase === 'ended' ||
        phase === 'idle' ||
        phase === 'waiting_decision' ||
        phase === 'waiting_stream',
    );
    skin.setEnded(phase === 'ended');
    skin.setStreamStatus(
      phase === 'waiting_stream' ? (streamStatusLabel ?? '正在生成后续演出…') : streamStatusLabel,
      phase === 'waiting_stream',
    );
    updateProgressLabel();
    options.onStateChange?.(getSnapshot());
  }

  function scheduleAutoAdvance(): void {
    clearAutoTimer();
    // 铁律：auto === false 时绝不允许调度任何自动推进定时器！
    if (
      disposed ||
      !auto ||
      typing ||
      phase !== 'waiting_input' ||
      skin.getOverlay() !== 'none' ||
      hiddenUi
    ) {
      return;
    }
    const gear = AUTO_SPEED_GEARS[prefs.autoSpeedLevel] ?? AUTO_SPEED_GEARS[0];
    const textLen = currentPageText().length;
    const waitMs = (gear?.baseMs ?? 1500) + (gear?.perCharMs ?? 30) * textLen;
    autoTimer = clock.setTimeout(() => {
      autoTimer = null;
      if (!disposed && auto && phase === 'waiting_input' && skin.getOverlay() === 'none') {
        void advanceInternal(true);
      }
    }, waitMs);
  }

  function finishTyping(): void {
    clearTypeTimer();
    typing = false;
    revealedCount = typingChars.length;
    const page = currentPages[pageIndex];
    if (page !== undefined) {
      skin.setRichRuns(page.runs, { incremental: true });
    } else {
      skin.setText('');
    }
    skin.setAdvance(true);
    syncUi();
    scheduleAutoAdvance();
  }

  let fastForwardBeat = false;
  let preloadEpoch = 0;
  let preloadActiveCount = 0;
  const MAX_PRELOAD_CONCURRENCY = 4;
  const preloadSeenKeys = new Set<string>();
  const preloadQueue: { key: string; run: () => Promise<void> }[] = [];

  function resetPreloadQueue(): void {
    preloadEpoch += 1;
    preloadQueue.length = 0;
    preloadSeenKeys.clear();
  }

  function pumpPreloadQueue(epoch: number): void {
    while (
      !disposed &&
      epoch === preloadEpoch &&
      preloadActiveCount < MAX_PRELOAD_CONCURRENCY &&
      preloadQueue.length > 0
    ) {
      const task = preloadQueue.shift();
      if (task === undefined) break;
      preloadActiveCount += 1;
      void task
        .run()
        .catch(() => undefined)
        .finally(() => {
          preloadActiveCount -= 1;
          if (!disposed && epoch === preloadEpoch) {
            pumpPreloadQueue(epoch);
          }
        });
    }
  }

  function enqueuePreloadOps(opsSlice: readonly StageOp[], prioritize = false): void {
    if (disposed || instantRender || opsSlice.length === 0) {
      return;
    }
    const sprites = renderer.getSprites();
    const audio = renderer.getAudio();
    const collected: { key: string; run: () => Promise<void> }[] = [];
    const batchSeen = new Set<string>();
    const pushTask = (key: string, run: () => Promise<void>): void => {
      if (batchSeen.has(key)) return;
      batchSeen.add(key);
      if (preloadSeenKeys.has(key)) {
        if (prioritize) {
          const idx = preloadQueue.findIndex((item) => item.key === key);
          if (idx > 0) {
            const [existing] = preloadQueue.splice(idx, 1);
            if (existing !== undefined) {
              collected.push(existing);
            }
          }
        }
        return;
      }
      preloadSeenKeys.add(key);
      collected.push({ key, run });
    };

    for (const op of opsSlice) {
      if (op.op === 'stage.background' && op.id !== null && op.id !== 'bg_black') {
        const bgId = op.id;
        pushTask(`bg:${bgId}`, () => options.assetLoader.preloadImage(bgId, 'background'));
      } else if (op.op === 'stage.image' && op.id !== null) {
        const cgId = op.id;
        pushTask(`cg:${cgId}`, () => options.assetLoader.preloadImage(cgId, 'cg'));
      } else if (op.op === 'actor.enter') {
        const pid = op.portraitId;
        const expr = op.expr ?? null;
        pushTask(`actor:${pid}:${expr ?? ''}`, () => sprites.preload(pid, expr));
      } else if (op.op === 'actor.pose' && op.portraitId !== undefined) {
        const pid = op.portraitId;
        const expr = op.expr ?? null;
        pushTask(`actor:${pid}:${expr ?? ''}`, () => sprites.preload(pid, expr));
      } else if (op.op === 'stage.cutin' && op.portraitId !== null) {
        const pid = op.portraitId;
        const expr = op.expr ?? null;
        pushTask(`actor:${pid}:${expr ?? ''}`, () => sprites.preload(pid, expr));
      } else if (op.op === 'audio.sfx') {
        const sfxKey = op.key;
        const url = options.assetLoader.resolveUrl(sfxKey, 'sfx');
        if (url !== null) {
          pushTask(`sfx:${sfxKey}`, () => audio.preloadSfx(url));
        }
      }
    }

    if (collected.length === 0) {
      return;
    }
    if (prioritize) {
      preloadQueue.unshift(...collected);
    } else {
      preloadQueue.push(...collected);
    }
    pumpPreloadQueue(preloadEpoch);
  }

  function startPageDisplay(showInstant: boolean): void {
    clearTypeTimer();
    clearAutoTimer();
    const page = currentPages[pageIndex];
    typingChars = page?.chars ?? [];
    skin.setSpeaker(currentSpeaker);
    skin.setCaptionVisible(true);

    const delayMs = showInstant || instantRender || reduced ? 0 : prefs.typeDelayMs;
    if (delayMs <= 0 || typingChars.length <= 1) {
      revealedCount = typingChars.length;
      typing = false;
      if (page !== undefined) {
        skin.setRichRuns(page.runs);
      } else {
        skin.setText('');
      }
      skin.setAdvance(true);
      syncUi();
      scheduleAutoAdvance();
      return;
    }

    // 首帧立即显示第 1 个字，避免点击后先闪空框再等一个 typeDelayMs 才出字
    revealedCount = 1;
    typing = true;
    skin.setRichRuns(sliceRichRuns(typingChars, 0, 1));
    skin.setAdvance(false);
    syncUi();

    if (useRafTyping && view !== null) {
      // 真实浏览器下走 rAF 时间累加 + 就地增量更新文本节点：零 replaceChildren、零每字 scrollTop 回流、掉帧自动追齐
      let startTs = 0;
      const tickRaf = (ts: number): void => {
        typeRafHandle = null;
        if (disposed || !typing) {
          return;
        }
        if (startTs === 0) {
          startTs = ts;
        }
        const targetCount = Math.min(
          typingChars.length,
          1 + Math.floor(Math.max(0, ts - startTs) / delayMs),
        );
        if (targetCount > revealedCount) {
          revealedCount = targetCount;
          skin.setRichRuns(sliceRichRuns(typingChars, 0, revealedCount), { incremental: true });
        }
        if (revealedCount >= typingChars.length) {
          finishTyping();
          return;
        }
        typeRafHandle = view.requestAnimationFrame(tickRaf);
      };
      typeRafHandle = view.requestAnimationFrame(tickRaf);
      return;
    }

    const step = (): void => {
      if (disposed || !typing) {
        return;
      }
      revealedCount = Math.min(typingChars.length, revealedCount + 1);
      skin.setRichRuns(sliceRichRuns(typingChars, 0, revealedCount), { incremental: true });
      if (revealedCount >= typingChars.length) {
        finishTyping();
        return;
      }
      typeTimer = clock.setTimeout(step, delayMs);
    };
    typeTimer = clock.setTimeout(step, delayMs);
  }

  function enterDialogue(
    speaker: string | null,
    text: string,
    opIdx: number,
    recordHistory: boolean,
    showInstant: boolean,
  ): void {
    const resolvedSpeaker = speaker === null ? null : expand(speaker);
    const resolvedText = expand(text);
    currentSpeaker = resolvedSpeaker;
    currentPages = paginateRichText(resolvedText, {
      maxChars: MAX_CHARS_PER_PAGE,
      markdownEmphasis: script.source === 'annotations',
    });
    if (currentPages.length === 0) {
      currentPages = [
        {
          index: 0,
          start: 0,
          end: resolvedText.length,
          text: resolvedText,
          chars: [],
          runs: [],
        },
      ];
    }
    pageIndex = 0;
    phase = 'waiting_input';
    if (recordHistory) {
      const existingIdx = history.findIndex((item) => item.opIndex === opIdx);
      if (existingIdx >= 0) {
        currentHistoryIndex = existingIdx;
      } else {
        history.push({
          opIndex: opIdx,
          speaker: resolvedSpeaker,
          text: resolvedText,
          decisionValue: activeDecisionValue,
          ...captureHistoryOps(),
        });
        currentHistoryIndex = history.length - 1;
      }
    }
    startPageDisplay(showInstant);
    // 玩家读当前句时将紧随其后的若干拍延迟一拍再提权到后台预热队首，绝不抢占点击首帧绘制
    if (!showInstant && cursor + 1 < mutableOps.length) {
      const nextSlice = mutableOps.slice(cursor + 1, cursor + 28);
      const epoch = preloadEpoch;
      clock.setTimeout(() => {
        if (!disposed && epoch === preloadEpoch) {
          enqueuePreloadOps(nextSlice, true);
        }
      }, 0);
    }
  }

  function shouldRunPredicate(references: readonly string[] | null): boolean {
    if (references === null || references.length === 0) {
      return true;
    }
    if (activeDecisionValue === null) {
      return false;
    }
    return references.includes(activeDecisionValue);
  }

  /** 判断某条 flow.decision 是否位于脚本终态（其后不再有分支 Predicate 或后续叙事/对话指令）。 */
  function isTerminalDecisionOp(opIndex: number): boolean {
    if (!streamFinal) {
      return false;
    }
    for (let i = opIndex + 1; i < mutableOps.length; i += 1) {
      const next = mutableOps[i];
      if (next === undefined) continue;
      if (
        next.op === 'flow.predicate' ||
        next.op === 'flow.decision' ||
        next.op === 'text.say' ||
        next.op === 'text.narrate' ||
        next.op === 'text.multiline' ||
        next.op === 'text.subtitle' ||
        next.op === 'ui.popup'
      ) {
        return false;
      }
    }
    return true;
  }

  async function stepUntilStop(token: number, skipMode: boolean): Promise<void> {
    phase = 'playing';
    fastForwardBeat = false;
    syncUi();

    while (!disposed && token === runToken) {
      cursor += 1;
      if (cursor >= mutableOps.length) {
        if (!streamFinal) {
          // 边界 2（追尾等待态）：用户追上当前已落盘末拍且后台尚未完结，停留在当前拍等待后续 appendOps，绝不误判播完！
          cursor = mutableOps.length - 1;
          clearAutoTimer();
          clearTypeTimer();
          if (skipMode && history.length > 0) {
            const snapState = stageAt(executedOps, executedOps.length - 1);
            await renderer.applySnapshot(snapState);
            const last = history[history.length - 1];
            if (last !== undefined) {
              currentHistoryIndex = history.length - 1;
              enterDialogue(last.speaker, last.text, last.opIndex, false, true);
            }
          }
          phase = 'waiting_stream';
          streamStatusLabel = '正在生成后续演出…';
          syncUi();
          return;
        }
        phase = 'ended';
        auto = false;
        clearAutoTimer();
        clearTypeTimer();
        if (skipMode && history.length > 0) {
          // 跳过直达终态时，完整回放最终舞台快照并展示最后一句。
          const finalState = stageAt(executedOps, executedOps.length - 1);
          await renderer.applySnapshot(finalState);
          const last = history[history.length - 1];
          if (last !== undefined) {
            currentHistoryIndex = history.length - 1;
            enterDialogue(last.speaker, last.text, last.opIndex, false, true);
            phase = 'ended';
          }
        } else if (skipMode) {
          const finalState = stageAt(executedOps, executedOps.length - 1);
          await renderer.applySnapshot(finalState);
        }
        syncUi();
        return;
      }

      if (cursor > playedSliceWatermark) {
        playedSliceWatermark = cursor;
      }
      const op = mutableOps[cursor];
      if (op === undefined) {
        continue;
      }

      if (op.op === 'flow.predicate') {
        predicateActive = shouldRunPredicate(op.references);
        continue;
      }

      if (op.op === 'flow.label') {
        continue;
      }

      if (op.op === 'flow.warp') {
        if (predicateActive && warpCount < 16) {
          const targetIdx = labelMap.get(op.target);
          if (targetIdx !== undefined) {
            warpCount += 1;
            cursor = targetIdx;
            continue;
          }
        }
        continue;
      }

      if (op.op === 'flow.theater') {
        theaterMode = op.enabled;
        skin.element.toggleAttribute('data-theater', theaterMode);
        if (theaterMode) {
          auto = true;
        }
        syncUi();
        continue;
      }

      if (!predicateActive) {
        continue;
      }

      if (op.op === 'flow.decision') {
        predicateActive = true;
        auto = false;
        clearAutoTimer();
        clearTypeTimer();
        const terminal = isTerminalDecisionOp(cursor);
        if (skipMode) {
          // 跳过遇到未选 Decision 停靠，先把截止到此处的舞台状态渲染到位。
          const snapState = stageAt(executedOps, executedOps.length - 1);
          await renderer.applySnapshot(snapState);
          const last = history[history.length - 1];
          if (last !== undefined) {
            currentSpeaker = last.speaker;
            currentPages = paginateRichText(last.text, {
              maxChars: MAX_CHARS_PER_PAGE,
              markdownEmphasis: script.source === 'annotations',
            });
            pageIndex = Math.max(0, currentPages.length - 1);
            skin.setSpeaker(currentSpeaker);
            const curPage = currentPages[pageIndex];
            if (curPage !== undefined) {
              skin.setRichRuns(curPage.runs);
            } else {
              skin.setText('');
            }
            skin.setCaptionVisible(true);
            skin.setAdvance(true);
          }
        }
        pendingDecision = op;
        phase = terminal ? 'ended' : 'waiting_decision';
        skin.setDecision({
          options: op.options.map((opt) => expand(opt)),
          values: op.values,
          ...(terminal ? { terminal: true } : {}),
        });
        syncUi();
        return;
      }

      recordExecutedOp(op);

      if (op.op === 'text.say' || op.op === 'text.narrate') {
        multilineBuffer = '';
        multilineOpen = false;
        const speaker = op.op === 'text.say' ? expand(op.speaker) : null;
        const expandedText = expand(op.text);
        if (skipMode) {
          history.push({
            opIndex: cursor,
            speaker,
            text: expandedText,
            decisionValue: activeDecisionValue,
            ...captureHistoryOps(),
          });
          currentHistoryIndex = history.length - 1;
          continue;
        }
        enterDialogue(speaker, expandedText, cursor, true, false);
        return;
      }

      if (op.op === 'text.multiline') {
        const speaker = op.speaker !== undefined ? expand(op.speaker) : currentSpeaker;
        const expandedPart = expand(op.text);
        const combined = multilineOpen ? `${multilineBuffer}${expandedPart}` : expandedPart;
        multilineBuffer = op.end ? '' : combined;
        multilineOpen = !op.end;
        if (skipMode) {
          if (history.length > 0 && !op.end && history[history.length - 1]?.speaker === speaker) {
            const prev = history[history.length - 1];
            if (prev !== undefined) {
              history[history.length - 1] = {
                ...prev,
                opIndex: cursor,
                text: combined,
                ...captureHistoryOps(),
              };
            }
          } else {
            history.push({
              opIndex: cursor,
              speaker,
              text: combined,
              decisionValue: activeDecisionValue,
              ...captureHistoryOps(),
            });
            currentHistoryIndex = history.length - 1;
          }
          continue;
        }
        // 同一 Multiline 链合并为 LOG 中同一逻辑条。
        if (
          history.length > 0 &&
          currentHistoryIndex === history.length - 1 &&
          history[currentHistoryIndex]?.text !== combined &&
          combined.startsWith(history[currentHistoryIndex]?.text ?? '\u0000')
        ) {
          const prev = history[currentHistoryIndex];
          if (prev !== undefined) {
            history[currentHistoryIndex] = {
              ...prev,
              opIndex: cursor,
              text: combined,
              ...captureHistoryOps(),
            };
          }
          enterDialogue(speaker, combined, cursor, false, false);
        } else {
          enterDialogue(speaker, combined, cursor, true, false);
        }
        return;
      }

      if (op.op === 'text.subtitle') {
        const opWarnings = await renderer.applyOp(op, { instant: skipMode || instantRender });
        if (opWarnings.length > 0) {
          warnings.push(...opWarnings);
        }
        if (op.text !== null && !skipMode) {
          const resolvedSub = expand(op.text);
          skin.setCaptionVisible(false);
          phase = 'waiting_input';
          typing = renderer.getOverlayText().isTyping();
          currentPages = paginateRichText(resolvedSub, {
            maxChars: MAX_CHARS_PER_PAGE,
            markdownEmphasis: script.source === 'annotations',
          });
          pageIndex = 0;
          syncUi();
          if (!typing) {
            scheduleAutoAdvance();
          }
          return;
        }
        continue;
      }

      if (op.op === 'text.sticker') {
        const opWarnings = await renderer.applyOp(op, { instant: skipMode || instantRender });
        if (opWarnings.length > 0) {
          warnings.push(...opWarnings);
        }
        if (op.text !== null && op.block === true && !skipMode) {
          const resolvedSt = expand(op.text);
          skin.setCaptionVisible(false);
          phase = 'waiting_input';
          typing = renderer.getOverlayText().isTyping();
          currentPages = paginateRichText(resolvedSt, {
            maxChars: MAX_CHARS_PER_PAGE,
            markdownEmphasis: script.source === 'annotations',
          });
          pageIndex = 0;
          syncUi();
          if (!typing) {
            scheduleAutoAdvance();
          }
          return;
        }
        continue;
      }

      if (op.op === 'ui.popup') {
        const opWarnings = await renderer.applyOp(op, { instant: skipMode || instantRender });
        if (opWarnings.length > 0) {
          warnings.push(...opWarnings);
        }
        if (!skipMode) {
          const resolvedPop = expand(op.text);
          phase = 'waiting_input';
          typing = false;
          currentPages = paginateRichText(resolvedPop, {
            maxChars: MAX_CHARS_PER_PAGE,
            markdownEmphasis: script.source === 'annotations',
          });
          pageIndex = 0;
          syncUi();
          scheduleAutoAdvance();
          return;
        }
        continue;
      }

      if (skipMode) {
        continue;
      }

      if (op.op === 'ui.dialog') {
        skin.setCaptionVisible(op.visible);
        if (!op.visible) {
          skin.setSpeaker(null);
          skin.setText('');
          skin.setAdvance(false);
        } else if (op.head !== undefined) {
          skin.setSpeaker(op.head.replace(/^\$?avatar_/iu, ''));
        }
        continue;
      }

      // 零闪屏立绘预热：同拍退场后若紧跟新立绘入场（如官剧 [charslot]→[charslot(name=...)]），
      // 先并行把即将登场的立绘解码进缓存再执行退场，确保旧图撤除与新图上屏在同一帧内完成、无空白闪烁空隙。
      if (op.op === 'actor.exit' && !instantRender) {
        const preloads: Promise<void>[] = [];
        const sprites = renderer.getSprites();
        for (let look = cursor + 1; look < mutableOps.length && look <= cursor + 12; look += 1) {
          const upcoming = mutableOps[look];
          if (upcoming === undefined) {
            break;
          }
          if (
            upcoming.op === 'text.say' ||
            upcoming.op === 'text.narrate' ||
            upcoming.op === 'text.multiline' ||
            upcoming.op === 'text.subtitle' ||
            upcoming.op === 'ctrl.delay' ||
            upcoming.op === 'screen.fade' ||
            upcoming.op === 'flow.decision' ||
            upcoming.op === 'ui.location'
          ) {
            break;
          }
          if (upcoming.op === 'actor.enter') {
            preloads.push(sprites.preload(upcoming.portraitId, upcoming.expr ?? null));
          } else if (upcoming.op === 'actor.pose' && upcoming.portraitId !== undefined) {
            preloads.push(sprites.preload(upcoming.portraitId, upcoming.expr ?? null));
          }
        }
        if (preloads.length > 0) {
          // 最多等待 250ms 完成同帧无缝换图；若移动网络慢加载则直接放行，绝不让点击冻住
          await Promise.race([
            Promise.all(preloads),
            new Promise<void>((resolve) => {
              clock.setTimeout(resolve, 250);
            }),
          ]);
          if (disposed || token !== runToken) {
            return;
          }
        }
      }

      const opWarnings = await renderer.applyOp(op, { instant: instantRender || fastForwardBeat });
      if (opWarnings.length > 0) {
        warnings.push(...opWarnings);
      }
    }
  }

  async function advanceInternal(fromAuto: boolean): Promise<void> {
    if (
      disposed ||
      phase === 'idle' ||
      phase === 'waiting_decision' ||
      phase === 'waiting_stream'
    ) {
      return;
    }
    if (phase === 'playing') {
      if (!fromAuto && !theaterMode) {
        const bannerActive = renderer.getLocationBanner().isActive();
        if (bannerActive) {
          renderer.getLocationBanner().fastForwardExit();
        }
        fastForwardBeat = true;
        renderer.cancelPendingWaits({ keepBanner: bannerActive });
      }
      return;
    }
    if (!fromAuto && theaterMode) {
      // 原版 Theater 模式吞掉手动点击。
      return;
    }
    if (!fromAuto) {
      renderer.getAudio().unlock();
    }
    if (!fromAuto && auto) {
      // 原版 OnClickPress：手动点击立即退回手动模式。
      auto = false;
      clearAutoTimer();
    }
    if (phase === 'ended') {
      syncUi();
      return;
    }
    if (renderer.getOverlayText().finishTyping()) {
      typing = false;
      syncUi();
      scheduleAutoAdvance();
      return;
    }
    if (typing) {
      finishTyping();
      return;
    }
    if (pageIndex + 1 < currentPages.length) {
      pageIndex += 1;
      startPageDisplay(false);
      return;
    }
    runToken += 1;
    await stepUntilStop(runToken, false);
  }

  async function fastForwardToBeat(token: number, targetBeat: number): Promise<void> {
    phase = 'playing';
    while (!disposed && token === runToken) {
      cursor += 1;
      if (cursor >= script.ops.length) {
        break;
      }
      const op = script.ops[cursor];
      if (op === undefined) continue;
      if (op.op === 'flow.predicate') {
        predicateActive = shouldRunPredicate(op.references);
        continue;
      }
      if (op.op === 'flow.label') continue;
      if (op.op === 'flow.warp') {
        if (predicateActive && warpCount < 16) {
          const targetIdx = labelMap.get(op.target);
          if (targetIdx !== undefined) {
            warpCount += 1;
            cursor = targetIdx;
            continue;
          }
        }
        continue;
      }
      if (op.op === 'flow.theater') {
        theaterMode = op.enabled;
        skin.element.toggleAttribute('data-theater', theaterMode);
        continue;
      }
      if (!predicateActive) continue;
      if (op.op === 'flow.decision') {
        // 遇到交互选项时回退一步并停靠在该选项前的最后一句
        cursor -= 1;
        break;
      }
      recordExecutedOp(op);
      if (op.op === 'text.say' || op.op === 'text.narrate') {
        multilineBuffer = '';
        multilineOpen = false;
        const speaker = op.op === 'text.say' ? expand(op.speaker) : null;
        const expandedText = expand(op.text);
        history.push({
          opIndex: cursor,
          speaker,
          text: expandedText,
          decisionValue: activeDecisionValue,
          ...captureHistoryOps(),
        });
        currentHistoryIndex = history.length - 1;
        if (currentHistoryIndex >= targetBeat) {
          break;
        }
        continue;
      }
      if (op.op === 'text.multiline') {
        const speaker = op.speaker !== undefined ? expand(op.speaker) : currentSpeaker;
        const expandedPart = expand(op.text);
        const combined = multilineOpen ? `${multilineBuffer}${expandedPart}` : expandedPart;
        multilineBuffer = op.end ? '' : combined;
        multilineOpen = !op.end;
        if (history.length > 0 && !op.end && history[history.length - 1]?.speaker === speaker) {
          const prev = history[history.length - 1];
          if (prev !== undefined) {
            history[history.length - 1] = {
              ...prev,
              opIndex: cursor,
              text: combined,
              ...captureHistoryOps(),
            };
          }
        } else {
          history.push({
            opIndex: cursor,
            speaker,
            text: combined,
            decisionValue: activeDecisionValue,
            ...captureHistoryOps(),
          });
          currentHistoryIndex = history.length - 1;
        }
        if (op.end && currentHistoryIndex >= targetBeat) {
          break;
        }
      }
    }

    const landed = history[currentHistoryIndex];
    if (landed !== undefined) {
      const landedOps = resolveHistoryOps(landed);
      const snapState = stageAt(landedOps, landedOps.length - 1);
      const snapWarnings = await renderer.applySnapshot(snapState);
      if (snapWarnings.length > 0) {
        warnings.push(...snapWarnings);
      }
      enterDialogue(landed.speaker, landed.text, landed.opIndex, false, true);
      return;
    }
    cursor = -1;
    executedOps = [];
    timelineOps = [];
    timelineDiverged = false;
    await stepUntilStop(token, false);
  }

  async function restoreHistoryEntry(entryIndex: number, jumpToLastPage: boolean): Promise<void> {
    const entry = history[entryIndex];
    if (entry === undefined) {
      return;
    }
    runToken += 1;
    renderer.cancelPendingWaits();
    auto = false;
    clearAutoTimer();
    clearTypeTimer();
    pendingDecision = null;
    skin.setDecision(null);

    currentHistoryIndex = entryIndex;
    cursor = entry.opIndex;
    activeDecisionValue = entry.decisionValue;
    predicateActive = true;
    executedOps = resolveHistoryOps(entry);
    timelineDiverged = entry.branchedOps !== null;

    const state = stageAt(executedOps, executedOps.length - 1);
    const snapWarnings = await renderer.applySnapshot(state);
    if (snapWarnings.length > 0) {
      warnings.push(...snapWarnings);
    }

    currentSpeaker = entry.speaker;
    currentPages = paginateRichText(entry.text, {
      maxChars: MAX_CHARS_PER_PAGE,
      markdownEmphasis: script.source === 'annotations',
    });
    if (currentPages.length === 0) {
      currentPages = [
        {
          index: 0,
          start: 0,
          end: entry.text.length,
          text: entry.text,
          chars: [],
          runs: [],
        },
      ];
    }
    pageIndex = jumpToLastPage ? currentPages.length - 1 : 0;
    phase = 'waiting_input';
    startPageDisplay(true);
  }

  const skin = createAvgSkin({
    doc,
    onPrev: () => {
      void controller.prev();
    },
    onAuto: () => {
      controller.toggleAuto();
    },
    onSkip: () => {
      void controller.skip();
    },
    onToggle: () => {
      controller.setHiddenUi(!hiddenUi);
    },
    onSettings: () => {
      controller.setOverlay(skin.getOverlay() === 'settings' ? 'none' : 'settings');
    },
    onHistory: () => {
      if (skin.getOverlay() === 'history') {
        controller.setOverlay('none');
      } else {
        skin.setHistory(buildHistoryItems());
        controller.setOverlay('history');
      }
    },
    onHide: () => {
      controller.setHiddenUi(true);
    },
    onRestore: () => {
      controller.setHiddenUi(false);
    },
    onAdvance: () => {
      void controller.advance();
    },
    onChoose: (index) => {
      void controller.choose(index);
    },
    onHistoryJump: (index) => {
      void controller.jumpToHistory(index);
    },
    onReplay: () => {
      void controller.replay();
    },
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
    ...(options.onToggleFullscreen === undefined
      ? {}
      : { onToggleFullscreen: options.onToggleFullscreen }),
    ...(options.onSendReply === undefined ? {} : { onSendReply: options.onSendReply }),
    ...(options.extensionSettings === undefined
      ? {}
      : { extensionSettings: options.extensionSettings }),
    ...(options.onExtensionSettingsChange === undefined
      ? {}
      : { onExtensionSettingsChange: options.onExtensionSettingsChange }),
    ...(options.onClearDirectorCache === undefined
      ? {}
      : { onClearDirectorCache: options.onClearDirectorCache }),
    ...(options.onGetDiagnostics === undefined
      ? {}
      : { onGetDiagnostics: options.onGetDiagnostics }),
    ...(options.onRefreshFloorButton === undefined
      ? {}
      : { onRefreshFloorButton: options.onRefreshFloorButton }),
    ...(options.onJumpToRenderedFloor === undefined
      ? {}
      : { onJumpToRenderedFloor: options.onJumpToRenderedFloor }),
    ...(options.onRedirectActiveFloor === undefined
      ? {}
      : { onRedirectActiveFloor: options.onRedirectActiveFloor }),
    ...(options.onCheckUpdates === undefined ? {} : { onCheckUpdates: options.onCheckUpdates }),
    ...(options.onApplyUpdate === undefined ? {} : { onApplyUpdate: options.onApplyUpdate }),
    ...(options.portraitOverrides === undefined
      ? {}
      : { portraitOverrides: options.portraitOverrides }),
    ...(options.onPortraitOverridesChange === undefined
      ? {}
      : { onPortraitOverridesChange: options.onPortraitOverridesChange }),
    ...(options.portraitCatalog === undefined ? {} : { portraitCatalog: options.portraitCatalog }),
    ...(options.onLoadPortraitCatalog === undefined
      ? {}
      : { onLoadPortraitCatalog: options.onLoadPortraitCatalog }),
    ...(options.onUploadUserPortraitFile === undefined
      ? {}
      : { onUploadUserPortraitFile: options.onUploadUserPortraitFile }),
    ...(options.onExportSidecarArchive === undefined
      ? {}
      : { onExportSidecarArchive: options.onExportSidecarArchive }),
    ...(options.onImportSidecarArchive === undefined
      ? {}
      : { onImportSidecarArchive: options.onImportSidecarArchive }),
    onPreferencesChange: (next) => {
      prefs = { ...next };
      renderer.setVignetteAlpha(prefs.dialogAlpha);
      renderer.getLocationBanner().setReducedMotion(reduced || !prefs.uiMotion);
      applyAudioPreferences();
      persistPreferences();
      options.onPreferencesChange?.({ ...prefs });
      if (phase === 'waiting_input' && !typing) {
        scheduleAutoAdvance();
      }
      syncUi();
    },
  });

  skin.setVisible(true);
  skin.setPreferences(prefs);
  renderer.setVignetteAlpha(prefs.dialogAlpha);
  renderer.getLocationBanner().setReducedMotion(reduced || !prefs.uiMotion);
  applyAudioPreferences();
  container.appendChild(skin.element);

  function onKeyDown(event: KeyboardEvent): void {
    if (disposed || skin.element.hidden || container.closest?.('[hidden]') !== null) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select')) {
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    if (event.key === 'Escape') {
      if (skin.getOverlay() !== 'none') {
        event.preventDefault();
        controller.setOverlay('none');
      } else if (hiddenUi) {
        event.preventDefault();
        controller.setHiddenUi(false);
      } else if (options.onExit !== undefined) {
        event.preventDefault();
        options.onExit();
      }
      return;
    }
    if (skin.getOverlay() !== 'none') {
      return;
    }
    if (hiddenUi) {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        controller.setHiddenUi(false);
      }
      return;
    }
    if (phase === 'waiting_decision' && pendingDecision !== null && /^[1-9]$/u.test(event.key)) {
      const idx = Number(event.key) - 1;
      if (idx < pendingDecision.options.length) {
        event.preventDefault();
        void controller.choose(idx);
      }
      return;
    }
    if (event.key === ' ' || event.key === 'Enter' || event.key === 'ArrowRight') {
      if (target?.closest?.('button') && !target.classList.contains('ark-sp-hit')) {
        return;
      }
      event.preventDefault();
      void controller.advance();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      void controller.prev();
    }
  }

  doc.addEventListener('keydown', onKeyDown);

  function getSnapshot(): StoryPlayerSnapshot {
    return {
      phase,
      opIndex: cursor,
      totalOps: mutableOps.length,
      dialogueIndex: currentHistoryIndex,
      totalDialogues,
      pageIndex,
      totalPages: currentPages.length,
      speaker: currentSpeaker,
      text: currentPageText(),
      typing,
      auto,
      hiddenUi,
      overlay: skin.getOverlay(),
      decisionOptions: pendingDecision?.options ?? null,
      warnings: [...warnings],
      streaming: !streamFinal,
      streamStatusLabel,
      playedSliceWatermark,
      partialStream,
    };
  }

  function countDialogueOps(ops: readonly StageOp[]): number {
    let count = 0;
    for (const op of ops) {
      if (
        op.op === 'text.say' ||
        op.op === 'text.narrate' ||
        (op.op === 'text.multiline' && op.end)
      ) {
        count += 1;
      }
    }
    return count;
  }

  const controller: StoryPlayerController = {
    renderer,
    skin,
    async load(nextScript, loadOptions) {
      runToken += 1;
      const token = runToken;
      renderer.cancelPendingWaits();
      clearTypeTimer();
      clearAutoTimer();
      mutableOps = [...nextScript.ops];
      script = { ...nextScript, ops: mutableOps };
      // 同步告知渲染层当前剧本来源：仅酒馆旁路标注开启 Markdown 强调（*斜体*/**粗体**），官剧 DSL 保持零干预
      renderer.setMarkdownEmphasis?.(nextScript.source === 'annotations');
      labelMap = new Map<string, number>();
      for (let i = 0; i < mutableOps.length; i += 1) {
        const item = mutableOps[i];
        if (item?.op === 'flow.label') {
          labelMap.set(item.id, i);
        }
      }
      warpCount = 0;
      theaterMode = false;
      skin.element.removeAttribute('data-theater');
      multilineBuffer = '';
      multilineOpen = false;
      phase = 'idle';
      cursor = -1;
      playedSliceWatermark = -1;
      streamFinal = loadOptions?.streaming !== true;
      linesComplete = streamFinal || loadOptions?.allLinesCovered === true;
      partialStream = false;
      streamStatusLabel = loadOptions?.streamStatusLabel ?? null;
      totalDialogues = countDialogueOps(mutableOps);
      activeDecisionValue = null;
      predicateActive = true;
      pendingDecision = null;
      executedOps = [];
      timelineOps = [];
      timelineDiverged = false;
      history = [];
      currentHistoryIndex = -1;
      currentSpeaker = null;
      currentPages = [];
      pageIndex = 0;
      typingChars = [];
      revealedCount = 0;
      typing = false;
      auto = false;
      warnings.length = 0;

      renderer.reset();
      resetPreloadQueue();
      skin.setDecision(null);
      skin.setOverlay('none');
      skin.setHiddenUi(false);
      hiddenUi = false;
      renderer.setVignetteVisible(true);
      skin.setCaptionVisible(false);
      skin.setSpeaker(null);
      skin.setText('');
      skin.setAdvance(false);
      skin.setEnded(false);
      skin.setStreamStatus(streamStatusLabel, false);
      syncUi();

      if (loadOptions?.startImmediately !== false) {
        const targetBeat =
          typeof loadOptions?.startBeatIndex === 'number' &&
          Number.isFinite(loadOptions.startBeatIndex)
            ? Math.trunc(loadOptions.startBeatIndex)
            : 0;
        const preloadSnapshot = [...mutableOps];
        const preloadStartEpoch = preloadEpoch;
        // 延迟一个微任务启动整楼按序限流后台预热，确保第 1 拍自身渲染最先发出请求、不被后续素材挤占连接
        void Promise.resolve().then(() => {
          if (!disposed && preloadStartEpoch === preloadEpoch) {
            enqueuePreloadOps(preloadSnapshot, false);
          }
        });
        if (targetBeat > 0 && targetBeat < totalDialogues) {
          await fastForwardToBeat(token, targetBeat);
        } else {
          await stepUntilStop(token, false);
        }
      } else {
        enqueuePreloadOps(mutableOps, false);
      }
    },
    async appendOps(newOps, meta) {
      if (disposed || phase === 'idle') {
        return;
      }
      // 水位线只读锁：严格仅向尾部纯内存追加，绝不改写 <= playedSliceWatermark 的前序指令，也不重置渲染器。
      if (cursor > playedSliceWatermark) {
        playedSliceWatermark = cursor;
      }
      const startIdx = mutableOps.length;
      if (newOps.length > 0) {
        for (let i = 0; i < newOps.length; i += 1) {
          const item = newOps[i];
          if (item === undefined) continue;
          mutableOps.push(item);
          if (item.op === 'flow.label') {
            labelMap.set(item.id, startIdx + i);
          }
        }
        totalDialogues += countDialogueOps(newOps);
        // 新流式片段到达时，立刻按序把本批新增图片素材加入后台限流预热队列
        enqueuePreloadOps(newOps, false);
      }

      if (meta?.isFinal === true) {
        streamFinal = true;
        linesComplete = true;
      } else if (meta?.allLinesCovered === true) {
        linesComplete = true;
      }
      if (meta?.partial === true) {
        partialStream = true;
      }
      if (meta?.statusLabel !== undefined) {
        streamStatusLabel = meta.statusLabel;
      } else if (streamFinal) {
        streamStatusLabel = null;
      } else {
        streamStatusLabel = linesComplete ? '正在校验收尾…' : '正在继续编排后续演出…';
      }

      if (phase === 'waiting_stream') {
        if (newOps.length > 0) {
          // 新批次到达，自动解除追尾等待态并无缝推进到刚追加的首条新拍
          runToken += 1;
          await stepUntilStop(runToken, false);
          return;
        }
        if (streamFinal) {
          // 后续批次为空或中途异常收束：平滑进入 ended，不卡死在等待态
          phase = 'ended';
          auto = false;
          clearAutoTimer();
          clearTypeTimer();
          syncUi();
          return;
        }
      }

      syncUi();
    },
    async advance() {
      await advanceInternal(false);
    },
    async prev() {
      if (disposed || phase === 'idle') {
        return;
      }
      if (phase === 'playing') {
        if (currentHistoryIndex < 0) {
          return;
        }
        await restoreHistoryEntry(currentHistoryIndex, true);
        return;
      }
      auto = false;
      clearAutoTimer();
      clearTypeTimer();
      if (pageIndex > 0) {
        pageIndex -= 1;
        phase = 'waiting_input';
        startPageDisplay(true);
        return;
      }
      if (currentHistoryIndex > 0) {
        await restoreHistoryEntry(currentHistoryIndex - 1, true);
      }
    },
    async skip() {
      if (
        disposed ||
        phase === 'idle' ||
        phase === 'ended' ||
        phase === 'waiting_decision' ||
        phase === 'waiting_stream'
      ) {
        return;
      }
      runToken += 1;
      const token = runToken;
      renderer.cancelPendingWaits();
      auto = false;
      clearAutoTimer();
      clearTypeTimer();
      typing = false;
      skin.setOverlay('none');
      await stepUntilStop(token, true);
    },
    async replay() {
      if (options.onReplay !== undefined) {
        const handled = await Promise.resolve(options.onReplay());
        if (handled) {
          return;
        }
      }
      await controller.load(script, { startImmediately: true });
    },
    setAuto(on) {
      if (disposed) {
        return;
      }
      auto = on;
      if (!auto) {
        clearAutoTimer();
      } else if (phase === 'waiting_input' && !typing) {
        scheduleAutoAdvance();
      }
      syncUi();
    },
    toggleAuto() {
      controller.setAuto(!auto);
    },
    async choose(index) {
      if (
        disposed ||
        pendingDecision === null ||
        (phase !== 'waiting_decision' && phase !== 'ended')
      ) {
        return;
      }
      const value = pendingDecision.values[index];
      if (value === undefined) {
        return;
      }
      activeDecisionValue = value;
      pendingDecision = null;
      skin.setDecision(null);
      runToken += 1;
      await stepUntilStop(runToken, false);
    },
    async jumpToHistory(historyIndex) {
      if (disposed) {
        return;
      }
      skin.setOverlay('none');
      await restoreHistoryEntry(historyIndex, false);
    },
    setHiddenUi(hidden) {
      if (disposed) {
        return;
      }
      hiddenUi = hidden;
      skin.setHiddenUi(hidden);
      renderer.setVignetteVisible(!hidden);
      if (hidden) {
        clearAutoTimer();
      } else if (auto && phase === 'waiting_input' && !typing) {
        scheduleAutoAdvance();
      }
      syncUi();
    },
    setOverlay(mode) {
      if (disposed) {
        return;
      }
      if (mode === 'history') {
        skin.setHistory(buildHistoryItems());
      }
      skin.setOverlay(mode);
      options.onOverlayChange?.(mode);
      if (mode !== 'none') {
        clearAutoTimer();
      } else if (auto && phase === 'waiting_input' && !typing) {
        scheduleAutoAdvance();
      }
      syncUi();
    },
    setPreferences(patch) {
      prefs = { ...prefs, ...patch };
      skin.setPreferences(prefs);
      renderer.setVignetteAlpha(prefs.dialogAlpha);
      renderer.getLocationBanner().setReducedMotion(reduced || !prefs.uiMotion);
      applyAudioPreferences();
      persistPreferences();
      options.onPreferencesChange?.({ ...prefs });
      syncUi();
    },
    getPreferences() {
      return { ...prefs };
    },
    setMacros(next) {
      activeMacros = next;
      renderer.setMacros(next);
    },
    setPortraitLayouts(next) {
      renderer.setPortraitLayouts(next);
    },
    setCustomPortraitMeta(meta) {
      renderer.setCustomPortraitMeta(meta);
    },
    getSnapshot,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      runToken += 1;
      resetPreloadQueue();
      clearTypeTimer();
      clearAutoTimer();
      doc.removeEventListener('keydown', onKeyDown);
      skin.dispose();
      renderer.dispose();
      stageWrap.remove();
    },
  };

  return controller;
}
