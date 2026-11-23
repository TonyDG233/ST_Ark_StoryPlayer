/**
 * 角色卡纯逻辑层的公共类型。
 * 本文件不依赖 DOM / ST API / Node API。
 */

/** PNG `tEXt` chunk 的解码结果（keyword + 文本值）。 */
export interface PngTextChunk {
  readonly keyword: string;
  readonly text: string;
}

/** 已解码的角色卡：原始 JSON + 命中的 keyword + 全部 tEXt chunk + 警告。 */
export interface DecodedCard {
  readonly raw: unknown;
  readonly chunks: readonly PngTextChunk[];
  /** 实际命中的 tEXt keyword（大小写不敏感，通常为 `ccv3` 或 `chara`）。 */
  readonly keyword: string;
  readonly warnings: readonly string[];
}

/** 世界书条目（宽松结构，保留未知字段）。 */
export interface NormalizedWorldbookEntry {
  readonly keys: readonly string[];
  readonly content: string;
  readonly enabled: boolean;
  readonly insertionOrder: number | null;
  readonly raw: Record<string, unknown>;
}

/** 世界书（`character_book`）的归一化结果。 */
export interface NormalizedCharacterBook {
  readonly name: string | null;
  readonly entries: readonly NormalizedWorldbookEntry[];
  readonly raw: Record<string, unknown>;
}

/** 酒馆助手脚本（已展平 folder）。 */
export interface NormalizedHelperScript {
  readonly id: string | null;
  readonly name: string | null;
  readonly content: string;
  readonly enabled: boolean;
}

/** 正则脚本（`extensions.regex_scripts[]`）。 */
export interface NormalizedRegexScript {
  readonly id: string | null;
  readonly scriptName: string | null;
  readonly raw: Record<string, unknown>;
}

/** 归一化后的角色卡：所有字段均保证存在且类型安全（坏卡给空值，绝不抛异常）。 */
export interface NormalizedCard {
  readonly name: string;
  readonly description: string;
  readonly firstMessage: string;
  readonly alternateGreetings: readonly string[];
  readonly creatorNotes: string;
  readonly creator: string;
  readonly characterVersion: string;
  readonly worldbookName: string | null;
  readonly regexScripts: readonly NormalizedRegexScript[];
  readonly helperScripts: readonly NormalizedHelperScript[];
  readonly characterBook: NormalizedCharacterBook | null;
  readonly raw: unknown;
}
