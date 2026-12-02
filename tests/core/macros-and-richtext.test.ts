import { describe, expect, it } from 'vitest';
import { createCatalogAssetResolver } from '../../src/adapters/catalog-asset-resolver';
import { compileFromDsl } from '../../src/core/compile/from-dsl';
import { stageAt } from '../../src/core/stage/stage-at';
import { parseAvgDsl, stripPrtsWikitextWrapper } from '../../src/core/story/parse-story';
import { expandStoryMacros } from '../../src/core/text/macros';
import {
  paginateRichText,
  parseRichText,
  sliceRichRuns,
  unescapeStoryText,
} from '../../src/core/text/rich-text';

describe('文本宏替换（方舟原生 + 酒馆宏）', () => {
  it('默认将 {@nickname}/{@Nickname} 展开为博士，{@nbs} 展开为不换行空格', () => {
    expect(expandStoryMacros('Dr.{@nickname}，欢迎{@nbs}回来。')).toBe('Dr.博士，欢迎\u00a0回来。');
    expect(expandStoryMacros('Dr.{@Nickname}')).toBe('Dr.博士');
  });

  it('同时支持 {{user}} / {{char}} 与自定义宏表，未知宏保持原样', () => {
    const out = expandStoryMacros(
      '{{char}} 对 Dr.{@nickname}（{{user}}）汇报：{@codename} / {{base}} / {{unknown}}',
      {
        nickname: '罗德岛指挥官',
        char: '凯尔希',
        custom: { codename: 'PRTS-01', base: '本舰' },
      },
    );
    expect(out).toBe('凯尔希 对 Dr.罗德岛指挥官（罗德岛指挥官）汇报：PRTS-01 / 本舰 / {{unknown}}');
  });
});

describe('Unity XML 富文本解析、安全切片与可见长度分页', () => {
  it('反转义字面 \\n / \\t / \\" 为真实字符', () => {
    expect(unescapeStoryText('第一行\\n\\n第二行\\t缩进')).toBe('第一行\n\n第二行\t缩进');
  });

  it('正确解析嵌套 <color> / <i> / <b> / <size> 并容错未闭合与孤立闭标签', () => {
    const parsed = parseRichText(
      '普通<color=#d41f1f>红字<i>斜红</i></color><b>粗体</b><size=30><color=cyan>大青</color></size></color><color=#ffcf28>未闭',
    );
    expect(parsed.plainText).toBe('普通红字斜红粗体大青未闭');
    expect(parsed.plainText).not.toContain('<');
    expect(parsed.runs.find((r) => r.text === '斜红')).toEqual({
      text: '斜红',
      color: '#d41f1f',
      bold: false,
      italic: true,
      size: null,
    });
    expect(parsed.runs.find((r) => r.text === '大青')).toEqual({
      text: '大青',
      color: '#00ffff',
      bold: false,
      italic: false,
      size: 30,
    });
    expect(parsed.runs.find((r) => r.text === '未闭')?.color).toBe('#ffcf28');
  });

  it('打字机前缀切片永不暴露 XML 标签，分页严格按可见长度计算', () => {
    const raw = '前半段<color=#d41f1f>绯红关键字</color>后半段。第二句继续<i>斜体展示</i>完毕。';
    const parsed = parseRichText(raw);
    for (let k = 0; k <= parsed.chars.length; k += 1) {
      const runs = sliceRichRuns(parsed.chars, 0, k);
      const joined = runs.map((r) => r.text).join('');
      expect(joined).not.toContain('<color');
      expect(joined).not.toContain('</color');
      expect(joined.length).toBe(k);
    }

    // 原始带标签长度 > 50，但纯可见长度仅 25；maxChars=26 必须 1 页装下，不能因 XML 源码长度被误分页！
    const pages = paginateRichText(raw, { maxChars: 26 });
    expect(pages).toHaveLength(1);
    expect(pages[0]?.text).toBe(parsed.plainText);
    expect(pages[0]?.runs.some((r) => r.color === '#d41f1f')).toBe(true);
  });

  it('markdownEmphasis 仅在显式开启时渲染 **粗体**/*斜体*/***粗斜体***，默认关闭以保官剧 DSL 零干预，且不误伤孤立 * 与算式', () => {
    const sample = '她*轻声*说道：“**立刻**撤离！***警报*** 2 * 3 = 6，孤立*保留。”';

    // 默认（官剧 DSL）保持原样，不剥离 *
    const dslDefault = parseRichText(sample);
    expect(dslDefault.plainText).toBe(sample);
    expect(dslDefault.runs.every((r) => !r.bold && !r.italic)).toBe(true);

    // 旁路标注开启 markdownEmphasis 后，成对标记正确转为 bold/italic，算式与孤立 * 原样保留
    const mdParsed = parseRichText(sample, { markdownEmphasis: true });
    expect(mdParsed.plainText).toBe('她轻声说道：“立刻撤离！警报 2 * 3 = 6，孤立*保留。”');
    expect(mdParsed.runs.find((r) => r.text === '轻声')).toMatchObject({
      italic: true,
      bold: false,
    });
    expect(mdParsed.runs.find((r) => r.text === '立刻')).toMatchObject({
      bold: true,
      italic: false,
    });
    expect(mdParsed.runs.find((r) => r.text === '警报')).toMatchObject({
      bold: true,
      italic: true,
    });
  });
});

describe('PRTS Wikitext 外壳剥离、Sticker 追加与 VerticalBg 拼图编译折叠', () => {
  it('自动剥离 {{剧情模拟器|...|文本数据=...}} 外壳', () => {
    const wiki = [
      '{{剧情模拟器|标题=测试章|文本数据=',
      '[Background(image="bg_rhodesroom")]',
      '[name="阿米娅"]你好，Dr.{@nickname}。',
      '}}',
    ].join('\n');
    const stripped = stripPrtsWikitextWrapper(wiki);
    expect(stripped).not.toContain('{{剧情模拟器');
    expect(stripped.trim().endsWith('}}')).toBe(false);
    const compiled = compileFromDsl(wiki);
    expect(compiled.script.ops).toHaveLength(2);
    expect(compiled.script.ops[1]).toEqual({
      op: 'text.say',
      speaker: '阿米娅',
      text: '你好，Dr.{@nickname}。',
    });
  });

  it('Sticker 带等号空白、\\n\\n 与 multi=true 时在 stageAt 中追加文本并继承坐标样式', () => {
    const dsl = [
      '[Sticker(id="st1", multi = true, text="第一行，", x=300, y=230, alignment="center", size=24, width=700, block = true)]',
      '[Sticker(id="st1", multi = true, text="\\n\\n第二行。", block = true)]',
    ].join('\n');
    const parsed = parseAvgDsl(dsl);
    expect(parsed.commands[0]?.args.multi).toBe(true);
    expect(parsed.commands[0]?.args.block).toBe(true);
    expect(parsed.commands[1]?.args.text).toBe('\n\n第二行。');

    const compiled = compileFromDsl(dsl);
    const state = stageAt(compiled.script.ops, compiled.script.ops.length - 1);
    expect(state.stickers?.st1).toEqual({
      text: '第一行，\n\n第二行。',
      x: 300,
      y: 230,
      width: 700,
      size: 24,
      alignment: 'center',
    });
  });

  it('verticalbg / largebg / gridbg 保留 layout、solidWidths、solidHeights 与 tween 缩放状态', () => {
    const dsl = [
      '[verticalbg(imagegroup="66_i18_4/66_i18_3/66_i18_2/66_i18_1", solidwidth=1280, solidheight="720/720/720/720", y=1200)]',
      '[largebgtween(duration = 50, yFrom = 1200, yTo = 0, xScaleFrom = 1, xScaleTo = 1.1, block = false)]',
      '[Focusout(type="bg", from=0, to=0.8, duration=0.5)]',
    ].join('\n');
    const compiled = compileFromDsl(dsl);
    const state = stageAt(compiled.script.ops, compiled.script.ops.length - 1);
    expect(state.largeBg).toEqual({
      images: ['66_i18_4', '66_i18_3', '66_i18_2', '66_i18_1'],
      layout: 'vertical',
      solidWidths: [1280],
      solidHeights: [720, 720, 720, 720],
      x: 0,
      y: 0,
      xScale: 1.1,
      yScale: 1,
    });
    expect(state.camera.focusout?.bg).toBe(0.8);
  });
});

describe('CatalogAssetResolver 本地优先与 PRTS Wiki 线上回退', () => {
  it('本地返回 null 时自动按 catalog online / onlineRules 解析 PRTS URL', () => {
    const resolver = createCatalogAssetResolver({
      localOverride: {
        resolve: (id, kind) =>
          kind === 'background' && id === 'local_bg' ? '/local/bg.png' : null,
      },
      storyVariables: {
        m_sys_act1mainss_intro: 'Sound_Beta_2/Music/act1mainss/m_sys_act1mainss_intro',
        m_sys_act1mainss_loop: 'Sound_Beta_2/Music/act1mainss/m_sys_act1mainss_loop',
      },
    });
    expect(resolver.resolve('local_bg', 'background')).toBe('/local/bg.png');
    expect(resolver.resolve('60_g1_rhodescorridor_bc', 'background')).toBe(
      'https://torappu.prts.wiki/assets/avg/background/60_g1_rhodescorridor_bc.png',
    );
    expect(resolver.resolve('49_i22', 'cg')).toBe(
      'https://torappu.prts.wiki/assets/avg/images/49_i22.png',
    );
    expect(resolver.resolve('$m_sys_act1mainss_intro', 'bgm')).toBe(
      'https://torappu.prts.wiki/assets/audio/music/act1mainss/m_sys_act1mainss_intro.mp3',
    );
  });

  it('修复 PRTS 立绘目录大小写敏感（char_259_Jessica_1 / avg_502_Yato_1 / char_264_Mountain_1 / npc_2004_Alty）', () => {
    const resolver = createCatalogAssetResolver({
      portraitLayouts: {
        schemaVersion: 2,
        layoutScaleK: 0.72,
        portraits: {
          char_259_jessica_1: {
            bodySprite: 'char_259_Jessica_1',
            geometrySource: 'prts-pos-size',
            onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/char_259_jessica_1/',
            sprites: [
              {
                name: 'char_259_Jessica_6',
                onlineName: 'char_259_Jessica_6',
                alias: 'move',
                availability: 'local+online',
              },
            ],
          },
          avg_502_yato_1: {
            bodySprite: 'avg_502_Yato_1$1',
            geometrySource: 'prts-pos-size',
            onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/avg_502_yato_1/',
            sprites: [
              {
                name: 'avg_502_Yato_1$1',
                onlineName: 'avg_502_Yato_1%241',
                alias: '',
                availability: 'local+online',
              },
            ],
          },
          char_264_mountain_1: {
            bodySprite: 'char_264_Mountain_1#1',
            geometrySource: 'prts-pos-size',
            onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/char_264_mountain_1/',
            sprites: [
              {
                name: 'char_264_Mountain_1#1',
                onlineName: 'char_264_Mountain_1#1',
                alias: '',
                availability: 'local+online',
              },
            ],
          },
          npc_2004_alty: {
            bodySprite: 'npc_2004_Alty_1',
            geometrySource: 'prts-pos-size',
            onlineBase: 'https://torappu.prts.wiki/assets/avg/characters/npc_2004_alty/',
            sprites: [
              {
                name: 'npc_2004_Alty_1',
                onlineName: 'npc_2004_Alty_1',
                alias: '',
                availability: 'local+online',
              },
            ],
          },
        },
        sourceVersion: { charactersDirCount: 4, hubsSha256: 'test' },
      },
    });

    expect(resolver.resolve('char_259_jessica_1/char_259_Jessica_6', 'portrait')).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/char_259_Jessica_1/char_259_Jessica_6.png',
    );
    expect(resolver.resolve('avg_502_yato_1/avg_502_Yato_1$1', 'portrait')).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/avg_502_Yato_1/avg_502_Yato_1%241.png',
    );
    expect(resolver.resolve('char_264_mountain_1/char_264_Mountain_1#1', 'portrait')).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/char_264_Mountain_1/char_264_Mountain_1%231.png',
    );
    expect(resolver.resolve('npc_2004_alty/npc_2004_Alty_1', 'portrait')).toBe(
      'https://torappu.prts.wiki/assets/avg/characters/npc_2004_Alty/npc_2004_Alty_1.png',
    );
  });
});
