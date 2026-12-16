import { describe, expect, it } from 'vitest';
import {
  createCatalogAssetResolver,
  restorePrtsPortraitDirCasing,
} from '../../src/adapters/catalog-asset-resolver';
import { getDirectorToolsForMode } from '../../src/core/director/compact-index';
import {
  buildAssistantHistoryEntry,
  consumeOpenAiSseStream,
  createOpenAiSseAggregator,
  runDirectorEngine,
} from '../../src/core/director/director-engine';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';

function makeSseStream(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeSseResponse(
  chunks: readonly string[],
  contentType = 'text/event-stream; charset=utf-8',
): Response {
  return new Response(makeSseStream(chunks), {
    status: 200,
    headers: { 'content-type': contentType },
  });
}

const MINIMAL_PKG: RuntimeCatalogPackage = {
  schemaVersion: 1,
  version: '0.1.0-test',
  layoutScaleK: 0.72,
  onlineRules: {
    portraitTemplate: 'https://cdn.test/{pack}/{name}.png',
    backgroundTemplate: 'https://cdn.test/bg/{id}.png',
    bgmTemplate: 'https://cdn.test/bgm/{resource}.mp3',
    sfxTemplate: 'https://cdn.test/sfx/{resource}.mp3',
  },
  characters: [],
  portraits: {},
  backgrounds: [{ id: 'bg_rhodesroom', grp: 'avg_bkg_rhodes', freq: 300 }],
  bgms: [{ k: 'm_dia_rhodes', dn: '罗德岛日常', freq: 100 }],
};

function makeMinimalBundle() {
  return expandRuntimeCatalogPackage(MINIMAL_PKG).bundle;
}

function collectKeyOccurrences(node: unknown, key: string): number {
  if (node === null || typeof node !== 'object') {
    return 0;
  }
  if (Array.isArray(node)) {
    return node.reduce((sum, item) => sum + collectKeyOccurrences(item, key), 0);
  }
  let count = 0;
  for (const [k, v] of Object.entries(node)) {
    if (k === key) {
      count += 1;
    }
    count += collectKeyOccurrences(v, key);
  }
  return count;
}

describe('PG4H / SSE / Protocol / PRTS Portrait regressions', () => {
  it('SSE 聚合器支持跨块拆分、CRLF、keepalive、tool_calls 拼接、thought_signature 与 usage', async () => {
    const agg = createOpenAiSseAggregator();
    agg.pushText(': keep-alive\r\n\r\n');
    agg.pushText(
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"先想","thought_signature":"sig-top","extra_content":{"google":{"thought_signature":"sig-google"}}}}]}\r\n\r\n',
    );
    // 跨 chunk 拆分一行 JSON
    const splitLine =
      'data: {"choices":[{"index":0,"delta":{"content":"你好","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"draft_","arguments":"{\\"a\\":"},"thought_signature":"tc-sig","extra_content":{"google":{"thought_signature":"tc-gsig"}}}]}}]}\n\n';
    agg.pushText(splitLine.slice(0, 48));
    agg.pushText(splitLine.slice(48));
    agg.pushText(
      'data: {"choices":[{"index":0,"delta":{"content":"世界","tool_calls":[{"index":0,"function":{"name":"commit","arguments":"1}"}}]},"finish_reason":"tool_calls"}]}\n\n',
    );
    agg.pushText(
      'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45,"total_tokens":165,"prompt_tokens_details":{"cached_tokens":80},"completion_tokens_details":{"reasoning_tokens":12}}}\n\n',
    );
    agg.pushText('data: [DONE]\n\n');

    const res = agg.finish();
    const msg = res.choices?.[0]?.message;
    expect(msg?.content).toBe('你好世界');
    expect(msg?.reasoning_content).toBe('先想');
    expect(msg?.thought_signature).toBe('sig-top');
    expect(msg?.extra_content).toEqual({ google: { thought_signature: 'sig-google' } });
    expect(msg?.tool_calls).toHaveLength(1);
    expect(msg?.tool_calls?.[0]).toMatchObject({
      id: 'call_1',
      type: 'function',
      function: { name: 'draft_commit', arguments: '{"a":1}' },
      thought_signature: 'tc-sig',
      extra_content: { google: { thought_signature: 'tc-gsig' } },
    });
    expect(res.choices?.[0]?.finish_reason).toBe('tool_calls');
    expect(res.usage?.prompt_tokens).toBe(120);
    expect(res.usage?.prompt_tokens_details?.cached_tokens).toBe(80);
    expect(res.usage?.completion_tokens_details?.reasoning_tokens).toBe(12);

    // 验证 buildAssistantHistoryEntry 完整透传 thought_signature 与 extra_content
    const hist = buildAssistantHistoryEntry(
      {
        content: msg?.content ?? null,
        reasoning_content: msg?.reasoning_content ?? null,
        thought_signature: msg?.thought_signature ?? null,
        extra_content: msg?.extra_content,
      },
      msg?.tool_calls ?? [],
    );
    expect(hist.thought_signature).toBe('sig-top');
    expect(hist.extra_content).toEqual({ google: { thought_signature: 'sig-google' } });
    const histCalls = hist.tool_calls as Array<Record<string, unknown>>;
    expect(histCalls[0]?.thought_signature).toBe('tc-sig');
    expect(histCalls[0]?.extra_content).toEqual({ google: { thought_signature: 'tc-gsig' } });

    // 验证 consumeOpenAiSseStream 直接消费 ReadableStream
    const stream = makeSseStream([
      ': ping\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    const streamed = await consumeOpenAiSseStream(stream, { idleTimeoutMs: 5_000 });
    expect(streamed.choices?.[0]?.message?.content).toBe('ok');
  });

  it('callChat 默认使用 SSE 且不传 temperature，显式配置 temperature 才透传，400 stream_options 自动降级一次并兼容 JSON 回退', async () => {
    const bundle = makeMinimalBundle();
    const capturedBodies: Array<Record<string, unknown>> = [];
    let callCount = 0;

    const mockFetch = async (
      _url: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      callCount += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      capturedBodies.push(body);

      // 第 1 次请求模拟代理拒绝 stream_options 返回 HTTP 400
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      // 第 2 次（去掉 stream_options 后）返回合法 SSE 流
      return makeSseResponse([
        ': keepalive\n\n',
        'data: {"choices":[{"index":0,"delta":{"content":"{\\"slice\\":1,\\"op\\":\\"stage.set\\",\\"payload\\":{\\"background\\":\\"bg_rhodesroom\\"}}"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };

    const resDefault = await runDirectorEngine({
      prose: '罗德岛宿舍的灯光亮了起来。',
      bundle,
      settings: {
        apiBase: 'http://127.0.0.1:9999/v1',
        apiKey: '',
        model: 'gemini-3.1-pro-preview',
        indexMode: 'tiered',
        maxContextTokens: 128_000,
        maxOutputTokens: 8192,
        maxAgentTurns: 3,
        reasoningEffort: '',
        enablePrtsWikiSearch: false,
        pipelineMode: 'single',
      },
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(resDefault.script.ops.length).toBeGreaterThan(0);
    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]?.stream).toBe(true);
    expect(capturedBodies[0]?.stream_options).toEqual({ include_usage: true });
    expect(capturedBodies[0]).not.toHaveProperty('temperature');
    // 自动去掉 stream_options 重试
    expect(capturedBodies[1]?.stream).toBe(true);
    expect(capturedBodies[1]).not.toHaveProperty('stream_options');

    // 显式设置 temperature 且服务端返回普通 JSON 回退
    const explicitBodies: Array<Record<string, unknown>> = [];
    const jsonFallbackFetch = async (
      _url: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      explicitBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: '{"slice":1,"op":"stage.set","payload":{"background":"bg_rhodesroom"}}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const resExplicit = await runDirectorEngine({
      prose: '罗德岛宿舍的灯光亮了起来。',
      bundle,
      settings: {
        apiBase: 'http://127.0.0.1:9999/v1',
        apiKey: '',
        model: 'gemini-3.1-pro-preview',
        indexMode: 'tiered',
        maxContextTokens: 128_000,
        maxOutputTokens: 8192,
        maxAgentTurns: 3,
        reasoningEffort: '',
        enablePrtsWikiSearch: false,
        pipelineMode: 'single',
        temperature: 0.35,
      },
      fetchImpl: jsonFallbackFetch as unknown as typeof fetch,
    });

    expect(resExplicit.script.ops.length).toBeGreaterThan(0);
    expect(explicitBodies[0]?.temperature).toBe(0.35);
  });

  it('BEAT_OBJECT_SCHEMA 不含 oneOf 且 preset / presets 类型声明完整', () => {
    const tools = getDirectorToolsForMode('d0', { writeMode: 'incremental' });
    const appendTool = tools.find((t) => t.function.name === 'append_beats');
    expect(appendTool).toBeDefined();
    const params = appendTool?.function.parameters as Record<string, unknown>;
    expect(collectKeyOccurrences(params, 'oneOf')).toBe(0);

    const props = params.properties as Record<string, Record<string, unknown>>;
    const beatsItems = props.beats?.items as Record<string, unknown> | undefined;
    const beatProps = beatsItems?.properties as Record<string, Record<string, unknown>> | undefined;
    expect(beatProps?.preset?.type).toBe('string');
    const presetsItems = beatProps?.presets?.items as Record<string, unknown> | undefined;
    expect(presetsItems?.type).toBe('string');
  });

  it('restorePrtsPortraitDirCasing 支持 bodySprite 缺失时从 pack.sprites 恢复目录大小写且不强转 spriteName 小写', () => {
    // 1. bodySprite 缺失，从 sprites[].name 恢复目录大小写
    expect(
      restorePrtsPortraitDirCasing('char_259_jessica_1', null, [
        { name: 'char_259_Jessica_1#2', onlineName: 'char_259_Jessica_1%232.png' },
      ]),
    ).toBe('char_259_Jessica_1');

    // 2. sprites[].name 为空时从 URL 编码的 onlineName 恢复
    expect(
      restorePrtsPortraitDirCasing('avg_502_yato_1', undefined, [
        { name: 'short', onlineName: 'avg_502_Yato_1%231%241.png' },
      ]),
    ).toBe('avg_502_Yato_1');

    // 3. createCatalogAssetResolver 解析缺失 onlineName 的混写 sprite 时保留大小写
    const resolver = createCatalogAssetResolver({
      portraitLayouts: {
        version: 1,
        portraits: {
          char_259_jessica_1: {
            bodySprite: null,
            onlineBase: 'char_259_jessica_1',
            sprites: [{ name: 'char_259_Jessica_1#2' }],
          },
        },
      } as unknown as Parameters<typeof createCatalogAssetResolver>[0]['portraitLayouts'],
    });
    const url = resolver.resolve('char_259_jessica_1/char_259_Jessica_1#2', 'portrait');
    expect(url).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/char_259_Jessica_1/char_259_Jessica_1%232.png',
    );
  });
});
