import { mkdir } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import './host-types';

const SNAPSHOT_DIR = path.resolve(process.cwd(), 'reference', 'e2e_snapshots');

interface RecordedRequest {
  model: string;
  messages: Array<{ role: string; content: string | null; tool_calls?: unknown[] }>;
  tools?: unknown[];
}

async function startMockOpenAiServer(
  onRequest: (req: RecordedRequest, callIndex: number) => Record<string, unknown>,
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
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RecordedRequest;
      const callIndex = requests.length;
      requests.push(parsed);
      const reply = onRequest(parsed, callIndex);
      const body = Buffer.from(JSON.stringify(reply), 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
      });
      res.end(body);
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

test.describe('阶段⑤ Day 1：本地 AI 导演测试台端到端闭环（tiered 工具调用 + KV Cache + full 自修）', () => {
  test.beforeAll(async () => {
    await mkdir(SNAPSHOT_DIR, { recursive: true });
  });

  test('双模式索引元信息、tiered 工具检索 + 楼层无状态 KV Cache 命中 + full 格式自修与实拍', async ({
    page,
  }) => {
    const jsErrors: string[] = [];
    page.on('pageerror', (err) => jsErrors.push(err.message));

    // 1. 核验服务端双模式元信息接口（严禁暴露 API Key）
    const metaResp = await page.request.get('/api/director/meta');
    expect(metaResp.ok()).toBe(true);
    const meta = (await metaResp.json()) as {
      hasEnvApiKey: boolean;
      catalogStats: {
        characterPacks: number;
        mappedEntities: number;
        sceneBackgrounds: number;
        bgmTracks: number;
      };
      indexStats: {
        tiered: { estimatedSystemTokens: number; characterEntities: number; backgrounds: number };
        full: { estimatedSystemTokens: number; characterEntities: number; backgrounds: number };
      };
    };
    expect(meta).not.toHaveProperty('apiKey');
    expect(meta.catalogStats.mappedEntities).toBeGreaterThan(500);
    expect(meta.indexStats.tiered.characterEntities).toBeLessThanOrEqual(200);
    expect(meta.indexStats.full.characterEntities).toBeGreaterThan(
      meta.indexStats.tiered.characterEntities,
    );
    expect(meta.indexStats.full.estimatedSystemTokens).toBeGreaterThan(
      meta.indexStats.tiered.estimatedSystemTokens,
    );

    // 2. 启动本地 Mock OpenAI 兼容端点，验证完整协议交互
    const mock = await startMockOpenAiServer((_body, callIdx) => {
      // callIdx 0: Floor 1 tiered Turn 1 -> 触发工具调用 search_characters + search_backgrounds
      if (callIdx === 0) {
        return {
          id: 'mock-0',
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'tc_char_1',
                    type: 'function',
                    function: {
                      name: 'search_characters',
                      arguments: JSON.stringify({ query: '凯尔希' }),
                    },
                  },
                  {
                    id: 'tc_bg_1',
                    type: 'function',
                    function: {
                      name: 'search_backgrounds',
                      arguments: JSON.stringify({
                        region: '罗德岛',
                        setting: 'indoor',
                        keywords: ['室内房间'],
                      }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 7200,
            completion_tokens: 60,
            total_tokens: 7260,
            prompt_cache_hit_tokens: 0,
            prompt_cache_miss_tokens: 7200,
          },
        };
      }

      // callIdx 1: Floor 1 tiered Turn 2 -> 收到真实工具结果后产出 JSONL
      if (callIdx === 1) {
        const jsonl = [
          JSON.stringify({
            slice: 1,
            op: 'stage.set',
            payload: {
              background: 'bg_rhodesroom',
              actors: [
                { action: 'enter', slot: 0, portraitId: '阿米娅', emotion: '微笑' },
                { action: 'enter', slot: 2, portraitId: 'avg_003_kalts_1', emotion: '严肃' },
              ],
              focus: 2,
              speaker: '凯尔希',
              text: '前线的监测数据已经传回来了，博士。',
            },
          }),
          JSON.stringify({
            slice: 2,
            op: 'stage.patch',
            payload: {
              focus: 0,
              speaker: '阿米娅',
              text: '我们会立刻核对所有异常节点。',
            },
          }),
        ].join('\n');
        return {
          id: 'mock-1',
          choices: [{ message: { role: 'assistant', content: jsonl } }],
          usage: {
            prompt_tokens: 7600,
            completion_tokens: 180,
            total_tokens: 7780,
            prompt_cache_hit_tokens: 7100,
            prompt_cache_miss_tokens: 500,
          },
        };
      }

      // callIdx 2: Floor 2 tiered 单轮直出（验证上一楼快照接力 + 静态 System KV 缓存一致）
      if (callIdx === 2) {
        const jsonl = JSON.stringify({
          slice: 1,
          op: 'stage.patch',
          payload: {
            focus: 0,
            speaker: '阿米娅',
            text: '第二楼延续同一间罗德岛舰桥，无需重复指定背景。',
          },
        });
        return {
          id: 'mock-2',
          choices: [{ message: { role: 'assistant', content: jsonl } }],
          usage: {
            prompt_tokens: 7250,
            completion_tokens: 90,
            total_tokens: 7340,
            prompt_cache_hit_tokens: 7000,
            prompt_cache_miss_tokens: 250,
          },
        };
      }

      // callIdx 3: full 模式首次故意返回非 JSONL，验证触发最多 1 次格式自修
      if (callIdx === 3) {
        return {
          id: 'mock-3',
          choices: [
            { message: { role: 'assistant', content: '抱歉，我输出了一段非 JSONL 文本。' } },
          ],
          usage: {
            prompt_tokens: 22000,
            completion_tokens: 30,
            total_tokens: 22030,
            prompt_cache_hit_tokens: 0,
            prompt_cache_miss_tokens: 22000,
          },
        };
      }

      // callIdx 4: full 模式第 1 次自修返回合法 JSONL
      return {
        id: 'mock-4',
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({
                slice: 1,
                op: 'stage.set',
                payload: {
                  background: 'bg_rhodesroom',
                  actors: [
                    { action: 'enter', slot: 1, portraitId: 'char_002_amiya_1', emotion: '平静' },
                  ],
                  focus: 1,
                  speaker: '阿米娅',
                  text: 'full 模式格式自修复成功并顺利开播。',
                },
              }),
            },
          },
        ],
        usage: {
          prompt_tokens: 22120,
          completion_tokens: 100,
          total_tokens: 22220,
          prompt_cache_hit_tokens: 21900,
          prompt_cache_miss_tokens: 220,
        },
      };
    });

    try {
      await page.setViewportSize({ width: 1366, height: 820 });
      await page.goto('/?preset=interactive&instant=1');
      await page.waitForFunction(() => window.__ARK_LOCAL_HOST__ !== undefined);
      await page.evaluate(() => window.__ARK_LOCAL_HOST__?.ready);

      // 打开「AI 导演台」抽屉：默认选中 full 模式；先切至 tiered 测试全套 7 工具调用
      await page.locator('#director-toggle').click();
      await expect(page.locator('#tab-pane-director')).toBeVisible();
      await expect(page.locator('#director-mode')).toHaveValue('full');
      await page.locator('#director-mode').selectOption('tiered');
      await page.locator('#director-api-base').fill(mock.baseUrl);
      await page.locator('#director-model').fill('deepseek-chat-mock');
      await page.locator('#director-sample').click();

      // Floor 1：点击「一键导演并播放」
      await page.locator('#director-run').click();
      await page.waitForFunction(
        () =>
          window.__ARK_LOCAL_HOST__?.getLayoutMetrics().text.includes('前线的监测数据已经传回来了'),
        undefined,
        { timeout: 10_000 },
      );

      // 验证工具调用确实命中了真实目录数据（tiered 模式含 VFS 3 工具 + PRTS Wiki 1 工具 + 兼容 3 语义检索工具 = 7 工具）
      expect(mock.requests[0]?.tools?.length).toBe(7);
      const toolMsgs = mock.requests[1]?.messages.filter((m) => m.role === 'tool') ?? [];
      expect(toolMsgs.length).toBe(2);
      expect(toolMsgs[0]?.content).toContain('avg_003_kalts_1');
      expect(toolMsgs[1]?.content).toContain('bg_rhodesroom');

      // 验证舞台渲染结果：双人入场（左阿米娅暗态 + 右凯尔希亮态焦点）
      const m1 = await page.evaluate(() => window.__ARK_LOCAL_HOST__?.getLayoutMetrics());
      expect(m1?.speaker).toBe('凯尔希');
      const slot0 = m1?.slots.find((s) => s.slot === 0);
      const slot2 = m1?.slots.find((s) => s.slot === 2);
      expect(slot0?.active).toBe(true);
      expect(slot0?.dimmed).toBe(true);
      expect(slot2?.active).toBe(true);
      expect(slot2?.focused).toBe(true);

      // 验证上一楼压缩舞台快照已自动回填
      const snapVal = await page.locator('#director-prev-stage').inputValue();
      expect(snapVal).toContain('bg_rhodesroom');
      expect(snapVal).toContain('avg_003_kalts_1');

      await page.screenshot({ path: path.join(SNAPSHOT_DIR, 'stage5-director-testbench.png') });

      // Floor 2：用自动接力的上楼快照再跑一楼（验证 System Prompt 100% 字节一致 & User 不拼历史正文）
      await page.locator('#director-prose').fill('第二楼：阿米娅接过终端并点头示意。');
      await page.locator('#director-run').click();
      await page.waitForFunction(
        () =>
          window.__ARK_LOCAL_HOST__?.getLayoutMetrics().text.includes('第二楼延续同一间罗德岛舰桥'),
        undefined,
        { timeout: 10_000 },
      );

      const floor1System = mock.requests[0]?.messages[0]?.content ?? '';
      const floor2System = mock.requests[2]?.messages[0]?.content ?? '';
      const floor2User = mock.requests[2]?.messages[1]?.content ?? '';
      expect(floor2System).toBe(floor1System);
      expect(floor2User).toContain('avg_003_kalts_1');
      expect(floor2User).not.toContain('前线的监测数据');

      // 切换至 full 模式，验证零工具直出 + 1 次格式自修复
      await page.locator('#director-mode').selectOption('full');
      await page.locator('#director-clear-snap').click();
      await page.locator('#director-prose').fill('第三楼：切换 full 全量前缀模式测试格式自修。');
      await page.locator('#director-run').click();
      await page.waitForFunction(
        () =>
          window.__ARK_LOCAL_HOST__?.getLayoutMetrics().text.includes('full 模式格式自修复成功'),
        undefined,
        { timeout: 10_000 },
      );

      // full 模式保留 4 个轻量工具（vfs_ls / vfs_read / vfs_grep / search_prts_wiki）
      expect(mock.requests[3]?.tools?.length).toBe(4);
      expect(mock.requests[4]?.messages.some((m) => (m.content ?? '').includes('修复提示'))).toBe(
        true,
      );
      await expect(page.locator('#director-metrics')).toContainText('含1次自修');
      await expect(page.locator('#director-cost-summary')).toContainText('会话累计（3 次）');
      expect(jsErrors).toEqual([]);
    } finally {
      await mock.close();
    }
  });
});
