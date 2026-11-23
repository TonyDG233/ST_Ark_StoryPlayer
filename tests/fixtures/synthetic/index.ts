/** 合成夹具统一出口：全部为代码生成数据，可在 CI 中重复运行。 */

export {
  ANNOTATION_JSONL_LINES,
  makeAnnotationJsonl,
  makeValidAnnotationJsonl,
  VALID_ANNOTATION_JSONL_LINES,
} from './annotations';
export { makeAllOps, makeStageOp, makeStageScript, SYNTHETIC_OPS } from './ir';
export { makeStoryDsl, STORY_DSL_LINES } from './story-dsl';
