/**
 * 适配器接口（仅声明，不含实现）。所有适配器均为「旁路只读」：不写入酒馆消息、
 * 不改变世界书、不接管 ST 的渲染管线。
 */

import type { SliceAnnotation } from '../types/domain';

/** 旁路只读：向本地 sidecar 请求切片标注，不得修改酒馆状态。 */
export interface SidecarRequest {
  readonly sliceIds: readonly number[];
  readonly context?: Readonly<Record<string, unknown>>;
}

/** 旁路只读：sidecar 返回的标注快照 + 诊断信息。 */
export interface SidecarResponse {
  readonly slices: readonly SliceAnnotation[];
  readonly warnings: readonly string[];
}

/** 旁路只读：sidecar 客户端只做查询，不承担副作用。 */
export interface SidecarClient {
  requestSlices(req: SidecarRequest, signal?: AbortSignal): Promise<SidecarResponse>;
}

/** 旁路只读：持久化只保存播放器自身状态，不碰酒馆存档。 */
export interface PersistenceStore {
  load<T>(key: string): Promise<T | null>;
  save<T>(key: string, value: T): Promise<void>;
}

/** 旁路只读：世界书条目的只读快照。 */
export interface WorldbookEntrySnapshot {
  readonly uid: number | null;
  readonly keys: readonly string[];
  readonly content: string;
  readonly enabled: boolean;
  readonly raw: Readonly<Record<string, unknown>>;
}

/** 旁路只读：只读取世界书名单与条目，禁止写回。 */
export interface WorldbookReader {
  listNames(): Promise<readonly string[]>;
  readEntries(name: string): Promise<readonly WorldbookEntrySnapshot[]>;
}

/** 旁路只读：把逻辑素材 id 解析为可访问 URL，不复制/不修改素材。 */
export interface AssetResolver {
  resolve(logicalId: string): Promise<string | null>;
}

/** 旁路只读：外部地点数据源（Phase 2 起接入），只读取不写入。 */
export interface ExternalPlaceProvider {
  readPlace(placeId: string): Promise<Record<string, unknown> | null>;
}
