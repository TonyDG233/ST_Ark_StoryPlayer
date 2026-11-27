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

    await page.evaluate(async (mesId) => {
      const rt =
        window.__ARK_STORY_PLAYER_RUNTIME__ || window.ArkStoryPlayerTavernHelper.getRuntime();
      await rt.playFloor(mesId, { openStage: true, source: 'manual' });
    }, targetMesId);
    await page.waitForTimeout(1200);

    report.spritesAudit = await page.evaluate(() => {
      const root = document.getElementById('ark-story-player-root');
      return Array.from(root?.querySelectorAll('.ark-sp-sprite.ark-sp-active') ?? []).map((el) => {
        const img = el.querySelector('img');
        const canvas = el.querySelector('canvas');
        const staticBox = el.querySelector('.ark-sp-sprite-static');
        return {
          slot: el.getAttribute('data-slot'),
          mediaType: img ? 'img' : canvas ? 'canvas' : staticBox ? 'static-fallback' : 'empty',
          src: img?.src ?? null,
          naturalSize: img
            ? `${img.naturalWidth}x${img.naturalHeight}`
            : canvas
              ? `${canvas.width}x${canvas.height}`
              : null,
        };
      });
    });

    await page.screenshot({ path: path.join(opts.outDir, 'desktop_1440x900.png') });
    report.screenshots.push('desktop_1440x900.png');
    report.viewportProbes.push(await probeViewportDom(page, 'desktop_1440x900'));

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
