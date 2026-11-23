import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { normalizeCard } from '../src/core/card/normalize-card';
import { bootstrap, VERSION } from '../src/index';
import { ARK_PLAYER_ROOT_ID } from '../src/types/domain';
import { mountStage } from '../src/ui/mount';

describe('smoke', () => {
  it('VERSION 形如 semver', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('ARK_PLAYER_ROOT_ID 常量稳定', () => {
    expect(ARK_PLAYER_ROOT_ID).toBe('ark-story-player-root');
  });

  it('normalizeCard 能吃最小卡', () => {
    const card = normalizeCard({ name: '最小卡', first_mes: '你好', alternate_greetings: [] });

    expect(card.name).toBe('最小卡');
    expect(card.firstMessage).toBe('你好');
    expect(card.alternateGreetings).toEqual([]);
    expect(card.helperScripts).toEqual([]);
  });
});

describe('mountStage (happy-dom)', () => {
  it('创建 #ark-story-player-root，重复调用复用同一节点', () => {
    const window = new Window();
    const doc = window.document as unknown as Document;

    const root = mountStage(doc, VERSION);
    expect(root.id).toBe(ARK_PLAYER_ROOT_ID);
    expect(root.className).toBe('ark-player');
    expect(root.hidden).toBe(true);
    expect(root.dataset.arkVersion).toBe(VERSION);

    const again = mountStage(doc);
    expect(again).toBe(root);
    expect(doc.querySelectorAll(`#${ARK_PLAYER_ROOT_ID}`)).toHaveLength(1);

    expect(bootstrap(doc)).toBe(root);
  });
});
