/**
 * 导演层领域类型：只描述内存索引与只读上下文快照。
 * 本目录不得出现 DOM / 宿主扩展 / Node API；索引由 `src/app` 装配期构建后传入。
 */

export interface CharacterEntry {
  id: string;
  name: string;
  form?: string;
  aliases: string[];
  emotions: string[];
  specialTags?: string[];
  visualEffect?: string;
}

export interface GenericNpcEntry {
  packId: string;
  region: string;
  role: string;
  gender: 'male' | 'female' | 'unknown';
  ageGroup: 'child' | 'youth' | 'adult' | 'elder' | 'unknown';
  visualBrief: string;
  keywords: string[];
}

export interface BackgroundEntry {
  id: string;
  label?: string;
  region?: string;
  indoor?: boolean;
  timeOfDay?: 'day' | 'night' | 'dusk' | 'dawn';
  keywords: string[];
}

export interface BgmEntry {
  key: string;
  mood: string[];
  region?: string;
  intensity?: 1 | 2 | 3;
  titleZh?: string;
  scenes?: string[];
  keywords?: string[];
  summary?: string;
  contrastUse?: string;
}

export interface CgEntry {
  id: string;
  keywords: string[];
  characters: string[];
}

export interface DirectorIndex {
  characters: CharacterEntry[];
  genericNpcs?: GenericNpcEntry[];
  backgrounds: BackgroundEntry[];
  bgms: BgmEntry[];
  cgs: CgEntry[];
}

/** 只读脱敏文本，禁止放入任何宿主正文。 */
export interface DirectorContextSnapshot {
  history: string[];
  memory: string[];
}

/** 工具循环硬上限：第 2 轮起不再传 tools。 */
export const MAX_TOOL_TURNS = 2;

export type ToolName =
  | 'search_characters'
  | 'search_generic_npcs'
  | 'search_backgrounds'
  | 'search_bgm'
  | 'search_cg'
  | 'query_context';
