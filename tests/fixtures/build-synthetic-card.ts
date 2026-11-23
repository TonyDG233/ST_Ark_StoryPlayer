/**
 * 自造测试夹具（不使用、不读取 reference/ 下任何文件）。
 * `makeSyntheticCard()` 返回 V3 形态 `{spec, data}`；`makeTextChunks` 把它编码为 tEXt chunk。
 */

import type { PngTextChunk } from '../../src/core/card/types';

/** UTF-8 安全的 base64 编码（不依赖 Buffer，也避免 btoa 的 latin1 限制）。 */
export function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** V3 合成卡（含中文、folder 脚本、对象形态的 character_book.entries）。 */
export function makeSyntheticCard(): Record<string, unknown> {
  return {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: '合成干员',
      description: '用于单元测试的自造角色卡。',
      first_mes: '博士，测试开始。',
      alternate_greetings: ['备用开场一', '备用开场二', ''],
      creator_notes: '仅用于测试。',
      creator: 'fixture',
      character_version: '0.0.1',
      extensions: {
        world: '测试世界书',
        regex_scripts: [
          { id: 'regex-1', script_name: '去噪', find_regex: 'x', replace_string: 'y' },
        ],
        tavern_helper: {
          scripts: [
            {
              type: 'folder',
              name: '文件夹',
              scripts: [
                { id: 's1', name: '脚本一', content: 'console.log(1);', enabled: true },
                { id: 's2', name: '脚本二', content: '', enabled: false },
              ],
            },
            { id: 's3', name: '脚本三', content: 'console.log(3);' },
          ],
        },
      },
      character_book: {
        name: '测试世界书',
        entries: {
          '0': { keys: ['博士'], content: '玩家。', enabled: true, insertion_order: 10 },
          '1': { keys: ['罗德岛'], content: '组织。', enabled: false, insertion_order: 20 },
        },
      },
    },
  };
}

/** V2 合成卡（无 spec 字段）。 */
export function makeSyntheticCardV2(): Record<string, unknown> {
  const v3 = makeSyntheticCard();
  const data = v3.data;
  return { data };
}

/** 把任意卡对象编码成单个 tEXt chunk。 */
export function makeTextChunks(card: unknown, keyword: string): PngTextChunk[] {
  const json = JSON.stringify(card);
  return [{ keyword, text: encodeBase64Utf8(json) }];
}
