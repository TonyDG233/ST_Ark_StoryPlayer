/**
 * 合成酒馆消息正文：覆盖旁路正文解析所需的全部构造。
 * 全部为占位文本，不含官方剧情；可指定行尾以验证 CRLF 保真。
 */

export type TavernLineEnding = '\n' | '\r\n';

const TAVERN_TEXT_LINES: readonly string[] = [
  '开场旁白第一段。',
  '<thinking>内心推理 A</thinking>',
  '<!-- 注释片段 B -->',
  '<story speaker="角色A">故事轨道正文</story>',
  '<xuan mode="state">选项轨道正文</xuan>',
  '<状态>状态轨道正文</状态>',
  '<ark:annotations>{"slice":1,"op":"stage.set","payload":{}}</ark:annotations>',
  '```jsonl',
  '{"slice":2,"op":"stage.clear","payload":{}}',
  '```',
  '```ts',
  'const placeholder = 1;',
  '```',
  '中间旁白第二段。',
  '```',
  '未闭合围栏内容',
];

/** LF 版默认；传入 `\r\n` 得到等价 CRLF 版，用于逐字符还原断言。 */
export function makeTavernText(lineEnding: TavernLineEnding = '\n'): string {
  return TAVERN_TEXT_LINES.join(lineEnding);
}

export function makeTavernTextCrlf(): string {
  return makeTavernText('\r\n');
}

const FUZZ_TOKENS: readonly string[] = [
  '<thinking>',
  '</thinking>',
  '<thought>',
  '</thought>',
  '<!--',
  '-->',
  '```',
  '```jsonl',
  '\n',
  '\r\n',
  '<story>',
  '</story>',
  '<xuan>',
  '</xuan>',
  '<状态>',
  '</状态>',
  '<状态栏>',
  '</状态栏>',
  '<ark:annotations>',
  '</ark:annotations>',
  '中文旁白',
  '占位对白',
  'ab',
  ' ',
  '<',
  '>',
  '{',
  '}',
  '"',
  '🌙',
  '🚀Node',
];

const FUZZ_TOKEN_COUNT = FUZZ_TOKENS.length;

/** 固定种子 LCG：同一 n 永远得到相同文本，禁止 Math.random。 */
export function makeFuzzSeed(n: number): string {
  let state = (Math.trunc(n) * 2654435761 + 1013904223) >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };

  const tokenCount = 12 + (next() % 90);
  let text = '';
  for (let index = 0; index < tokenCount; index += 1) {
    const token = FUZZ_TOKENS[next() % FUZZ_TOKEN_COUNT];
    if (token !== undefined) {
      text += token;
    }
  }
  return text;
}

export { TAVERN_TEXT_LINES };
