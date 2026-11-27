#!/usr/bin/env node
/**
 * SillyTavern 真实宿主联调与 DOM 诊断脚本（`pnpm st:live:verify`）：
 * - 零硬编码本机路径、零明文 API Key、零官方剧情或角色卡正文；
 * - 默认 `--replay-only` 模式（0 LLM 对话生成）：更新酒馆助手单体包并校验冷启动、
 *   验证 PRTS 线上立绘加载、采集桌面 + 移动端（390×844 / 844×390）DOM 诊断与截屏；
 * - 全程抓取浏览器 console、pageerror、PRTS/DeepSeek 网络状态码与 RuntimeLogger 诊断日志，
 *   输出至 gitignored 目录 `reference/e2e_snapshots/st_live_verify/`。
 *
 * 用法：
 *   pnpm st:live:verify [--url http://127.0.0.1:8000] [--out reference/e2e_snapshots/st_live_verify]
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TH_JSON_PATH = path.join(ROOT, 'dist', 'tavernhelper', 'ark-story-player.tavernhelper.json');
const ENV_LOCAL_PATH = path.join(ROOT, '.env.local');
const SCRIPT_ID = '8b4c9a1e-4f2d-4c8b-9a3e-1f6d7c8a0100';

function parseArgs(argv) {
  const opts = {
    url: process.env.ST_LIVE_URL || 'http://127.0.0.1:8000',
    outDir: path.join(ROOT, 'reference', 'e2e_snapshots', 'st_live_verify'),
    installScript: true,
    allowLlm: false,
    mesId: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      opts.url = argv[i + 1];
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(ROOT, argv[i + 1]);
      i += 1;
    } else if (arg === '--no-install') {
      opts.installScript = false;
    } else if (arg === '--allow-llm') {
      opts.allowLlm = true;
    } else if (arg === '--mes-id' && argv[i + 1]) {
      const n = Number.parseInt(argv[i + 1], 10);
      if (Number.isInteger(n) && n >= 0) opts.mesId = n;
      i += 1;
    }
  }
  return opts;
}

async function readOptionalEnvKey() {
  try {
    const raw = await readFile(ENV_LOCAL_PATH, 'utf8');
    for (const line of raw.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (key === 'DEEPSEEK_API_KEY' || key === 'ARK_DIRECTOR_API_KEY') {
        return trimmed
          .slice(eq + 1)
          .trim()
          .replace(/^["']|["']$/gu, '');
      }
    }
  } catch {
    // 无 .env.local 时忽略
  }
  return '';
}

async function waitForStReady(page) {
  await page.waitForFunction(
    () => {
      const ctx = window.SillyTavern?.getContext?.();
      return (
        Array.isArray(ctx?.characters) &&
        ctx.characters.length > 0 &&
        typeof window.TavernHelper?.getScriptTrees === 'function'
      );
    },
    undefined,
    { timeout: 45_000 },
  );
  await page.waitForTimeout(2000);
}

async function waitForArkRuntime(page) {
  await page.waitForFunction(
    () =>
      Boolean(
        window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper?.getRuntime?.(),
      ),
    undefined,
    { timeout: 25_000 },
  );
}

async function probeViewportDom(page, label) {
  return page.evaluate((tag) => {
    const root = document.getElementById('ark-story-player-root');
    const frame = root?.querySelector('.ark-sp-frame') ?? null;
    const pick = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        hidden: el.hasAttribute('hidden'),
        display: cs.display,
        position: cs.position,
        zIndex: cs.zIndex,
        transform: cs.transform,
        rect: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.width),
          h: Math.round(r.height),
        },
      };
    };
    return {
      tag,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      forceLandscape: root?.getAttribute('data-ark-force-landscape') ?? null,
      rootBg: root ? getComputedStyle(root).backgroundColor : null,
      root: pick(root),
      frame: pick(frame),
      body: pick(document.body),
      html: pick(document.documentElement),
    };
  }, label);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  const secretToMask = await readOptionalEnvKey();
  const thScript = JSON.parse(await readFile(TH_JSON_PATH, 'utf8'));

  const traceLines = [];
  const logLine = (tag, msg) => {
    const safe = secretToMask ? String(msg).replaceAll(secretToMask, '***') : String(msg);
    traceLines.push(`[${new Date().toISOString()}][${tag}] ${safe}`);
  };

  const report = {
    startedAt: new Date().toISOString(),
    url: opts.url,
    scriptLen: thScript.content.length,
    runtimeCheck: null,
    spritesAudit: [],
    assetRequests: [],
    viewportProbes: [],
    pageErrors: [],
    screenshots: [],
    fatalError: null,
  };

  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  if (!opts.allowLlm) {
    // 默认零扣费铁律：硬拦截任何外发 LLM /chat/completions 请求，确保实机验证 0 Token 消耗
    await page.route('**/chat/completions**', (route) => {
      logLine('LLM_BLOCKED', `已按零扣费模式拦截外发 LLM 请求：${route.request().url()}`);
      return route.abort('blockedbyclient');
    });
  }

  page.on('pageerror', (err) => {
    report.pageErrors.push(err.message);
    logLine('PAGEERROR', err.message);
  });
  page.on('console', (msg) => {
    logLine(`CONSOLE:${msg.type()}`, msg.text());
  });
  page.on('response', (res) => {
    const url = res.url();
    if (/torappu\.prts\.wiki|prts\.wiki\/api\.php/iu.test(url)) {
      const rec = { url, status: res.status(), contentType: res.headers()['content-type'] ?? '' };
      report.assetRequests.push(rec);
      logLine('NET_ASSET', `${rec.status} ${rec.contentType} ${rec.url}`);
    }
  });

  try {
    await page.goto(opts.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await waitForStReady(page);

    if (opts.installScript) {
      await page.evaluate(async (scriptObj) => {
        await window.TavernHelper.updateScriptTreesWith(
          (trees) => [...trees.filter((t) => t.id !== scriptObj.id), scriptObj],
          { type: 'global' },
        );
        const ctx = window.SillyTavern?.getContext?.();
        if (typeof ctx?.saveSettings === 'function') {
          await ctx.saveSettings();
        } else {
          ctx?.saveSettingsDebounced?.();
        }
      }, thScript);
      await page.waitForTimeout(2500);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 45_000 });
      await waitForStReady(page);
    }

    await waitForArkRuntime(page);
    await page.waitForTimeout(1200);

    report.runtimeCheck = await page.evaluate((expectedId) => {
      const rt =
        window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper?.getRuntime?.();
      const ctx = window.SillyTavern.getContext();
      const scripts = window.TavernHelper.getScriptTrees({ type: 'global' });
      const installed = scripts.find((s) => s.id === expectedId);
      return {
        hasSetPortraitLayouts: typeof rt?.controller?.setPortraitLayouts === 'function',
        installedContentLen: installed?.content?.length ?? 0,
        chatLen: Array.isArray(ctx.chat) ? ctx.chat.length : 0,
        hostMode:
          document.getElementById('ark-story-player-root')?.getAttribute('data-ark-host-mode') ??
          null,
      };
    }, SCRIPT_ID);

    const targetMesId =
      opts.mesId ??
      (await page.evaluate(() => {
        const chat = window.SillyTavern.getContext().chat || [];
        let lastAi = 0;
        for (let i = 0; i < chat.length; i += 1) {
          if (!chat[i]?.is_user && !chat[i]?.is_system) lastAi = i;
        }
        return lastAi;
      }));

    if (opts.allowLlm) {
      await page.evaluate(async (mesId) => {
        const rt =
          window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
        await rt.playFloor(mesId, { openStage: true, source: 'manual' });
      }, targetMesId);
    } else {
      // 零扣费模式：写入精确命中的本地缓存条目，经由真实 rt.playFloor -> compileCachedFloorJsonl -> compileFromAnnotations
      // 在真实酒馆中完整回放三人同屏（阿米娅 / 博士 / 凯尔希）并校验 340 / 640 / 940 水平间距与自动横屏。
      await page.evaluate(async (mesId) => {
        const rt =
          window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
        const diag = await rt.getDiagnosticsSnapshot();
        const chatIdentity =
          diag?.environment?.find((m) => m.label === '聊天标识')?.value || 'st:char-unknown:active';
        const ctx = window.SillyTavern?.getContext?.();
        const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
        const msg = chat[mesId];
        const rawText = typeof msg?.mes === 'string' ? msg.mes.trim() : '';
        const swipeId = typeof msg?.swipe_id === 'number' ? msg.swipe_id : 0;
        const hashFnv = (text) => {
          let hash = 0x811c9dc5;
          for (let i = 0; i < text.length; i += 1) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
          }
          return (hash >>> 0).toString(16).padStart(8, '0');
        };
        const contentHash = hashFnv(rawText);
        const key = `${chatIdentity}::${mesId}::${swipeId}::${contentHash}`;
        const sampleThreeActorJsonl = JSON.stringify({
          slice: 1,
          op: 'stage.set',
          payload: {
            background: 'bg_bridge',
            actors: [
              { action: 'enter', slot: 0, portraitId: 'char_002_amiya_1' },
              { action: 'enter', slot: 1, portraitId: 'avg_npc_048' },
              { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1' },
            ],
            focus: 'all',
            speaker: '凯尔希',
            text: '三人同屏站位已自动外扩至 340 / 640 / 940，顶栏按钮字体与本地演练台完全一致。',
          },
        });
        const now = new Date().toISOString();
        await rt.cache.put(
          {
            schemaVersion: 2,
            key,
            chatIdentity,
            mesId,
            swipeId,
            contentHash,
            mode: 'full',
            jsonl: sampleThreeActorJsonl,
            nextStageSnapshot: {
              background: 'bg_bridge',
              bgm: null,
              actors: [
                { slot: 0, portraitId: 'char_002_amiya_1' },
                { slot: 1, portraitId: 'avg_npc_048' },
                { slot: 2, portraitId: 'avg_003_kalts_1' },
              ],
            },
            warnings: [],
            infos: [],
            createdAt: now,
            updatedAt: now,
          },
          chatIdentity,
        );
        await rt.playFloor(mesId, { openStage: true, source: 'manual' });
      }, targetMesId);
    }
    await page.waitForTimeout(1500);

    report.spritesAudit = await page.evaluate(() => {
      const root = document.getElementById('ark-story-player-root');
      const stageEl = root?.querySelector('.ark-sp-stage');
      const stageRect = stageEl?.getBoundingClientRect();
      const scaleX = stageRect && stageRect.width > 0 ? stageRect.width / 1280 : 1;
      return Array.from(root?.querySelectorAll('.ark-sp-sprite.ark-sp-active') ?? []).map((el) => {
        const img = el.querySelector('img');
        const canvas = el.querySelector('canvas');
        const staticBox = el.querySelector('.ark-sp-sprite-static');
        const r = el.getBoundingClientRect();
        const centerX =
          stageRect && scaleX > 0
            ? Math.round((r.left + r.width / 2 - stageRect.left) / scaleX)
            : null;
        return {
          slot: el.getAttribute('data-slot'),
          mediaType: img ? 'img' : canvas ? 'canvas' : staticBox ? 'static-fallback' : 'empty',
          centerX,
          src: img?.src ?? null,
          naturalSize: img
            ? `${img.naturalWidth}x${img.naturalHeight}`
            : canvas
              ? `${canvas.width}x${canvas.height}`
              : null,
        };
      });
    });

    report.hudAudit = await page.evaluate(() => {
      const root = document.getElementById('ark-story-player-root');
      const pickBtn = (sel) => {
        const el = root?.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          text: el.textContent?.trim() ?? '',
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          lineHeight: cs.lineHeight,
          backgroundColor: cs.backgroundColor,
          borderWidth: cs.borderTopWidth,
        };
      };
      return {
        rootBg: root ? getComputedStyle(root).backgroundColor : null,
        prev: pickBtn('.ark-sp-prev'),
        auto: pickBtn('.ark-sp-auto'),
        skip: pickBtn('.ark-sp-skip'),
        exit: pickBtn('.ark-sp-exit'),
      };
    });

    await page.screenshot({ path: path.join(opts.outDir, 'desktop_1440x900.png') });
    report.screenshots.push('desktop_1440x900.png');
    report.viewportProbes.push(await probeViewportDom(page, 'desktop_1440x900'));

    // 零扣费实机验证 LocationBanner 在真实酒馆宿主 CSS 环境下的动效关键帧（320ms 四格风车 / 680ms 罗盘指针 + 宽边波纹）
    const bannerProbe = await page.evaluate(() => {
      const rt =
        window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
      const loc = rt?.controller?.renderer?.getLocationBanner?.();
      if (!loc) return null;
      void loc.show({ title: '罗德岛本舰 · 舰桥', subtitle: '1101年11月' });
      loc.seekForTest(320);
      return true;
    });
    if (bannerProbe) {
      await page.screenshot({ path: path.join(opts.outDir, 'desktop_location_banner_320ms.png') });
      report.screenshots.push('desktop_location_banner_320ms.png');

      report.locationBannerAudit = await page.evaluate(() => {
        const rt =
          window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
        const loc = rt?.controller?.renderer?.getLocationBanner?.();
        loc?.seekForTest(680);
        const root = document.getElementById('ark-story-player-root');
        const bannerEl = root?.querySelector('.ark-sp-loc-banner');
        const midEl = root?.querySelector('.ark-sp-loc-diamond-mid');
        const rippleEl = root?.querySelector('.ark-sp-loc-ripple');
        const needleEl = root?.querySelector('.ark-sp-loc-core-needle');
        const titleEl = root?.querySelector('.ark-sp-loc-title');
        const subEl = root?.querySelector('.ark-sp-loc-subtitle');
        const bRect = bannerEl?.getBoundingClientRect();
        return {
          visible: Boolean(bannerEl && !bannerEl.hasAttribute('hidden')),
          rect: bRect
            ? {
                x: Math.round(bRect.x),
                y: Math.round(bRect.y),
                w: Math.round(bRect.width),
                h: Math.round(bRect.height),
              }
            : null,
          midBg: midEl ? getComputedStyle(midEl).backgroundImage : '',
          rippleOpacity: Number(rippleEl?.style.opacity ?? '0'),
          needleOpacity: Number(needleEl?.style.opacity ?? '0'),
          titleFontSize: titleEl ? getComputedStyle(titleEl).fontSize : '',
          titleFontWeight: titleEl ? getComputedStyle(titleEl).fontWeight : '',
          subtitleFontSize: subEl ? getComputedStyle(subEl).fontSize : '',
        };
      });
      await page.screenshot({ path: path.join(opts.outDir, 'desktop_location_banner_680ms.png') });
      report.screenshots.push('desktop_location_banner_680ms.png');

      await page.evaluate(() => {
        const rt =
          window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
        rt?.controller?.renderer?.getLocationBanner?.().clear();
      });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    report.viewportProbes.push(await probeViewportDom(page, 'mobile_portrait_390x844'));
    await page.screenshot({ path: path.join(opts.outDir, 'mobile_portrait_390x844.png') });
    report.screenshots.push('mobile_portrait_390x844.png');

    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(500);
    report.viewportProbes.push(await probeViewportDom(page, 'mobile_landscape_844x390'));
    await page.screenshot({ path: path.join(opts.outDir, 'mobile_landscape_844x390.png') });
    report.screenshots.push('mobile_landscape_844x390.png');

    const diag = await page.evaluate(async () => {
      const rt =
        window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
      return rt.getDiagnosticsSnapshot();
    });
    logLine('DIAG_REPORT', `\n${diag?.reportText ?? ''}`);
  } catch (err) {
    report.fatalError = err instanceof Error ? err.message : String(err);
    logLine('FATAL', report.fatalError);
    throw err;
  } finally {
    report.finishedAt = new Date().toISOString();
    await writeFile(path.join(opts.outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    await writeFile(path.join(opts.outDir, 'full_trace.log'), `${traceLines.join('\n')}\n`, 'utf8');
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[st:live:verify] error:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
