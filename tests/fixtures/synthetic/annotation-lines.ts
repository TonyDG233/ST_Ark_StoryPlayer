/**
 * 合成容错 JSONL：外层围栏 + thinking 块 + 截断行 + 未知 op +
 * 多余字段 + 非 JSON 垃圾 + 乱序 slice + 行尾注释。全部为占位内容。
 */

import type { TavernLineEnding } from './tavern-text';

const TOLERANT_JSONL_LINES: readonly string[] = [
  '```jsonl',
  '<thinking>合成思考块，应被剥离。</thinking>',
  '{"slice":1,"op":"stage.set","target":"bg","payload":{"id":"bg-synthetic-a"}}',
  '{"slice":3,"op":"stage.clear","target":"slot0","payload":{}}',
  '{"slice":2,"op":"stage.patch","target":"slot0","payload":{"expr":"smile"}}',
  '{"slice":4,"op":"stage.unknown","target":"slot9","payload":{}}',
  '{"slice":5,"op":"stage.set","target":"bg","payload":{},"extra":true}',
  '{"slice":6,"op":"stage.set","target":"speaker"',
  '完全不是 JSON 的占位垃圾行',
  '{"slice":7,"op":"stage.set","target":"speaker","payload":{"speaker":"角色A"}} // 合成注释',
  '```',
];

export function makeTolerantJsonl(lineEnding: TavernLineEnding = '\n'): string {
  return TOLERANT_JSONL_LINES.join(lineEnding);
}

export { TOLERANT_JSONL_LINES };
