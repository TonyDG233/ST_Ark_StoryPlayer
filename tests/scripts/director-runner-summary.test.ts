import { describe, expect, it } from 'vitest';
import {
  formatDirectorRunMarkdown,
  sanitizeForExport,
  summarizeCompiledScript,
} from '../../scripts/playground/director-runner.mjs';

describe('director-runner 统计汇总与导出脱敏', () => {
  it('summarizeCompiledScript 准确统计 flow.decision 分支选项与其他演出指标', () => {
    const summary = summarizeCompiledScript({
      irVersion: 1,
      source: 'annotations',
      ops: [
        { op: 'stage.background', id: '34_g1_victoriavillage' },
        { op: 'audio.bgm', key: 'ponder' },
        { op: 'audio.sfx', key: 'd_avg_wind' },
        { op: 'ui.location', title: '半岛郡', subtitle: '北侧土坡' },
        { op: 'actor.enter', slot: 1, portraitId: 'avg_1020_reed2_1' },
        { op: 'actor.pose', slot: 1, expr: '2$1' },
        { op: 'text.narrate', text: '微风吹过枯黄的草坡。' },
        { op: 'text.say', speaker: '拉芙希妮', text: '我们该出发了。' },
        { op: 'camera.shake', amplitude: 12, durationMs: 200 },
        { op: 'flow.decision', options: ['继续观察', '立刻撤离'], values: ['1', '2'] },
        { op: 'actor.exit', slot: 1 },
      ],
    });

    expect(summary.totalOps).toBe(11);
    expect(summary.decisionCount).toBe(1);
    expect(summary.bgChanges).toBe(1);
    expect(summary.bgmChanges).toBe(1);
    expect(summary.sfxCount).toBe(1);
    expect(summary.locationCount).toBe(1);
    expect(summary.actorEnterCount).toBe(1);
    expect(summary.actorPoseCount).toBe(1);
    expect(summary.actorExitCount).toBe(1);
    expect(summary.narrateCount).toBe(1);
    expect(summary.sayCount).toBe(1);
    expect(summary.fxCount).toBe(1);
  });

  it('sanitizeForExport 脱敏密钥并保留 token 计数，Markdown 摘要正确呈现分支选项数', () => {
    const cleaned = sanitizeForExport({
      apiKey: 'sk-secret-abc123456',
      promptTokens: 12000,
      note: 'Bearer tok_xyz987654 ok',
    }) as Record<string, unknown>;
    expect(cleaned.apiKey).toBe('***');
    expect(cleaned.promptTokens).toBe(12000);
    expect(cleaned.note).toBe('*** ok');

    const md = formatDirectorRunMarkdown(
      {
        model: 'deepseek-flash',
        mode: 'tiered',
        script: {
          irVersion: 1,
          source: 'annotations',
          ops: [{ op: 'flow.decision', options: ['A', 'B'], values: ['1', '2'] }],
        },
        stats: { lines: 1, accepted: 1, rejected: 0, degraded: 0 },
        usage: { promptTokens: 100, cacheHitTokens: 80, cacheHitRate: 80, completionTokens: 20 },
        trace: [],
        warnings: [],
        infos: [],
      },
      { floor: 144 },
    );
    expect(md).toContain('分支选项 1');
  });
});
