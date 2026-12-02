// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ARK_EXTENSION_SETTINGS,
  normalizeExtensionSettings,
} from '../../src/adapters/st-host';
import {
  tryParseWorldbookPortraitMapFile,
  type WorldbookPortraitMapFile,
} from '../../src/core/data/catalogs';
import {
  buildCompactDirectorIndex,
  buildDirectorFloorPrompt,
} from '../../src/core/director/compact-index';
import {
  expandRuntimeCatalogPackage,
  type RuntimeCatalogPackage,
} from '../../src/core/director/runtime-catalog';
import { runTool } from '../../src/core/director/tools';
import { resolveWorldbookPortraitContext } from '../../src/core/director/worldbook-matcher';
import { createAvgSkin } from '../../src/ui/skin/skin';

function makeSampleMap(): WorldbookPortraitMapFile {
  return {
    schemaVersion: 1,
    versions: ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5'],
    controlledFormTags: ['常规', '异格', '升变', '幼年', '早年', '异态'],
    uidReuseGuards: [
      {
        uid: 465,
        entryId: 'wb:465',
        nonCharVersions: ['v0.1'],
        charVersions: ['v0.2', 'v0.3', 'v0.4', 'v0.5'],
        expectedPrefix: '[角色]',
        note: 'v0.1 非角色条目防误撞',
      },
      {
        uid: 839,
        entryId: 'wb:839',
        nonCharVersions: ['v0.1'],
        charVersions: ['v0.2', 'v0.3', 'v0.4', 'v0.5'],
        expectedPrefix: '[角色]',
        note: 'v0.1 非角色条目防误撞',
      },
    ],
    stats: {
      totalEntries: 4,
      exactMatched: 4,
      fallbackOnly: 0,
      unmatched: 0,
      lowConfidenceCount: 0,
    },
    entries: [
      {
        id: 'wb:286',
        entityId: 'char_502_nblade',
        packId: 'avg_1029_Yato2_1',
        fallbackPackId: null,
        formTag: '异格',
        formDetail: '异格',
        familyName: '夜刀',
        coreName: '麒麟R夜刀',
        prefix: '[联动角色]',
        versions: ['v0.1', 'v0.5'],
        uidsByVersion: { 'v0.1': [286], 'v0.5': [286] },
        uids: [286],
        comments: ['[联动角色]:麒麟R夜刀(异格,与本格选一开)'],
        matchStatus: 'exact',
        matchReason: 'exact_online_only_alter_pack',
        confidence: 0.98,
        reviewStatus: 'auto',
      },
      {
        id: 'wb:285',
        entityId: 'char_502_nblade',
        packId: 'avg_502_nblade_1',
        fallbackPackId: null,
        formTag: '常规',
        formDetail: null,
        familyName: '夜刀',
        coreName: '夜刀',
        prefix: '[角色]',
        versions: ['v0.1', 'v0.5'],
        uidsByVersion: { 'v0.1': [285], 'v0.5': [285] },
        uids: [285],
        comments: ['[角色]:夜刀(与异格选一开)'],
        matchStatus: 'exact',
        matchReason: 'exact',
        confidence: 0.98,
        reviewStatus: 'auto',
      },
      {
        id: 'wb:465',
        entityId: 'char_450_necras',
        packId: 'avg_npc_722_1',
        fallbackPackId: null,
        formTag: '异态',
        formDetail: '领袖',
        familyName: '死芒',
        coreName: '爱布拉娜',
        prefix: '[角色]',
        versions: ['v0.2', 'v0.5'],
        uidsByVersion: { 'v0.2': [465], 'v0.5': [465] },
        uids: [465],
        comments: ['[角色]:爱布拉娜(领袖,与本格选一开)'],
        matchStatus: 'exact',
        matchReason: 'human_verified',
        confidence: 0.98,
        reviewStatus: 'verified',
      },
      {
        id: 'wb:466',
        entityId: 'char_450_necras',
        packId: 'avg_450_necras_1',
        fallbackPackId: null,
        formTag: '常规',
        formDetail: null,
        familyName: '死芒',
        coreName: '死芒',
        prefix: '[角色]',
        versions: ['v0.2', 'v0.5'],
        uidsByVersion: { 'v0.2': [466], 'v0.5': [466] },
        uids: [466],
        comments: ['[角色]:死芒(与领袖选一开)'],
        matchStatus: 'exact',
        matchReason: 'exact',
        confidence: 0.98,
        reviewStatus: 'verified',
      },
      {
        id: 'wb:839',
        entityId: 'char_1020_reed2',
        packId: 'avg_1020_reed2_1',
        fallbackPackId: null,
        formTag: '异格',
        formDetail: '焰影',
        familyName: '苇草',
        coreName: '焰影苇草',
        prefix: '[角色]',
        versions: ['v0.2', 'v0.5'],
        uidsByVersion: { 'v0.2': [839], 'v0.5': [839] },
        uids: [839],
        comments: ['[角色]:焰影苇草(与本格选一开)'],
        matchStatus: 'exact',
        matchReason: 'exact',
        confidence: 0.98,
        reviewStatus: 'verified',
      },
      {
        id: 'wb:901',
        entityId: 'char_4088_hodrer',
        packId: 'avg_4088_hodrer_1',
        fallbackPackId: null,
        formTag: '常规',
        formDetail: null,
        familyName: '赫德雷',
        coreName: '赫德雷',
        prefix: '[角色]',
        versions: ['v0.5'],
        uidsByVersion: { 'v0.5': [901] },
        uids: [901],
        comments: ['[角色]:赫德雷'],
        matchStatus: 'exact',
        matchReason: 'exact',
        confidence: 0.98,
        reviewStatus: 'auto',
      },
    ],
  };
}

describe('Wave 6C-1B: §18 世界书三模立绘映射、uidReuseGuards 防误撞与三阶段覆盖率自检 UI', () => {
  it('1. 真实 data/generated/worldbook_portrait_map.json 完整通过 Schema 解析（813 条 + 465/839 护栏）', () => {
    const raw = JSON.parse(
      readFileSync(
        path.resolve(process.cwd(), 'data', 'generated', 'worldbook_portrait_map.json'),
        'utf8',
      ),
    );
    const parsed = tryParseWorldbookPortraitMapFile(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.entries.length).toBe(813);
    expect(parsed?.uidReuseGuards.map((g) => g.uid).sort((a, b) => a - b)).toEqual([465, 839]);
  });

  it('2. uidReuseGuards 严格阻断 v0.1 非角色 uid=465/839 跨类误撞，仅放行安全角色条目', () => {
    const map = makeSampleMap();
    const blocked = resolveWorldbookPortraitContext({
      map,
      mode: 'lock',
      activeEntries: [
        { uid: 465, comment: '[设定]:泰拉经济体系', disable: false, worldVersion: 'v0.1' },
        { uid: 839, comment: 'ACU-ReadableDataTable', disable: false, worldVersion: 'v0.1' },
        { uid: 465, comment: '', disable: false }, // 无 comment 且无安全版本号时默认防御拦截
      ],
    });
    expect(blocked.matchedForms).toHaveLength(0);
    expect(blocked.guardedSkips).toBe(3);
    expect(Object.keys(blocked.locks)).toHaveLength(0);

    // 具备正确 [角色] 前缀的 uid=465 正常放行
    const allowed = resolveWorldbookPortraitContext({
      map,
      mode: 'lock',
      activeEntries: [{ uid: 465, comment: '[角色]:爱布拉娜自定义备注', disable: false }],
    });
    expect(allowed.matchedForms).toHaveLength(1);
    expect(allowed.matchedForms[0]?.packId).toBe('avg_npc_722_1');
    expect(allowed.locks.死芒).toEqual({ mode: 'bind', packId: 'avg_npc_722_1' });
  });

  it('3. annotate / lock / off 三模式行为与多形态并存自动降级 + search_characters 软标注不删形态', () => {
    const map = makeSampleMap();

    // annotate（默认）：只输出软标注与 search_characters 标记，绝不产出硬锁
    const annotated = resolveWorldbookPortraitContext({
      map,
      mode: 'annotate',
      activeEntries: [{ uid: 9999, comment: '[联动角色]:麒麟R夜刀（与本格互斥）', disable: false }],
    });
    expect(annotated.matchedForms[0]?.matchedBy).toBe('normalized_name');
    expect(annotated.locks).toEqual({});
    expect(annotated.activePackLabels.avg_1029_Yato2_1).toContain('当前默认形态');
    expect(annotated.promptLines[0]).toContain('avg_1029_Yato2_1');
    expect(annotated.promptLines[0]).toContain('请积极切换对应立绘包');

    // 交集过滤：世界书映射表本身仅有单一条目（赫德雷）时，不输出默认标注与硬锁，避免束缚模型切换多形态立绘
    const singleEntryOnly = resolveWorldbookPortraitContext({
      map,
      mode: 'lock',
      activeEntries: [{ uid: 901, comment: '[角色]:赫德雷', disable: false }],
    });
    expect(singleEntryOnly.matchedForms).toHaveLength(1);
    expect(singleEntryOnly.activePackLabels).toEqual({});
    expect(singleEntryOnly.promptLines).toEqual([]);
    expect(singleEntryOnly.locks).toEqual({});

    // lock 模式下同一实体同时开启常规+异格 -> 自动降级为多形态并存提示，不强锁单包
    const multiForm = resolveWorldbookPortraitContext({
      map,
      mode: 'lock',
      activeEntries: [
        { uid: 285, comment: '[角色]:夜刀(与异格选一开)', disable: false },
        { uid: 286, comment: '[联动角色]:麒麟R夜刀(异格,与本格选一开)', disable: false },
      ],
    });
    expect(multiForm.multiFormEntities).toContain('char_502_nblade');
    expect(multiForm.locks).toEqual({});
    expect(multiForm.promptLines[0]).toContain('多形态并存');

    // off 模式完全静默
    const offRes = resolveWorldbookPortraitContext({
      map,
      mode: 'off',
      activeEntries: [
        { uid: 286, comment: '[联动角色]:麒麟R夜刀(异格,与本格选一开)', disable: false },
      ],
    });
    expect(offRes.matchedForms).toHaveLength(0);
    expect(offRes.promptLines).toEqual([]);

    // search_characters 软标注保留全部形态不删除
    const pkg: RuntimeCatalogPackage = {
      schemaVersion: 1,
      version: '0.1.0-test',
      layoutScaleK: 0.72,
      onlineRules: {
        portraitTemplate: 'https://example.test/{pack}/{name}.png',
        backgroundTemplate: 'https://example.test/bg/{id}.png',
        bgmTemplate: 'https://example.test/bgm/{resource}.mp3',
        sfxTemplate: 'https://example.test/sfx/{resource}.mp3',
      },
      characters: [
        {
          id: 'avg_502_nblade_1',
          entityId: 'char_502_nblade',
          name: '夜刀',
          role: 'operator',
          state: '常规',
          freq: 20,
        },
        {
          id: 'avg_1029_Yato2_1',
          entityId: 'char_502_nblade',
          name: '夜刀',
          aliases: ['麒麟R夜刀'],
          role: 'alter',
          state: '异格',
          freq: 15,
        },
      ],
      portraits: {},
      backgrounds: [{ id: 'bg_rhodesroom', freq: 10 }],
      bgms: [{ k: 'tech', freq: 10 }],
    };
    const expanded = expandRuntimeCatalogPackage(pkg);
    const searchRes = runTool(
      'search_characters',
      { query: '夜刀' },
      {
        index: expanded.bundle.index,
        context: { history: [], memory: [] },
        worldbookPackLabels: annotated.activePackLabels,
      },
    );
    expect(searchRes.ok).toBe(true);
    if (searchRes.ok) {
      const hits = searchRes.result as string[];
      expect(hits).toHaveLength(2);
      expect(hits.find((h) => h.startsWith('avg_1029_Yato2_1'))).toContain('[当前默认形态');
      expect(hits.find((h) => h.startsWith('avg_502_nblade_1'))).toBeDefined();
    }

    // buildDirectorFloorPrompt 软标注注入
    const prompt = buildDirectorFloorPrompt({
      compactIndex: buildCompactDirectorIndex(expanded.bundle, 'tiered'),
      prose: '夜刀点点头。',
      worldbookContext: annotated,
    });
    expect(prompt.user).toContain('[角色当前默认形态]');
    expect(prompt.user).toContain('avg_1029_Yato2_1');
  });

  it('4. 扩展设置默认 worldbookPortraitMode=annotate，设置抽屉联动控件与三阶段覆盖表正确渲染', async () => {
    expect(DEFAULT_ARK_EXTENSION_SETTINGS.worldbookPortraitMode).toBe('annotate');
    expect(
      normalizeExtensionSettings({ worldbookPortraitMode: 'lock' }).worldbookPortraitMode,
    ).toBe('lock');
    expect(normalizeExtensionSettings({ worldbookPortraitMode: 'off' }).worldbookPortraitMode).toBe(
      'off',
    );
    expect(
      normalizeExtensionSettings({ worldbookPortraitMode: 'invalid' }).worldbookPortraitMode,
    ).toBe('annotate');

    const onExtChange = vi.fn();
    const skin = createAvgSkin({
      doc: document,
      onPrev: () => {},
      onAuto: () => {},
      onSkip: () => {},
      onToggle: () => {},
      extensionSettings: {
        apiBase: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        apiKey: '',
        indexMode: 'tiered',
        maxToolTurns: 3,
        prtsOnlineAssets: true,
        bindUserMacro: true,
        worldbookPortraitMode: 'annotate',
      },
      onExtensionSettingsChange: onExtChange,
      onGetDiagnostics: () => ({
        environment: [{ label: '宿主', value: 'test' }],
        catalogs: [{ label: '角色', value: '919' }],
        assetCoverage: {
          schemaVersion: 1,
          domains: [
            {
              id: 'backgrounds',
              label: '场景背景',
              total: 1081,
              untagged: 0,
              agentTagged: 1081,
              verified: 0,
              semanticCoveragePct: 100,
              verifiedPct: 0,
            },
            {
              id: 'worldbookMap',
              label: '世界书映射',
              total: 813,
              untagged: 52,
              agentTagged: 736,
              verified: 25,
              semanticCoveragePct: 93.6,
              verifiedPct: 3.1,
            },
          ],
        },
        director: [],
        logs: [],
        reportText: 'ok',
      }),
    });
    document.body.appendChild(skin.element);

    // 点击设置抽屉中的「直接锁定」按钮 -> 回调 worldbookPortraitMode: 'lock'
    const lockBtn = Array.from(skin.element.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === '直接锁定',
    );
    expect(lockBtn).toBeDefined();
    lockBtn?.click();
    expect(onExtChange).toHaveBeenCalledWith(
      expect.objectContaining({ worldbookPortraitMode: 'lock' }),
    );

    // 打开设置并切到诊断 Tab，核对三阶段自检表渲染
    skin.setOverlay('settings');
    await Promise.resolve();
    await Promise.resolve();
    const covRows = skin.element.querySelectorAll('.ark-sp-cov-table tbody tr');
    expect(covRows).toHaveLength(2);
    expect(skin.element.querySelector('.ark-sp-cov-table')?.textContent).toContain(
      '世界书映射(813)',
    );
    expect(skin.element.querySelector('.ark-sp-cov-table')?.textContent).toContain('93.6%');

    skin.dispose();
  });
});
