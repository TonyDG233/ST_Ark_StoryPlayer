/**
 * 本地演练台入口：零框架，直接驱动「DSL/JSONL → IR → 渲染」。
 * 舞台皮肤与缩放全部来自 src/ui/skin；本文件只做本地编排与诊断。
 * 暴露 window.__ARK_PLAYGROUND__ 供 Playwright 等外部工具调用。
 */

import {
  type AllowedAssets,
  type CompileAnnotationsResult,
  compileFromAnnotations,
} from '../../src/core/compile/from-annotations';
import { compileFromDsl, type DslCompileResult } from '../../src/core/compile/from-dsl';
import { type GeometryTable, parseGeometryFile } from '../../src/core/data/geometry';
import type { StageOp, StageScript } from '../../src/core/ir/schema';
import { type DslParseResult, parseAvgDsl } from '../../src/core/story/parse-story';
import { AssetLoader, type AssetResolver, domainOf } from '../../src/ui/asset-loader';
import { createStageFrame, type StageFrame } from '../../src/ui/skin/frame';
import { type AvgSkin, createAvgSkin } from '../../src/ui/skin/skin';
import type { SpriteMeta } from '../../src/ui/sprites';
import { resolveSpriteKey } from '../../src/ui/stage-layout';
import {
  createStageRenderer,
  type DialogState,
  type StageRenderer,
} from '../../src/ui/stage-renderer';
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

const MAX_RENDERED_WARNINGS = 200;
const AUTO_ADVANCE_MS = 700;
const IDLE_ADVANCE_MS = 3500;
const GEOMETRY_URL = '/data/generated/character_geometry.json';

type RunStatus = 'idle' | 'running' | 'waiting' | 'done' | 'error';
type PlayMode = 'idle' | 'dsl' | 'annotations' | 'script' | 'real';
type CompileMode = 'idle' | 'dsl' | 'annotations';
type RealSceneMode = 'solo' | 'multi';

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
  playRealScene(mode: RealSceneMode): Promise<PlaybackState>;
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

interface RealSceneProvenance {
  readonly file: string;
  readonly lines: readonly number[];
  readonly note?: string;
}

interface RealSceneResponse {
  readonly dsl: string;
  readonly provenance: RealSceneProvenance;
}

interface ResolvedPortrait {
  readonly portraitId: string;
  readonly sprite: string;
  readonly alpha: string | null;
  readonly baseId: string;
  readonly alphaId: string | null;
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

/** /api/real/scene 是本地只读接口；字段缺失直接报错，不静默降级。 */
function coerceRealScene(input: unknown): RealSceneResponse {
  if (typeof input !== 'object' || input === null) {
    throw new Error('/api/real/scene 返回非对象');
  }
  const record = input as Record<string, unknown>;
  const { dsl, provenance } = record;
  if (typeof dsl !== 'string' || dsl.trim().length === 0) {
    throw new Error('/api/real/scene 缺少 dsl');
  }
  if (typeof provenance !== 'object' || provenance === null) {
    throw new Error('/api/real/scene 缺少 provenance');
  }
  const source = provenance as Record<string, unknown>;
  if (typeof source.file !== 'string' || !Array.isArray(source.lines)) {
    throw new Error('/api/real/scene provenance 缺少 file/lines');
  }
  const lines = source.lines.filter((line): line is number => typeof line === 'number');
  return {
    dsl,
    provenance: {
      file: source.file,
      lines,
      ...(typeof source.note === 'string' ? { note: source.note } : {}),
    },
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

function splitPortraitId(portraitId: string): { packId: string; diffToken: string | undefined } {
  const hash = portraitId.indexOf('#');
  if (hash >= 0) {
    return { packId: portraitId.slice(0, hash), diffToken: portraitId.slice(hash + 1) };
  }
  return { packId: portraitId, diffToken: undefined };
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
  const stageFrameHost = byId<HTMLDivElement>('stage-frame');
  const stageCanvas = byId<HTMLDivElement>('stage-canvas');
  const realStatsEl = byId<HTMLPreElement>('real-stats');
  const realSoloButton = byId<HTMLButtonElement>('real-solo-play');
  const realMultiButton = byId<HTMLButtonElement>('real-multi-play');

  const assetLoader = new AssetLoader({
    resolver: createPlaygroundResolver(),
    probeCors: async () => 'ok',
  });

  const frame: StageFrame = createStageFrame({ doc: document, container: stageFrameHost });
  if (stageCanvas.parentElement !== frame.element) {
    frame.element.appendChild(stageCanvas);
  }
  const skin: AvgSkin = createAvgSkin({
    doc: document,
    onPrev: handlePrev,
    onAuto: handleAuto,
    onSkip: handleSkip,
    onToggle: handleToggle,
  });
  skin.setVisible(true);
  frame.element.appendChild(skin.element);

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
  let geometry: GeometryTable | null = null;
  let geometryPromise: Promise<GeometryTable> | null = null;
  let transcript: { speaker: string | null; text: string }[] = [];
  let transcriptIndex = -1;
  let advanceResolve: (() => void) | null = null;
  let advanceTimer: number | null = null;

  function closeAdvance(): void {
    if (advanceTimer !== null) {
      window.clearTimeout(advanceTimer);
      advanceTimer = null;
    }
    const resolve = advanceResolve;
    advanceResolve = null;
    if (resolve !== null) {
      resolve();
    }
  }

  function waitAdvance(): Promise<void> {
    if (state.instant || !state.pauseOnText) {
      return Promise.resolve();
    }
    closeAdvance();
    return new Promise<void>((resolve) => {
      advanceResolve = () => {
        advanceResolve = null;
        resolve();
      };
      const delay = autoPlaying ? AUTO_ADVANCE_MS : IDLE_ADVANCE_MS;
      advanceTimer = window.setTimeout(() => {
        advanceTimer = null;
        const resume = advanceResolve;
        advanceResolve = null;
        if (resume !== null) {
          resume();
        }
      }, delay);
    });
  }

  function handleDialog(dialog: DialogState): void {
    if (!dialog.visible) {
      skin.setAdvance(false);
      return;
    }
    skin.setSpeaker(dialog.speaker);
    skin.setText(dialog.text);
    skin.setAdvance(dialog.done);
    const last = transcript[transcript.length - 1];
    if (last === undefined || last.text !== dialog.text || last.speaker !== dialog.speaker) {
      transcript.push({ speaker: dialog.speaker, text: dialog.text });
      transcriptIndex = transcript.length - 1;
    }
  }

  function handlePrev(): void {
    if (transcriptIndex > 0) {
      transcriptIndex -= 1;
      const entry = transcript[transcriptIndex];
      if (entry !== undefined) {
        skin.setSpeaker(entry.speaker);
        skin.setText(entry.text);
        skin.setAdvance(true);
        stageStatusEl.textContent = `上一句 ${transcriptIndex + 1}/${transcript.length}`;
        return;
      }
    }
    stageStatusEl.textContent =
      transcript.length === 0 ? '上一句：尚无对白' : '上一句：已经在最早一句';
  }

  function handleAuto(): void {
    autoPlaying = !autoPlaying;
    skin.setAuto(autoPlaying);
    stageStatusEl.textContent = autoPlaying ? '自动播放：开' : '自动播放：关';
    if (autoPlaying && advanceResolve !== null) {
      closeAdvance();
    }
  }

  function handleSkip(): void {
    reset();
    stageStatusEl.textContent = '已跳过并重置';
  }

  function handleToggle(): void {
    stageStatusEl.textContent = '设置/退出/隐藏：本地占位，等待宿主面板接入';
  }

  function setDrawer(open: boolean): void {
    diagDrawer.classList.toggle('is-open', open);
    diagDrawer.setAttribute('aria-hidden', String(!open));
    diagToggle.setAttribute('aria-expanded', String(open));
    diagBackdrop.hidden = !open;
  }

  let runToken = 0;
  let activeRenderer: StageRenderer | null = null;
  let realCaseLoader: AssetLoader | null = null;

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
    skin.setSpeaker(null);
    skin.setText('');
    skin.setAdvance(false);
  }

  function advance(): void {
    if (advanceResolve !== null) {
      closeAdvance();
      return;
    }
    const blocker = stageEl.querySelector<HTMLElement>('.ark-sp-blocker.ark-sp-visible');
    if (blocker !== null) {
      blocker.click();
    }
  }

  function reset(): void {
    closeAdvance();
    runToken += 1;
    disposeRenderer();
    playWarnings = [];
    transcript = [];
    transcriptIndex = -1;
    autoPlaying = false;
    skin.setAuto(false);
    state = { ...state, status: 'idle', mode: 'idle', opIndex: 0, total: 0, lastOp: null };
    renderDiagnostics();
  }

  function newRenderer(loader: AssetLoader, options?: { geometry?: GeometryTable }): StageRenderer {
    return createStageRenderer({
      container: stageEl,
      assetLoader: loader,
      spriteMeta: PLAYGROUND_SPRITE_META as SpriteMeta,
      instant: state.instant,
      reducedMotion: state.instant,
      dialogMode: 'external',
      onDialog: handleDialog,
      ...(options?.geometry === undefined ? {} : { geometry: options.geometry }),
    });
  }

  async function play(script: StageScript, mode: PlayMode): Promise<PlaybackState> {
    closeAdvance();
    const token = ++runToken;
    disposeRenderer();
    transcript = [];
    transcriptIndex = -1;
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

    const renderer = newRenderer(assetLoader);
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
        await waitAdvance();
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

  async function ensureGeometry(): Promise<GeometryTable> {
    if (geometry !== null) {
      return geometry;
    }
    if (geometryPromise === null) {
      geometryPromise = (async () => {
        const response = await fetch(GEOMETRY_URL, { cache: 'no-store' });
        if (!response.ok) {
          throw new Error(`${GEOMETRY_URL} 返回 ${response.status}`);
        }
        return parseGeometryFile(await response.json()).characters;
      })();
    }
    try {
      geometry = await geometryPromise;
      return geometry;
    } catch (error) {
      geometryPromise = null;
      throw error;
    }
  }

  async function fetchRealScene(mode: RealSceneMode): Promise<RealSceneResponse> {
    const response = await fetch(`/api/real/scene?mode=${mode}`, { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`/api/real/scene?mode=${mode} 返回 ${response.status}`);
    }
    return coerceRealScene(await response.json());
  }

  async function resolveRealIds(ids: readonly string[]): Promise<Map<string, string | null>> {
    const resolved = new Map<string, string | null>();
    if (ids.length === 0) {
      return resolved;
    }
    const response = await fetch(`/api/real/resolve?ids=${encodeURIComponent(ids.join(','))}`, {
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`/api/real/resolve 返回 ${response.status}`);
    }
    const payload: unknown = await response.json();
    if (typeof payload !== 'object' || payload === null) {
      throw new Error('/api/real/resolve 返回非对象');
    }
    for (const [id, url] of Object.entries(payload)) {
      if (typeof url === 'string' || url === null) {
        resolved.set(id, url);
      }
    }
    return resolved;
  }

  /** 收集 IR 中的立绘/背景逻辑 id，并用几何表换算出 T_* 与 T_*[alpha]。 */
  function collectRealAssets(
    script: StageScript,
    table: GeometryTable,
  ): { ids: string[]; portraits: ResolvedPortrait[]; backgrounds: string[] } {
    const ids = new Set<string>();
    const portraits: ResolvedPortrait[] = [];
    const backgrounds = new Set<string>();
    for (const op of script.ops) {
      if (op.op === 'stage.background') {
        backgrounds.add(op.id);
        ids.add(op.id);
        continue;
      }
      if (op.op !== 'actor.enter') {
        continue;
      }
      const { packId, diffToken } = splitPortraitId(op.portraitId);
      const resolved = resolveSpriteKey(packId, diffToken, table);
      if (resolved === null) {
        continue;
      }
      const baseId = `T_${resolved.sprite}`;
      const alphaId = resolved.alpha === null ? null : `T_${resolved.alpha}`;
      ids.add(baseId);
      if (alphaId !== null) {
        ids.add(alphaId);
      }
      portraits.push({
        portraitId: op.portraitId,
        sprite: resolved.sprite,
        alpha: resolved.alpha,
        baseId,
        alphaId,
      });
    }
    return { ids: [...ids], portraits, backgrounds: [...backgrounds] };
  }

  function formatRealStats(
    mode: RealSceneMode,
    scene: RealSceneResponse,
    compiled: DslCompileResult,
    portraits: readonly ResolvedPortrait[],
    backgrounds: readonly string[],
    urlMap: ReadonlyMap<string, string | null>,
  ): string {
    const portraitText =
      portraits.length === 0
        ? '（无）'
        : portraits
            .map(
              (item) =>
                `${item.portraitId} → ${item.sprite}${item.alpha === null ? '' : ` + ${item.alpha}`}`,
            )
            .join(' · ');
    const missing = [...urlMap.entries()].filter(([, url]) => url === null).map(([id]) => id);
    return [
      `真实案例：${mode === 'solo' ? '单人' : '多人'} · ${scene.provenance.file}`,
      `来源行：${scene.provenance.lines.join(', ')}${scene.provenance.note === undefined ? '' : `（${scene.provenance.note}）`}`,
      `IR ops ${compiled.script.ops.length} · mapped ${compiled.stats.mappedCount} / approx ${compiled.stats.approxCount} / unmapped ${compiled.stats.unmappedCount}`,
      `立绘：${portraitText}`,
      `背景：${backgrounds.length === 0 ? '（无）' : backgrounds.join(', ')}`,
      `解析失败：${missing.length === 0 ? '（无）' : missing.join(', ')}`,
    ].join('\n');
  }

  async function playRealScene(mode: RealSceneMode): Promise<PlaybackState> {
    closeAdvance();
    const token = ++runToken;
    disposeRenderer();
    transcript = [];
    transcriptIndex = -1;
    playWarnings = [];
    renderDiagnostics();

    const scene = await fetchRealScene(mode);
    const compiled = compileFromDsl(scene.dsl);
    const table = await ensureGeometry();
    const { ids, portraits, backgrounds } = collectRealAssets(compiled.script, table);
    const urlMap = await resolveRealIds(ids);
    if (token !== runToken) {
      return snapshotState();
    }

    for (const portrait of portraits) {
      const baseUrl = urlMap.get(portrait.baseId) ?? null;
      if (baseUrl !== null) {
        urlMap.set(portrait.portraitId, baseUrl);
      }
    }

    const resolver: AssetResolver = {
      resolve(logicalId, kind) {
        if (kind === 'portrait' || kind === 'background' || kind === 'cg') {
          return urlMap.get(logicalId) ?? null;
        }
        return null;
      },
    };
    const loader = new AssetLoader({ resolver, probeCors: async () => 'ok' });
    realCaseLoader = loader;

    const spriteMeta: SpriteMeta = {};
    const renderer = createStageRenderer({
      container: stageEl,
      assetLoader: loader,
      spriteMeta,
      geometry: table,
      instant: state.instant,
      reducedMotion: state.instant,
      dialogMode: 'external',
      onDialog: handleDialog,
    });
    activeRenderer = renderer;

    state = {
      status: 'running',
      mode: 'real',
      opIndex: 0,
      total: compiled.script.ops.length,
      lastOp: null,
      pauseOnText: state.pauseOnText,
      instant: state.instant,
    };
    renderDiagnostics();

    const result = await renderer.render(compiled.script);
    if (token !== runToken) {
      return snapshotState();
    }

    compileDiag = {
      mode: 'dsl',
      warnings: [...compiled.warnings],
      degraded: 0,
      repairHint: null,
      stats: {
        realMode: mode,
        provenance: `${scene.provenance.file}:${scene.provenance.lines.join(',')}`,
        irOps: compiled.script.ops.length,
        mapped: compiled.stats.mappedCount,
        approx: compiled.stats.approxCount,
        unmapped: compiled.stats.unmappedCount,
        portraits: portraits.length,
        backgrounds: backgrounds.length,
      },
    };
    playWarnings = [...result.warnings];
    realStatsEl.textContent = formatRealStats(
      mode,
      scene,
      compiled,
      portraits,
      backgrounds,
      urlMap,
    );
    state = {
      ...state,
      status: 'done',
      opIndex: compiled.script.ops.length - 1,
      lastOp: compiled.script.ops.at(-1)?.op ?? null,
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
  realSoloButton.addEventListener('click', () => {
    void playRealScene('solo').catch(reportFailure);
  });
  realMultiButton.addEventListener('click', () => {
    void playRealScene('multi').catch(reportFailure);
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
      closeAdvance();
    }
    renderDiagnostics();
  });
  instantInput.addEventListener('change', () => {
    state = { ...state, instant: instantInput.checked };
    if (state.instant) {
      closeAdvance();
    }
    renderDiagnostics();
  });

  frame.element.addEventListener('click', (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('.ark-sp-hud') !== null) {
      return;
    }
    advance();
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
    async playRealScene(mode) {
      return playRealScene(mode);
    },
    async playRealCase() {
      return playRealScene('solo');
    },
    async getDiagnostics() {
      return snapshotDiagnostics();
    },
    async getState() {
      return snapshotState();
    },
    setSpeaker(name) {
      skin.setSpeaker(name);
    },
    setText(text) {
      skin.setText(text);
    },
    setAdvance(done) {
      skin.setAdvance(done);
    },
  };

  window.__ARK_PLAYGROUND__ = api;
  selectMode('dsl');
  renderDiagnostics();
  skin.setSpeaker(null);
  skin.setText('');
  skin.setAdvance(false);
  skin.setAuto(false);
  setDrawer(false);
}

try {
  bootstrap();
} catch (error) {
  reportFatal(error);
}
