/** `src/app` 组合根出口：会话契约、挂载与交互式播放控制器。 */

export * from './contracts';
export { mountStage } from './mount';
export {
  createStoryPlayerController,
  type StoryPlayerController,
  type StoryPlayerControllerOptions,
  type StoryPlayerSnapshot,
} from './player-controller';
