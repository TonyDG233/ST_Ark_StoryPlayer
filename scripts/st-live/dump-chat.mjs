#!/usr/bin/env node
/**
 * SillyTavern 真实会话只读提取工具（`pnpm st:live:dump`）：
 * - 纯只读连接本地运行的 SillyTavern，绝不发送消息、绝不调用 LLM、绝不修改任何存档；
 * - 提取当前会话全部楼层与可选开局 Swipe（默认额外提取第 2–4 个开局完整文本），
 *   落盘至 gitignored 目录 `reference/local_chats/`，供本地 Playground 离线/直连 DS 反复调试 Harness。
 *
 * 用法：
 *   pnpm st:live:dump [--url http://127.0.0.1:8000] [--swipes 1,2,3] [--name st_chat_dump]
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = path.join(ROOT, 'reference', 'local_chats');

function parseArgs(argv) {
  const opts = {
    url: process.env.ST_LIVE_URL || 'http://127.0.0.1:8000',
    swipes: [1, 2, 3],
    name: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      opts.url = argv[i + 1];
      i += 1;
    } else if (arg === '--swipes' && argv[i + 1]) {
      opts.swipes = argv[i + 1]
        .split(/[,\s]+/u)
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isInteger(n) && n >= 0);
      i += 1;
    } else if (arg === '--name' && argv[i + 1]) {
      opts.name = argv[i + 1].replace(/[^a-zA-Z0-9._-]+/gu, '_');
      i += 1;
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(OUT_DIR, { recursive: true });

  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(opts.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForFunction(
      () => {
        const ctx = window.SillyTavern?.getContext?.();
        return (
          Array.isArray(ctx?.characters) && ctx.characters.length > 0 && Array.isArray(ctx?.chat)
        );
      },
      undefined,
      { timeout: 45_000 },
    );
    await page.waitForTimeout(2000);

    const payload = await page.evaluate((requestedSwipes) => {
      const ctx = window.SillyTavern.getContext();
      const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
      const floors = chat.map((m, idx) => ({
        mesId: idx,
        isUser: Boolean(m?.is_user),
        isSystem: Boolean(m?.is_system),
        name: String(m?.name ?? ''),
        swipeId: Number(m?.swipe_id ?? 0),
        mes: String(m?.mes ?? ''),
        variables: m?.variables ?? null,
      }));

      const openingSwipes = [];
      const m0 = chat[0];
      if (m0 && Array.isArray(m0.swipes)) {
        for (const swipeIdx of requestedSwipes) {
          if (swipeIdx >= 0 && swipeIdx < m0.swipes.length) {
            const text = String(m0.swipes[swipeIdx] ?? '');
            if (text.trim().length > 0) {
              openingSwipes.push({
                swipeId: swipeIdx,
                chars: text.length,
                mes: text,
              });
            }
          }
        }
      }

      return {
        exportedAt: new Date().toISOString(),
        characterId: String(ctx.characterId ?? ''),
        characterName: String(ctx.name2 ?? ''),
        userName: String(ctx.name1 ?? ''),
        chatId: String(ctx.chatId ?? ''),
        floorCount: floors.length,
        totalOpeningSwipes: Array.isArray(m0?.swipes) ? m0.swipes.length : 1,
        openingSwipes,
        floors,
      };
    }, opts.swipes);

    const stamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19);
    const baseName = opts.name || `st_session_${stamp}`;
    const fileName = baseName.endsWith('.json') ? baseName : `${baseName}.json`;
    const outPath = path.join(OUT_DIR, fileName);
    await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

    console.log(
      `[st:live:dump] ok -> reference/local_chats/${fileName} | floors=${payload.floorCount} | openingSwipes=${payload.openingSwipes.length}/${payload.totalOpeningSwipes}`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[st:live:dump] error:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
