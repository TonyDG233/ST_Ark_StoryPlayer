// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createAvgSkin, LOG_WINDOW_BATCH_SIZE } from '../../src/ui/skin/skin';
import {
  parseTavernLogSegments,
  renderTavernMessageBody,
} from '../../src/ui/skin/tavern-log-render';

describe('Wave 6C-1A 补丁：LOG 千楼渐进渲染 + XML/代码块折叠抽屉 + 轻量排版与防 XSS', () => {
  it('1. 1,000 楼酒馆原消息与方舟记录默认仅渲染尾部 25 项，支持向上逐批加载且纵栏可定位未加载旧楼', () => {
    const skin = createAvgSkin({
      doc: document,
      onPrev: () => {},
      onAuto: () => {},
      onSkip: () => {},
      onToggle: () => {},
    });
    document.body.appendChild(skin.element);

    const total = 1000;
    const tavernMessages = Array.from({ length: total }, (_, idx) => ({
      mesId: idx + 1,
      swipeId: 0,
      isUser: idx % 2 === 0,
      isSystem: false,
      speaker: idx % 2 === 0 ? '博士' : '凯尔希',
      text: `第 ${idx + 1} 楼消息正文。`,
      cached: idx % 2 === 1,
      current: idx + 1 === total,
    }));
    const renderedFloors = tavernMessages
      .filter((m) => !m.isUser)
      .map((m) => ({
        mesId: m.mesId,
        swipeId: 0,
        speaker: m.speaker,
        preview: m.text,
        current: m.current,
      }));

    skin.setChatLogContext({
      activeMesId: total,
      tavernMessages,
      renderedFloors,
    });
    skin.setOverlay('history');
    skin.setLogViewMode('tavern');

    // 初始仅挂载 25 条，最后一条为 #1000
    const initialCards = skin.element.querySelectorAll<HTMLElement>('.ark-sp-tavern-item');
    expect(initialCards).toHaveLength(LOG_WINDOW_BATCH_SIZE);
    expect(initialCards[0]?.dataset.arkMesid).toBe(String(total - LOG_WINDOW_BATCH_SIZE + 1));
    expect(initialCards[initialCards.length - 1]?.dataset.arkMesid).toBe(String(total));

    const loadMoreBtn = skin.element.querySelector<HTMLButtonElement>('.ark-sp-log-load-more-btn');
    expect(loadMoreBtn).not.toBeNull();
    expect(loadMoreBtn?.textContent).toContain(`剩余 ${total - LOG_WINDOW_BATCH_SIZE} 楼`);

    // 点击顶部「加载更早楼层」向上追加 25 条
    loadMoreBtn?.click();
    const afterOneBatch = skin.element.querySelectorAll<HTMLElement>('.ark-sp-tavern-item');
    expect(afterOneBatch).toHaveLength(LOG_WINDOW_BATCH_SIZE * 2);
    expect(afterOneBatch[0]?.dataset.arkMesid).toBe(String(total - LOG_WINDOW_BATCH_SIZE * 2 + 1));

    // 点击右侧纵栏尚未加载的早期楼层 #900 -> 自动扩容窗口将 #900 渲染出来
    const railBtn900 = skin.element.querySelector<HTMLButtonElement>(
      '.ark-sp-floor-rail-btn[data-ark-mesid="900"]',
    );
    expect(railBtn900).not.toBeNull();
    railBtn900?.click();
    expect(skin.element.querySelector('.ark-sp-tavern-item[data-ark-mesid="900"]')).not.toBeNull();

    // 方舟记录同样支持千条尾部 25 条渐进加载
    const historyItems = Array.from({ length: 120 }, (_, idx) => ({
      index: idx,
      speaker: '阿米娅',
      text: `第 ${idx + 1} 句台词`,
      current: idx === 119,
    }));
    skin.setHistory(historyItems);
    skin.setLogViewMode('ark');
    expect(skin.element.querySelectorAll('.ark-sp-history-item')).toHaveLength(
      LOG_WINDOW_BATCH_SIZE,
    );
    const arkLoadMore = skin.element.querySelector<HTMLButtonElement>(
      '.ark-sp-history-list .ark-sp-log-load-more-btn',
    );
    expect(arkLoadMore?.textContent).toContain(`剩余 ${120 - LOG_WINDOW_BATCH_SIZE} 条`);
    arkLoadMore?.click();
    expect(skin.element.querySelectorAll('.ark-sp-history-item')).toHaveLength(
      LOG_WINDOW_BATCH_SIZE * 2,
    );

    skin.dispose();
  });

  it('2. XML 区块与围栏代码块折叠规则：<content> 默认展开，<think>/<konatan_planning~>/<status>/<UpdateVariable>/```python 默认折叠', () => {
    const sample = [
      '<konatan_planning~>',
      '先推进舰桥对话，再抛出维多利亚警戒线危机。',
      '</konatan_planning~>',
      '',
      '<think>',
      '思考链内部推理内容。',
      '</think>',
      '',
      '<content>',
      '# 罗德岛舰桥',
      '凯尔希目光冷峻：“监测站回传了**异常源石读数**，我们必须*立刻行动*。”',
      '> 提示：2 * 3 数学星号不应误变斜体。',
      '---',
      '</content>',
      '',
      '<status>',
      '地点：罗德岛舰桥',
      '时间：深夜',
      '</status>',
      '',
      '<UpdateVariable>',
      '_.set("location", "舰桥")',
      '</UpdateVariable>',
      '',
      '```python',
      'def danger(x):',
      '    return "**not_bold**" + "“not_quote”"',
      '```',
    ].join('\n');

    const segments = parseTavernLogSegments(sample);
    const xmlByTag = new Map(segments.filter((s) => s.kind === 'xml').map((s) => [s.tagName, s]));
    expect(xmlByTag.get('konatan_planning~')?.defaultOpen).toBe(false);
    expect(xmlByTag.get('think')?.defaultOpen).toBe(false);
    expect(xmlByTag.get('content')?.defaultOpen).toBe(true);
    expect(xmlByTag.get('status')?.defaultOpen).toBe(false);
    expect(xmlByTag.get('UpdateVariable')?.defaultOpen).toBe(false);
    expect(
      segments.some((s) => s.kind === 'code' && s.lang === 'python' && s.lineCount === 2),
    ).toBe(true);

    const host = document.createElement('div');
    renderTavernMessageBody(document, host, sample);

    const contentDrawer = host.querySelector<HTMLDetailsElement>(
      'details[data-ark-xml-tag="content"]',
    );
    const planningDrawer = host.querySelector<HTMLDetailsElement>(
      'details[data-ark-xml-tag="konatan_planning~"]',
    );
    const thinkDrawer = host.querySelector<HTMLDetailsElement>('details[data-ark-xml-tag="think"]');
    const statusDrawer = host.querySelector<HTMLDetailsElement>(
      'details[data-ark-xml-tag="status"]',
    );
    const updateVarDrawer = host.querySelector<HTMLDetailsElement>(
      'details[data-ark-xml-tag="UpdateVariable"]',
    );
    const codeDrawer = host.querySelector<HTMLDetailsElement>('details.ark-sp-log-code-drawer');

    expect(contentDrawer?.open).toBe(true);
    expect(planningDrawer?.open).toBe(false);
    expect(thinkDrawer?.open).toBe(false);
    expect(statusDrawer?.open).toBe(false);
    expect(updateVarDrawer?.open).toBe(false);
    expect(codeDrawer?.open).toBe(false);
    expect(codeDrawer?.querySelector('summary')?.textContent).toContain('python · 2 行');

    // 代码块内部保持原样纯文本，绝不套用粗体/引号排版
    expect(codeDrawer?.querySelector('.ark-sp-log-bold')).toBeNull();
    expect(codeDrawer?.querySelector('.ark-sp-log-quote')).toBeNull();
    expect(codeDrawer?.querySelector('code')?.textContent).toContain('"**not_bold**"');

    // 展开的 <content> 内部轻量排版生效
    expect(contentDrawer?.querySelector('.ark-sp-log-h1')?.textContent).toBe('罗德岛舰桥');
    expect(contentDrawer?.querySelector('.ark-sp-log-quote')?.textContent).toContain(
      '监测站回传了异常源石读数',
    );
    expect(contentDrawer?.querySelector('.ark-sp-log-bold')?.textContent).toBe('异常源石读数');
    expect(contentDrawer?.querySelector('.ark-sp-log-italic')?.textContent).toBe('立刻行动');
    expect(contentDrawer?.querySelector('.ark-sp-log-blockquote')?.textContent).toContain(
      '2 * 3 数学星号不应误变斜体',
    );
    expect(contentDrawer?.querySelector('hr.ark-sp-log-hr')).not.toBeNull();
  });

  it('3. 严格防 XSS：<script> 与 <img onerror=...> 绝不构造危险 DOM 节点或执行脚本', () => {
    const xssPayload = [
      '普通正文包含 <img src=x onerror="window.__xss=1"> 与 <a href="javascript:alert(1)">链接</a>。',
      '<script>window.__xss_script = 1;</script>',
    ].join('\n');

    const host = document.createElement('div');
    renderTavernMessageBody(document, host, xssPayload);

    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('a')).toBeNull();
    expect(host.textContent).toContain('<img src=x onerror="window.__xss=1">');
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
    expect((window as unknown as { __xss_script?: number }).__xss_script).toBeUndefined();
  });

  it('4. 中文 XML 标签与置顶仅闭合 XML（如 prefill 省略开标签的 </konatan_planning~>）均正确归类折叠渲染', () => {
    const userMsg = [
      '以下是用户的本轮输入：',
      '<本轮用户输入>',
      '转到商队老板的视角，描写他摆脱溃兵后的反应。',
      '</本轮用户输入>',
      '<状态栏>',
      '地点：荒野商道',
      '</状态栏>',
    ].join('\n');

    const userSegs = parseTavernLogSegments(userMsg);
    const inputSeg = userSegs.find((s) => s.kind === 'xml' && s.tagName === '本轮用户输入');
    const statusSeg = userSegs.find((s) => s.kind === 'xml' && s.tagName === '状态栏');
    expect(inputSeg).toMatchObject({ kind: 'xml', tagName: '本轮用户输入', defaultOpen: true });
    expect(statusSeg).toMatchObject({ kind: 'xml', tagName: '状态栏', defaultOpen: false });

    const prefilledCotMsg = [
      '- 阶段四·大纲背景落地',
      '- 阶段五·台词重构',
      '</konatan_planning~>',
      '',
      '风雪压低了荒野上的篝火。',
    ].join('\n');

    const cotSegs = parseTavernLogSegments(prefilledCotMsg);
    expect(cotSegs[0]).toMatchObject({
      kind: 'xml',
      tagName: 'konatan_planning~',
      hint: 'probable_cot',
      defaultOpen: false,
    });
    expect(cotSegs[1]).toMatchObject({
      kind: 'prose',
    });
    expect(cotSegs[1]?.kind === 'prose' ? cotSegs[1].text.trim() : '').toBe(
      '风雪压低了荒野上的篝火。',
    );

    // 若闭合标签之前区间内存在其他 XML 标签，则不做置顶兜底误吞
    const mixedMsg = '<foo>内容</foo>正文</bar>';
    const mixedSegs = parseTavernLogSegments(mixedMsg);
    expect(mixedSegs[0]).toMatchObject({ kind: 'xml', tagName: 'foo' });
  });
});
