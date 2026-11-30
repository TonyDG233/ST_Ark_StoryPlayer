import { createServer, type Server } from 'node:http';
import { expect, test } from '@playwright/test';
import './host-types';

interface RecordedRequest {
  model: string;
  messages: Array<{ role: string; content: string | null }>;
}

async function startDelayedMockOpenAiServer(
  onRequest: (req: RecordedRequest, callIndex: number) => Promise<Record<string, unknown>>,
): Promise<{
  baseUrl: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => {
      void (async () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RecordedRequest;
          const callIndex = requests.length;
          requests.push(parsed);
          const reply = await onRequest(parsed, callIndex);
          const body = Buffer.from(JSON.stringify(reply), 'utf8');
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': body.length,
          });
          res.end(body);
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
        }
      })();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

test.describe('重构第三批：演练台 SSE 流式边写边播（首批先开播 + 追尾等待态 + 可选关闭）', () => {
  test('多批流式首屏先开播、快进到末尾进入 waiting_stream 并在第 2 批到达后无缝续播，且支持关闭流式开关', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    // 构造 68 段长文本（> 单批 60 行且 > 3800 字），确保阶段二拆成 2 批
    const longProse = Array.from(
      { length: 68 },
      (_, i) =>
        `第${i + 1}段：荒原北坡的冷风穿过灰白的草丛，凯尔希站在高处俯瞰远方移动城市的轮廓，仔细核对战术终端上持续跳动的气象与源石尘读数，安排撤离路线。`,
    ).join('\n\n');

    let releaseBatch2: () => void = () => {};
    const batch2Gate = new Promise<void>((resolve) => {
      releaseBatch2 = resolve;
    });

    const mock = await startDelayedMockOpenAiServer(async (body, callIdx) => {
      // Run 1（流式开启）：call 0 = Stage 1, call 1 = Stage 2 Batch 1, call 2 = Stage 2 Batch 2（门控延迟）
      // Run 2（流式关闭）：call 3 = Stage 1, call 4 = Stage 2 Batch 1, call 5 = Stage 2 Batch 2
      const mod = callIdx % 3;
      if (mod === 0) {
        return {
          id: `mock-s1-${callIdx}`,
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  scenes: [{ lines: 'L001-L068', background: 'bg_rhodesroom' }],
                  characters: [{ name: '凯尔希', portraitId: 'avg_003_kalts_1' }],
                  backgrounds: ['bg_rhodesroom'],
                  bgms: [],
                  sfx: [],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 1500, completion_tokens: 100, total_tokens: 1600 },
        };
      }

      if (callIdx === 2) {
        // 第 1 次运行的第 2 批等待测试显式放行，确保能在真实浏览器中稳定观测首批先开播 + waiting_stream 追尾态
        await batch2Gate;
      }

      const userText = body.messages.find((m) => m.role === 'user')?.content ?? '';
      const nums = [...userText.matchAll(/^L(\d{3})\s*\|/gmu)].map((m) =>
        Number.parseInt(m[1] ?? '1', 10),
      );
      const isBatch1 = mod === 1;
      const lines = isBatch1
        ? [
            JSON.stringify({
              op: 'stage.set',
              background: 'bg_rhodesroom',
              actors: [
                { action: 'enter', slot: 1, portraitId: 'avg_003_kalts_1', emotion: '严肃' },
              ],
              focus: 1,
              speaker: '凯尔希',
              text: '第一批开场首句已经即时到达舞台。',
              sourceLines: [nums[0] ?? 1, nums[0] ?? 1],
            }),
            JSON.stringify({
              focus: 1,
              speaker: '凯尔希',
              text: '第一批末句，再点一次就会追上后台流。',
              sourceLines: [nums[1] ?? 2, nums[nums.length - 1] ?? 48],
            }),
          ]
        : [
            JSON.stringify({
              focus: 1,
              speaker: '凯尔希',
              text: '第二批无缝续播，未重置前序舞台背景。',
              sourceLines: [nums[0] ?? 49, nums[nums.length - 1] ?? 68],
            }),
          ];

      return {
        id: `mock-s2-${callIdx}`,
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: lines.join('\n') },
          },
        ],
        usage: { prompt_tokens: 1400, completion_tokens: 120, total_tokens: 1520 },
      };
    });

    try {
      await page.setViewportSize({ width: 1366, height: 820 });
      await page.goto('/?preset=interactive&instant=1');
      await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
      await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);

      await page.locator('#director-toggle').click();
      await expect(page.locator('#director-streaming')).toBeChecked();
      await page.locator('#director-api-base').fill(mock.baseUrl);
      await page.locator('#director-model').fill('deepseek-flash-mock');
      await page.locator('#director-prose').fill(longProse);

      // 点击运行：第 2 批尚未放行时，第 1 批必须立刻上屏开播！
      await page.locator('#director-run').click();
      await page.waitForFunction(
        () => {
          const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
          return (
            Boolean(m?.text.includes('第一批开场首句已经即时到达舞台')) &&
            m?.snapshot?.typing === false
          );
        },
        undefined,
        { timeout: 10_000 },
      );

      // 此时第 2 批还在门控等待中：校验流式徽章可见且为非阻塞态
      const stage = page.locator('#stage-host');
      const streamBadge = stage.locator('.ark-sp-stream-badge');
      await expect(streamBadge).toBeVisible();

      // 关闭导演抽屉并点击舞台推进热区到第 1 批末句，再点一次追上末尾触发 waiting_stream
      await page.locator('#director-toggle').click();
      await stage.locator('.ark-sp-hit').click();
      await page.waitForFunction(() => {
        const m = window.__ARK_LOCAL_HOST__?.getLayoutMetrics();
        return Boolean(m?.text.includes('第一批末句')) && m?.snapshot?.typing === false;
      });
      await stage.locator('.ark-sp-hit').click();

      // 校验进入追尾等待态：不提前 ended，显示「正在生成后续演出…」
      await page.waitForFunction(
        () => window.__ARK_LOCAL_HOST__?.getLayoutMetrics().snapshot?.phase === 'waiting_stream',
        undefined,
        { timeout: 5_000 },
      );
      await expect(streamBadge).toHaveAttribute('data-waiting', '');
      await expect(streamBadge).toContainText('正在生成后续演出');

      // 放行第 2 批：校验 appendOps 自动解锁等待态并无缝续播第 2 批首句！
      releaseBatch2();
      await page.waitForFunction(
        () =>
          window.__ARK_LOCAL_HOST__
            ?.getLayoutMetrics()
            .text.includes('第二批无缝续播，未重置前序舞台背景'),
        undefined,
        { timeout: 10_000 },
      );
      await expect(streamBadge).toBeHidden();
      const afterStreamMetrics = await page.evaluate(() =>
        window.__ARK_LOCAL_HOST__?.getLayoutMetrics(),
      );
      expect(afterStreamMetrics?.snapshot?.phase).toBe('waiting_input');

      // 关闭流式开关：验证退回整楼写完再播模式（不走 SSE）也能正常完整开播
      await page.locator('#director-toggle').click();
      await page.locator('#director-streaming').uncheck();
      await expect(page.locator('#director-streaming')).not.toBeChecked();
      await page.locator('#director-run').click();
      await page.waitForFunction(
        () =>
          window.__ARK_LOCAL_HOST__
            ?.getLayoutMetrics()
            .text.includes('第一批开场首句已经即时到达舞台'),
        undefined,
        { timeout: 10_000 },
      );
      await expect(streamBadge).toBeHidden();
      expect(jsErrors).toEqual([]);
    } finally {
      releaseBatch2();
      await mock.close();
    }
  });
});
