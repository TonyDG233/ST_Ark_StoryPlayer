/**
 * 本地演练台入口：零框架，直接驱动「DSL/JSONL → IR → 渲染」。
 * 暴露 window.__ARK_PLAYGROUND__ 供 Playwright 等外部工具调用；
 * 任何异常都沉淀到诊断面板，保证页面不会空白。
 */

import {
  type AllowedAssets,
  type CompileAnnotationsResult,
  compileFromAnnotations,
} from '../../src/core/compile/from-annotations';
import { compileFromDsl, type DslCompileResult } from '../../src/core/compile/from-dsl';
import type { StageOp, StageScript } from '../../src/core/ir/schema';
import { type DslParseResult, parseAvgDsl } from '../../src/core/story/parse-story';
import { AssetLoader, type AssetResolver, domainOf } from '../../src/ui/asset-loader';
import type { SpriteMeta } from '../../src/ui/sprites';
import { createStageRenderer, type StageRenderer } from '../../src/ui/stage-renderer';
import '../../src/ui/style.css';
import {
  ANNOTATION_JSONL_SAMPLE,
  ANNOTATION_TEXT_SAMPLE,
  createPlaygroundResolver,
  DEFAULT_ALLOWED_ASSETS,
  DIRTY_PRESETS,
  DSL_SAMPLES,
  PLAYGROUND_EMOTION_MAP,
  PLAYGROUND_SPRITE_META,
} from './synthetic';
import './styles.css';

const TEXT_GATE_MS = 900;
const MAX_RENDERED_WARNINGS = 200;

type RunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'error';
type PlayMode = 'idle' | 'dsl' | 'annotations' | 'script';
type CompileMode = 'idle' | 'dsl' | 'annotations';

export interface PlaybackState {
  readonly status: RunStatus;
  readonly mode: PlayMode;
  readonly opIndex: number;
  readonly total: number;
  readonly lastOp: string | null;
  readonly pauseOnText: boolean;
  readonly instant: boolean;
}

export interface DiagnosticsSnapshot {
  readonly mode: PlayMode;
  readonly status: RunStatus;
  readonly warnings: readonly string[];
  readonly degraded: number;
  readonly repairHint: string | null;
  readonly capability: string;
  readonly stats: Readonly<Record<string, unknown>>;
  readonly updatedAt: string;
}

export interface ArkPlaygroundApi {
  play(script: StageScript): Promise<PlaybackState>;
  playDsl(text: string): Promise<PlaybackState>;
  playAnnotations(text: string, jsonl: string): Promise<PlaybackState>;
  playRealCase(): Promise<PlaybackState>;
  getDiagnostics(): Promise<DiagnosticsSnapshot>;
  getState(): Promise<PlaybackState>;
  setSpeaker(name: string | null): void;
  setText(text: string): void;
  setAdvance(done: boolean): void;
}

declare global {
  interface Window {
    __ARK_PLAYGROUND__?: ArkPlaygroundApi;
  }
}

interface CompileDiagnostics {
  mode: CompileMode;
  warnings: string[];
  degraded: number;
  repairHint: string | null;
  stats: Record<string, unknown>;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`页面缺少元素 #${id}`);
  }
  return element as T;
}

function countLines(text: string): number {
  return text.split('\n').filter((line) => line.trim().length > 0).length;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function coerceAllowedAssets(input: unknown): AllowedAssets {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('allowedAssets 必须是对象');
  }
  const record = input as Record<string, unknown>;
  if (
    !isStringArray(record.backgrounds) ||
    !isStringArray(record.portraits) ||
    !isStringArray(record.bgms)
  ) {
    throw new Error('allowedAssets 需要 backgrounds / portraits / bgms 三个字符串数组');
  }
  return {
    backgrounds: record.backgrounds,
    portraits: record.portraits,
    bgms: record.bgms,
  };
}

function coerceScript(input: unknown): StageScript {
  if (typeof input !== 'object' || input === null) {
    throw new Error('script 必须是对象');
  }
  const record = input as Record<string, unknown>;
  if (!Array.isArray(record.ops)) {
    throw new Error('script.ops 必须是数组');
  }
  const source = record.source === 'annotations' ? 'annotations' : 'dsl';
  return { irVersion: 1, source, ops: record.ops as readonly StageOp[] };
}

interface RealFaceSize {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface RealCaseResponse {
  readonly spriteName: string;
  readonly backgroundLogicalId: string;
  readonly portraitUrl: string;
  readonly backgroundUrl: string;
  readonly faceSize: RealFaceSize | null;
  readonly backgroundFallback: boolean;
  readonly backgroundKey: string;
  readonly note: string;
}

function isNumberRecord(value: unknown, keys: readonly string[]): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return keys.every((key) => typeof record[key] === 'number');
}

/** /api/real/case 是本地只读接口；这里只做最小收窄，字段缺失直接报错而不是静默降级。 */
function coerceRealCase(input: unknown): RealCaseResponse {
  if (typeof input !== 'object' || input === null) {
    throw new Error('/api/real/case 返回非对象');
  }
  const record = input as Record<string, unknown>;
  const { spriteName, backgroundLogicalId, portraitUrl, backgroundUrl } = record;
  if (
    typeof spriteName !== 'string' ||
    typeof backgroundLogicalId !== 'string' ||
    typeof portraitUrl !== 'string' ||
    typeof backgroundUrl !== 'string'
  ) {
    throw new Error('/api/real/case 缺少 spriteName / URL 字段');
  }
  const faceSize =
    isNumberRecord(record.faceSize, ['x', 'y', 'width', 'height']) &&
    (record.faceSize as RealFaceSize).width > 0
      ? (record.faceSize as RealFaceSize)
      : null;
  return {
    spriteName,
    backgroundLogicalId,
    portraitUrl,
    backgroundUrl,
    faceSize,
    backgroundFallback: record.backgroundFallback === true,
    backgroundKey: typeof record.backgroundKey === 'string' ? record.backgroundKey : '',
    note: typeof record.note === 'string' ? record.note : '',
  };
}

function formatStatValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length === 0 ? '[]' : `[${value.map(String).join(', ')}]`;
  }
  return String(value);
}

function formatStatsLine(stats: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(stats);
  if (entries.length === 0) {
    return '（未编译）';
  }
  return entries.map(([key, value]) => `${key}=${formatStatValue(value)}`).join(' · ');
}

function formatDslStats(compiled: DslCompileResult, parsed: DslParseResult): string {
  return [
    `DSL 命令 ${parsed.commands.length} 条（解析警告 ${parsed.warnings.length}）`,
    `IR ops ${compiled.script.ops.length} 条`,
    `mapped ${compiled.stats.mappedCount} / approx ${compiled.stats.approxCount} / unmapped ${compiled.stats.unmappedCount}`,
    `unmappedOps: ${compiled.stats.unmappedOps.length === 0 ? '（无）' : compiled.stats.unmappedOps.join(', ')}`,
  ].join('\n');
}

function formatAnnotationStats(result: CompileAnnotationsResult, text: string): string {
  return [
    `正文 ${countLines(text)} 行（仅作参考，编译只消费 JSONL）`,
    `JSONL ${result.stats.lines} 行：accepted ${result.stats.accepted} / rejected ${result.stats.rejected} / degraded ${result.stats.degraded}`,
    `IR ops ${result.script.ops.length} 条；sliceToOpRange ${Object.keys(result.sliceToOpRange).length} 个区间`,
    `repairHint: ${result.repairHint ?? '（无）'}`,
  ].join('\n');
}

function reportFatal(error: unknown): void {
  const message = `演练台初始化失败：${describeError(error)}`;
  console.error(message, error);
  if (document.body === null) {
    return;
  }
  const box = document.createElement('pre');
  box.className = 'pg-fatal';
  box.textContent = message;
  document.body.replaceChildren(box);
}

function bootstrap(): void {
  const stageEl = byId<HTMLDivElement>('stage');
  const stageStatusEl = byId<HTMLSpanElement>('stage-status');
  const dslInput = byId<HTMLTextAreaElement>('dsl-input');
  const dslSampleSelect = byId<HTMLSelectElement>('dsl-sample');
  const dslPlayButton = byId<HTMLButtonElement>('dsl-play');
  const dslStatsEl = byId<HTMLPreElement>('dsl-stats');
  const pauseOnTextInput = byId<HTMLInputElement>('pause-on-text');
  const instantInput = byId<HTMLInputElement>('instant');
  const annTextInput = byId<HTMLTextAreaElement>('ann-text');
  const annJsonlInput = byId<HTMLTextAreaElement>('ann-jsonl');
  const annAllowedInput = byId<HTMLTextAreaElement>('ann-allowed');
  const annPlayButton = byId<HTMLButtonElement>('ann-play');
  const annDirtyButton = byId<HTMLButtonElement>('ann-dirty');
  const annStatsEl = byId<HTMLPreElement>('ann-stats');
  const tabDsl = byId<HTMLButtonElement>('tab-dsl');
  const tabAnnotations = byId<HTMLButtonElement>('tab-annotations');
  const modeDsl = byId<HTMLElement>('mode-dsl');
  const modeAnnotations = byId<HTMLElement>('mode-annotations');
  const diagStatusEl = byId<HTMLPreElement>('diag-status');
  const diagWarningsEl = byId<HTMLUListElement>('diag-warnings');
  const diagDegradedEl = byId<HTMLPreElement>('diag-degraded');
  const diagRepairEl = byId<HTMLPreElement>('diag-repair');
  const diagCapabilityEl = byId<HTMLPreElement>('diag-capability');
  const diagDrawer = byId<HTMLElement>('pg-drawer');
  const diagBackdrop = byId<HTMLDivElement>('pg-drawer-backdrop');
  const diagToggle = byId<HTMLButtonElement>('diag-toggle');
  const diagClose = byId<HTMLButtonElement>('diag-close');
  const stageFrame = byId<HTMLDivElement>('stage-frame');
  const stageCanvas = byId<HTMLDivElement>('stage-canvas');
  const stageHotzone = byId<HTMLDivElement>('stage-hotzone');
  const stageCaption = byId<HTMLDivElement>('stage-caption');
  const stageSpeaker = byId<HTMLDivElement>('stage-speaker');
  const stageText = byId<HTMLSpanElement>('stage-text');
  const stageAuto = byId<HTMLButtonElement>('stage-auto');
  const stageSkip = byId<HTMLButtonElement>('stage-skip');
  const realCaseButton = byId<HTMLButtonElement>('real-case-play');

  const assetLoader = new AssetLoader({
    resolver: createPlaygroundResolver(),
    probeCors: async () => 'ok',
  });

  let state: PlaybackState = {
    status: 'idle',
    mode: 'idle',
    opIndex: 0,
    total: 0,
    lastOp: null,
    pauseOnText: pauseOnTextInput.checked,
    instant: instantInput.checked,
  };
  let compileDiag: CompileDiagnostics = {
    mode: 'idle',
    warnings: [],
    degraded: 0,
    repairHint: null,
    stats: {},
  };
  let playWarnings: string[] = [];
  let dirtyCursor = 0;
  let autoPlaying = false;

  function applySpeaker(name: string | null): void {
    const value = name ?? '';
    stageSpeaker.textContent = value;
    if (value.trim().length === 0) {
      stageSpeaker.setAttribute('data-narrator', '');
    } else {
      stageSpeaker.removeAttribute('data-narrator');
    }
  }

  function applyText(text: string): void {
    stageText.textContent = text;
    stageText.scrollTop = 0;
  }

  function applyAdvance(done: boolean): void {
    if (done) {
      stageCaption.setAttribute('data-done', '');
    } else {
      stageCaption.removeAttribute('data-done');
    }
  }

  /** 渲染器仍写 .ark-sp-dialog / .ark-sp-comm，这里把同一份文本镜像到新舞台。 */
  function syncCaptionFromStage(): void {
    const dialog = stageEl.querySelector<HTMLElement>('.ark-sp-dialog.ark-sp-visible');
    if (dialog !== null) {
      const name = dialog.querySelector<HTMLElement>('.ark-sp-dialog-name');
      const text = dialog.querySelector<HTMLElement>('.ark-sp-dialog-text');
      applySpeaker(name?.textContent ?? '');
      applyText(text?.textContent ?? '');
      applyAdvance((text?.textContent ?? '').length > 0);
      return;
    }
    const comm = stageEl.querySelector<HTMLElement>('.ark-sp-comm.ark-sp-visible');
    if (comm !== null) {
      const text = comm.querySelector<HTMLElement>('.ark-sp-comm-text');
      applySpeaker('');
      applyText(text?.textContent ?? '');
      applyAdvance((text?.textContent ?? '').length > 0);
      return;
    }
    applyAdvance(false);
  }

  function renderAuto(): void {
    stageAuto.textContent = autoPlaying ? '自动 ▶▶▶' : '自动 OFF';
    stageAuto.setAttribute('aria-pressed', String(autoPlaying));
  }

  /** 1280×720 设计基准：按舞台容器可用面积取最小缩放比，字号/间距不漂移。 */
  function fitStage(): void {
    const rect = stageFrame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const scale = Math.min(rect.width / 1280, rect.height / 720);
    stageCanvas.style.transform = `translate(-50%, -50%) scale(${scale})`;
  }

  function setDrawer(open: boolean): void {
    diagDrawer.classList.toggle('is-open', open);
    diagDrawer.setAttribute('aria-hidden', String(!open));
    diagToggle.setAttribute('aria-expanded', String(open));
    diagBackdrop.hidden = !open;
  }

  const stageObserver = new MutationObserver(() => {
    syncCaptionFromStage();
  });
  stageObserver.observe(stageEl, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class'],
  });

  let runToken = 0;
  let activeRenderer: StageRenderer | null = null;
  let realCaseLoader: AssetLoader | null = null;
  let gateResolve: (() => void) | null = null;
  let gateTimer: number | null = null;

  function snapshotState(): PlaybackState {
    return { ...state };
  }

  function capabilityText(): string {
    const relative = assetLoader.getCapability('');
    const host = domainOf(window.location.origin);
    const hostCapability = assetLoader.getCapability(host);
    const normalize = (value: string): string =>
      value === 'unknown' ? 'unknown（尚未加载资源）' : value;
    return `相对路径 → ${normalize(relative)} · ${host || '(relative)'} → ${normalize(hostCapability)}`;
  }

  function snapshotDiagnostics(): DiagnosticsSnapshot {
    return {
      mode: state.mode,
      status: state.status,
      warnings: [...compileDiag.warnings, ...playWarnings],
      degraded: compileDiag.degraded,
      repairHint: compileDiag.repairHint,
      capability: capabilityText(),
      stats: {
        ...compileDiag.stats,
        opIndex: state.opIndex,
        total: state.total,
        lastOp: state.lastOp,
      },
      updatedAt: new Date().toISOString(),
    };
  }

  function renderDiagnostics(): void {
    diagStatusEl.textContent = [
      `mode: ${state.mode}`,
      `status: ${state.status}`,
      `op: ${state.total === 0 ? '0/0' : `${Math.min(state.opIndex + 1, state.total)}/${state.total}`}`,
      `lastOp: ${state.lastOp ?? '（无）'}`,
      `pauseOnText: ${state.pauseOnText ? 'on' : 'off'} · instant: ${state.instant ? 'on' : 'off'}`,
      `compile: ${formatStatsLine(compileDiag.stats)}`,
    ].join('\n');
    stageStatusEl.textContent = `${state.mode} · ${state.status}`;

    const warnings = [...compileDiag.warnings, ...playWarnings];
    diagWarningsEl.replaceChildren();
    if (warnings.length === 0) {
      const item = document.createElement('li');
      item.className = 'pg-muted';
      item.textContent = '（无）';
      diagWarningsEl.appendChild(item);
    } else {
      const shown = warnings.slice(0, MAX_RENDERED_WARNINGS);
      shown.forEach((warning, index) => {
        const item = document.createElement('li');
        item.textContent = warning;
        if (index < compileDiag.warnings.length && /白名单|非法|失败/u.test(warning)) {
          item.className = 'is-error';
        }
        diagWarningsEl.appendChild(item);
      });
      if (warnings.length > shown.length) {
        const item = document.createElement('li');
        item.className = 'pg-muted';
        item.textContent = `……另有 ${warnings.length - shown.length} 条未显示`;
        diagWarningsEl.appendChild(item);
      }
    }

    diagDegradedEl.textContent = String(compileDiag.degraded);
    diagRepairEl.textContent = compileDiag.repairHint ?? '（无）';
    diagCapabilityEl.textContent = capabilityText();
  }

  function closeGate(): void {
    if (gateTimer !== null) {
      window.clearTimeout(gateTimer);
      gateTimer = null;
    }
    const resolve = gateResolve;
    gateResolve = null;
    if (resolve !== null) {
      resolve();
    }
  }

  function openGate(): Promise<void> {
    if (state.instant || !state.pauseOnText) {
      return Promise.resolve();
    }
    closeGate();
    state = { ...state, status: 'waiting' };
    renderDiagnostics();
    return new Promise<void>((resolve) => {
      gateResolve = resolve;
      gateTimer = window.setTimeout(() => {
        if (gateResolve === resolve) {
          closeGate();
        }
      }, TEXT_GATE_MS);
    });
  }

  function disposeRenderer(): void {
    if (activeRenderer !== null) {
      activeRenderer.dispose();
      activeRenderer = null;
    }
    if (realCaseLoader !== null) {
      realCaseLoader.dispose();
      realCaseLoader = null;
    }
    stageEl.replaceChildren();
    delete stageEl.dataset.realCase;
    applySpeaker('');
    applyText('');
    applyAdvance(false);
  }

  function advance(): void {
    if (gateResolve !== null) {
      closeGate();
      return;
    }
    const blocker = stageEl.querySelector<HTMLElement>('.ark-sp-blocker.ark-sp-visible');
    if (blocker !== null) {
      blocker.click();
      return;
    }
    const dialog = stageEl.querySelector<HTMLElement>('.ark-sp-dialog.ark-sp-visible');
    if (dialog !== null) {
      dialog.click();
    }
  }

  function reset(): void {
    closeGate();
    runToken += 1;
    disposeRenderer();
    playWarnings = [];
    state = { ...state, status: 'idle', mode: 'idle', opIndex: 0, total: 0, lastOp: null };
    renderDiagnostics();
  }

  async function play(script: StageScript, mode: PlayMode): Promise<PlaybackState> {
    closeGate();
    const token = ++runToken;
    disposeRenderer();
    playWarnings = [];
    const ops = script.ops;
    state = {
      status: 'running',
      mode,
      opIndex: 0,
      total: ops.length,
      lastOp: null,
      pauseOnText: state.pauseOnText,
      instant: state.instant,
    };
    renderDiagnostics();

    const renderer = createStageRenderer({
      container: stageEl,
      assetLoader,
      spriteMeta: PLAYGROUND_SPRITE_META,
      instant: state.instant,
      reducedMotion: state.instant,
    });
    activeRenderer = renderer;
    const collected: string[] = [];
    let failure: string | null = null;

    for (let index = 0; index < ops.length; index += 1) {
      if (token !== runToken) {
        return snapshotState();
      }
      const op = ops[index];
      if (op === undefined) {
        continue;
      }
      state = { ...state, status: 'running', opIndex: index, lastOp: op.op };
      renderDiagnostics();
      try {
        const result = await renderer.render({
          irVersion: 1,
          source: script.source,
          ops: [op],
        });
        collected.push(...result.warnings);
      } catch (error) {
        failure = describeError(error);
        break;
      }
      if (op.op === 'text.say' || op.op === 'text.narrate') {
        await openGate();
        if (token !== runToken) {
          return snapshotState();
        }
      }
    }

    if (token !== runToken) {
      return snapshotState();
    }
    if (failure !== null) {
      state = { ...state, status: 'error' };
      collected.push(`播放异常：${failure}`);
    } else {
      state = { ...state, status: 'done' };
    }
    playWarnings = collected;
    renderDiagnostics();
    return snapshotState();
  }

  /**
   * 真实案例：阿米娅立绘 + 切城（缺失时街道）背景，按 f1 固定舞台播放。
   * 资源全部走 /api/real/case → /real/* 只读路由，不复制素材、不读像素。
   */
  async function playRealCase(): Promise<PlaybackState> {
    closeGate();
    const token = ++runToken;
    disposeRenderer();
    playWarnings = [];
    renderDiagnostics();

    const response = await fetch('/api/real/case', { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`/api/real/case 返回 ${response.status}`);
    }
    const real = coerceRealCase(await response.json());
    if (token !== runToken) {
      return snapshotState();
    }

    const resolver: AssetResolver = {
      resolve(logicalId, kind) {
        if (kind === 'portrait' && logicalId === real.spriteName) {
          return real.portraitUrl;
        }
        if (kind === 'background' && logicalId === real.backgroundLogicalId) {
          return real.backgroundUrl;
        }
        return null;
      },
    };
    const loader = new AssetLoader({ resolver, probeCors: async () => 'ok' });
    realCaseLoader = loader;

    const spriteMeta: SpriteMeta =
      real.faceSize === null
        ? {}
        : {
            [real.spriteName]: {
              canvasWidth: 1024,
              canvasHeight: 1024,
              faceSize: real.faceSize,
            },
          };

    const script: StageScript = {
      irVersion: 1,
      source: 'dsl',
      ops: [
        { op: 'stage.background', id: real.backgroundLogicalId, fadeMs: 0 },
        { op: 'actor.enter', slot: 0, portraitId: real.spriteName },
        { op: 'actor.focus', slots: [0] },
        {
          op: 'text.say',
          speaker: '阿米娅',
          text: '（测试台词）博士，前方就是切尔诺伯格。',
        },
      ],
    };

    state = {
      status: 'running',
      mode: 'script',
      opIndex: 0,
      total: script.ops.length,
      lastOp: null,
      pauseOnText: state.pauseOnText,
      instant: state.instant,
    };
    renderDiagnostics();

    const renderer = createStageRenderer({
      container: stageEl,
      assetLoader: loader,
      spriteMeta,
      instant: state.instant,
      reducedMotion: state.instant,
    });
    activeRenderer = renderer;
    const result = await renderer.render(script);
    if (token !== runToken) {
      return snapshotState();
    }

    stageEl.dataset.realCase = real.spriteName;
    playWarnings = [...result.warnings];
    applySpeaker('阿米娅');
    applyText('（测试台词）博士，前方就是切尔诺伯格。');
    applyAdvance(true);
    state = {
      ...state,
      status: 'done',
      opIndex: script.ops.length - 1,
      lastOp: 'text.say',
    };
    renderDiagnostics();
    return snapshotState();
  }

  async function runDsl(text: string): Promise<PlaybackState> {
    const parsed = parseAvgDsl(text);
    const compiled = compileFromDsl(text);
    compileDiag = {
      mode: 'dsl',
      warnings: [...compiled.warnings],
      degraded: 0,
      repairHint: null,
      stats: {
        dslCommands: parsed.commands.length,
        parseWarnings: parsed.warnings.length,
        mapped: compiled.stats.mappedCount,
        approx: compiled.stats.approxCount,
        unmapped: compiled.stats.unmappedCount,
        unmappedOps: compiled.stats.unmappedOps,
        irOps: compiled.script.ops.length,
      },
    };
    dslStatsEl.textContent = formatDslStats(compiled, parsed);
    renderDiagnostics();
    return play(compiled.script, 'dsl');
  }

  function readAllowedAssets(): AllowedAssets {
    const raw = annAllowedInput.value.trim();
    if (raw.length === 0) {
      return DEFAULT_ALLOWED_ASSETS;
    }
    return coerceAllowedAssets(JSON.parse(raw));
  }

  async function runAnnotations(text: string, jsonl: string): Promise<PlaybackState> {
    let allowed: AllowedAssets;
    try {
      allowed = readAllowedAssets();
    } catch (error) {
      state = { ...state, mode: 'annotations', status: 'error' };
      playWarnings = [];
      compileDiag = {
        mode: 'annotations',
        warnings: [`allowedAssets 解析失败：${describeError(error)}`],
        degraded: 0,
        repairHint: null,
        stats: { irOps: 0 },
      };
      annStatsEl.textContent = 'allowedAssets 解析失败，未进入编译。';
      renderDiagnostics();
      return snapshotState();
    }

    const compiled = compileFromAnnotations({
      jsonl,
      allowedAssets: allowed,
      emotionMap: PLAYGROUND_EMOTION_MAP,
    });
    compileDiag = {
      mode: 'annotations',
      warnings: [...compiled.warnings],
      degraded: compiled.stats.degraded,
      repairHint: compiled.repairHint,
      stats: {
        jsonlLines: compiled.stats.lines,
        accepted: compiled.stats.accepted,
        rejected: compiled.stats.rejected,
        degraded: compiled.stats.degraded,
        irOps: compiled.script.ops.length,
        sliceRanges: Object.keys(compiled.sliceToOpRange).length,
        bodyLines: countLines(text),
      },
    };
    annStatsEl.textContent = formatAnnotationStats(compiled, text);
    renderDiagnostics();
    return play(compiled.script, 'annotations');
  }

  function reportFailure(error: unknown): void {
    playWarnings = [...playWarnings, `运行异常：${describeError(error)}`];
    state = { ...state, status: 'error' };
    renderDiagnostics();
  }

  function selectMode(mode: 'dsl' | 'annotations'): void {
    modeDsl.hidden = mode !== 'dsl';
    modeAnnotations.hidden = mode !== 'annotations';
    tabDsl.classList.toggle('is-active', mode === 'dsl');
    tabAnnotations.classList.toggle('is-active', mode === 'annotations');
    tabDsl.setAttribute('aria-selected', String(mode === 'dsl'));
    tabAnnotations.setAttribute('aria-selected', String(mode === 'annotations'));
  }

  for (const [index, sample] of DSL_SAMPLES.entries()) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = sample.name;
    dslSampleSelect.appendChild(option);
  }

  function applyDslSample(index: number): void {
    const sample = DSL_SAMPLES[index];
    if (sample !== undefined) {
      dslInput.value = sample.text;
    }
  }

  applyDslSample(0);
  dslSampleSelect.addEventListener('change', () => {
    applyDslSample(Number(dslSampleSelect.value));
  });

  annTextInput.value = ANNOTATION_TEXT_SAMPLE;
  annJsonlInput.value = ANNOTATION_JSONL_SAMPLE;
  annAllowedInput.value = JSON.stringify(DEFAULT_ALLOWED_ASSETS, null, 2);

  tabDsl.addEventListener('click', () => {
    selectMode('dsl');
  });
  tabAnnotations.addEventListener('click', () => {
    selectMode('annotations');
  });

  dslPlayButton.addEventListener('click', () => {
    void runDsl(dslInput.value).catch(reportFailure);
  });
  realCaseButton.addEventListener('click', () => {
    void playRealCase().catch(reportFailure);
  });
  annPlayButton.addEventListener('click', () => {
    void runAnnotations(annTextInput.value, annJsonlInput.value).catch(reportFailure);
  });
  annDirtyButton.addEventListener('click', () => {
    const preset = DIRTY_PRESETS[dirtyCursor % DIRTY_PRESETS.length];
    dirtyCursor += 1;
    if (preset === undefined) {
      return;
    }
    annTextInput.value = `[脏数据预设 ${dirtyCursor}/${DIRTY_PRESETS.length}] ${preset.note}\n\n这是一段占位正文，用于对照 slice。`;
    annJsonlInput.value = preset.jsonl;
    if (preset.allowedJson !== undefined) {
      annAllowedInput.value = preset.allowedJson;
    }
    annStatsEl.textContent = `已注入「${preset.label}」（${dirtyCursor}/${DIRTY_PRESETS.length}）：${preset.note}\n点击「编译并播放」查看右侧诊断。`;
    annDirtyButton.textContent = `注入脏数据（已用 ${dirtyCursor}/${DIRTY_PRESETS.length}）`;
  });

  pauseOnTextInput.addEventListener('change', () => {
    state = { ...state, pauseOnText: pauseOnTextInput.checked };
    if (!state.pauseOnText) {
      closeGate();
    }
    renderDiagnostics();
  });
  instantInput.addEventListener('change', () => {
    state = { ...state, instant: instantInput.checked };
    if (state.instant) {
      closeGate();
    }
    renderDiagnostics();
  });

  stageEl.addEventListener('click', () => {
    advance();
  });

  stageHotzone.addEventListener('click', () => {
    advance();
  });

  stageCaption.addEventListener('click', () => {
    advance();
  });

  stageAuto.addEventListener('click', () => {
    autoPlaying = !autoPlaying;
    renderAuto();
  });

  stageSkip.addEventListener('click', () => {
    reset();
  });

  diagToggle.addEventListener('click', () => {
    setDrawer(!diagDrawer.classList.contains('is-open'));
  });
  diagClose.addEventListener('click', () => {
    setDrawer(false);
  });
  diagBackdrop.addEventListener('click', () => {
    setDrawer(false);
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target instanceof HTMLElement) {
      const tag = target.tagName.toLowerCase();
      if (tag === 'textarea' || tag === 'input' || tag === 'select' || target.isContentEditable) {
        return;
      }
    }
    if (event.code === 'Space') {
      event.preventDefault();
      advance();
      return;
    }
    if (event.key === 'r' || event.key === 'R') {
      event.preventDefault();
      reset();
    }
  });

  const api: ArkPlaygroundApi = {
    async play(script) {
      return play(coerceScript(script), 'script');
    },
    async playDsl(text) {
      dslInput.value = text;
      selectMode('dsl');
      return runDsl(text);
    },
    async playAnnotations(text, jsonl) {
      annTextInput.value = text;
      annJsonlInput.value = jsonl;
      selectMode('annotations');
      return runAnnotations(text, jsonl);
    },
    async playRealCase() {
      return playRealCase();
    },
    async getDiagnostics() {
      return snapshotDiagnostics();
    },
    async getState() {
      return snapshotState();
    },
    setSpeaker(name) {
      applySpeaker(name);
    },
    setText(text) {
      applyText(text);
    },
    setAdvance(done) {
      applyAdvance(done);
    },
  };

  window.__ARK_PLAYGROUND__ = api;
  selectMode('dsl');
  renderDiagnostics();
  applySpeaker('');
  applyText('');
  applyAdvance(false);
  renderAuto();
  setDrawer(false);
  fitStage();

  if (typeof ResizeObserver !== 'undefined') {
    const stageResizeObserver = new ResizeObserver(() => {
      fitStage();
    });
    stageResizeObserver.observe(stageFrame);
  } else {
    window.addEventListener('resize', fitStage);
  }
}

try {
  bootstrap();
} catch (error) {
  reportFatal(error);
}
