/**
 * 导演层合成夹具：占位角色 / 场景 / 音乐 / CG 与只读上下文快照。
 * 全部为代码生成数据，不含任何官方设定或剧情原文；可重复生成、逐字段一致。
 */

import type {
  BackgroundEntry,
  BgmEntry,
  CgEntry,
  CharacterEntry,
  DirectorContextSnapshot,
  DirectorIndex,
} from '../../../src/core/director/types';

const SYNTHETIC_CHARACTERS: readonly CharacterEntry[] = [
  {
    id: 'char-a',
    name: '阿尔法',
    form: '近卫',
    aliases: ['Alpha', 'A'],
    emotions: ['normal', 'smile'],
  },
  {
    id: 'char-b',
    name: '贝塔',
    form: '术师',
    aliases: ['Beta', 'B'],
    emotions: ['normal'],
  },
  { id: 'char-c', name: '伽马', aliases: ['Gamma', 'C'], emotions: [] },
  {
    id: 'char-d',
    name: '德尔塔',
    form: '重装',
    aliases: ['Alpha', 'D'],
    emotions: ['angry'],
  },
  {
    id: 'char-e',
    name: '艾普西龙',
    aliases: ['Epsilon', 'E'],
    emotions: ['normal'],
  },
  { id: 'char-f', name: '泽塔', aliases: ['Zeta', 'Z'], emotions: ['calm'] },
];

const SYNTHETIC_BACKGROUNDS: readonly BackgroundEntry[] = [
  {
    id: 'bg-city-day',
    region: '城邦',
    indoor: false,
    timeOfDay: 'day',
    keywords: ['街道', '广场'],
  },
  {
    id: 'bg-city-night',
    region: '城邦',
    indoor: false,
    timeOfDay: 'night',
    keywords: ['街道', '灯'],
  },
  {
    id: 'bg-room',
    region: '城邦',
    indoor: true,
    timeOfDay: 'night',
    keywords: ['房间', '桌'],
  },
  {
    id: 'bg-forest',
    region: '森林',
    indoor: false,
    timeOfDay: 'day',
    keywords: ['树'],
  },
  { id: 'bg-black', indoor: false, keywords: ['黑'] },
  { id: 'bg-blacktop', indoor: false, keywords: ['黑'] },
];

const SYNTHETIC_BGMS: readonly BgmEntry[] = [
  { key: 'bgm-city', mood: ['calm', 'daily'], region: '城邦', intensity: 1 },
  { key: 'bgm-battle', mood: ['battle', 'tense'], region: '城邦', intensity: 3 },
  { key: 'bgm-forest', mood: ['calm'], region: '森林', intensity: 2 },
  { key: 'bgm-sad', mood: ['sad'], intensity: 2 },
];

const SYNTHETIC_CGS: readonly CgEntry[] = [
  {
    id: 'cg-dawn',
    keywords: ['黎明', '广场'],
    characters: ['char-a', 'char-b'],
  },
  { id: 'cg-dawn-solo', keywords: ['黎明'], characters: ['char-a'] },
  { id: 'cg-night', keywords: ['夜晚'], characters: ['char-b'] },
  { id: 'cg-alone', keywords: [], characters: ['char-a'] },
];

const SYNTHETIC_HISTORY: readonly string[] = [
  '合成历史：阿尔法出场。',
  '合成历史：贝塔离开。',
  '合成历史：无关占位行。',
];

const SYNTHETIC_MEMORY: readonly string[] = ['合成记忆：伽马。', '合成记忆：无关占位行。'];

export function makeDirectorIndex(overrides: Partial<DirectorIndex> = {}): DirectorIndex {
  return {
    characters: overrides.characters ?? [...SYNTHETIC_CHARACTERS],
    backgrounds: overrides.backgrounds ?? [...SYNTHETIC_BACKGROUNDS],
    bgms: overrides.bgms ?? [...SYNTHETIC_BGMS],
    cgs: overrides.cgs ?? [...SYNTHETIC_CGS],
    ...(overrides.genericNpcs === undefined ? {} : { genericNpcs: overrides.genericNpcs }),
    ...(overrides.sfx === undefined ? {} : { sfx: overrides.sfx }),
  };
}

export function makeDirectorContext(
  overrides: Partial<DirectorContextSnapshot> = {},
): DirectorContextSnapshot {
  return {
    history: overrides.history ?? [...SYNTHETIC_HISTORY],
    memory: overrides.memory ?? [...SYNTHETIC_MEMORY],
  };
}
