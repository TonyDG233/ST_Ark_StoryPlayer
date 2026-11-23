import { describe, expect, it } from 'vitest';
import {
  type AnnotationRecord,
  AnnotationRecordSchema,
  type AnnotationStore,
  type ExportBundle,
  ExportBundleSchema,
  type FilePointerEntry,
  PersistValidationError,
  parseAnnotationRecord,
  parseStoryKey,
  type StageCorrection,
  type StageStorageBackend,
  type StoryKey,
  StoryKeySchema,
  type UnconfirmedDraft,
} from '../../src/core/persist/contracts';
import { makeStageOp } from '../fixtures/synthetic';

const EXPORTED_AT = '2026-11-23T00:00:00Z';

function toStoreKey(key: StoryKey): string {
  return `${key.chatIdentity}\u0000${key.storyHash}`;
}

function compareStoreKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * 真实内存实现：用于验证 `AnnotationStore` 的行为契约，而不是对象字面量自证。
 * 导出顺序固定按 key（correction 再按 slice）排序，保证可重复比对。
 */
class MemoryAnnotationStore implements AnnotationStore {
  private readonly records = new Map<string, AnnotationRecord>();
  private readonly drafts = new Map<string, UnconfirmedDraft>();
  private readonly corrections = new Map<string, StageCorrection[]>();

  async getRecord(key: StoryKey): Promise<AnnotationRecord | null> {
    return this.records.get(toStoreKey(key)) ?? null;
  }

  async putRecord(record: AnnotationRecord): Promise<void> {
    this.records.set(toStoreKey(record.key), record);
  }

  async deleteRecord(key: StoryKey): Promise<void> {
    this.records.delete(toStoreKey(key));
  }

  async listKeys(): Promise<readonly StoryKey[]> {
    return [...this.records.entries()]
      .sort(([left], [right]) => compareStoreKeys(left, right))
      .map(([, record]) => record.key);
  }

  async getDraft(key: StoryKey): Promise<UnconfirmedDraft | null> {
    return this.drafts.get(toStoreKey(key)) ?? null;
  }

  async putDraft(draft: UnconfirmedDraft): Promise<void> {
    this.drafts.set(toStoreKey(draft.key), draft);
  }

  async deleteDraft(key: StoryKey): Promise<void> {
    this.drafts.delete(toStoreKey(key));
  }

  async listCorrections(key: StoryKey): Promise<readonly StageCorrection[]> {
    const list = this.corrections.get(toStoreKey(key)) ?? [];
    return [...list].sort((left, right) => left.slice - right.slice);
  }

  async putCorrection(correction: StageCorrection): Promise<void> {
    const storeKey = toStoreKey(correction.key);
    const next = (this.corrections.get(storeKey) ?? []).filter(
      (item) => item.slice !== correction.slice,
    );
    next.push(correction);
    next.sort((left, right) => left.slice - right.slice);
    this.corrections.set(storeKey, next);
  }

  async deleteCorrection(key: StoryKey, slice: number): Promise<void> {
    const storeKey = toStoreKey(key);
    const existing = this.corrections.get(storeKey);
    if (existing === undefined) {
      return;
    }
    const next = existing.filter((item) => item.slice !== slice);
    if (next.length === 0) {
      this.corrections.delete(storeKey);
    } else {
      this.corrections.set(storeKey, next);
    }
  }

  async exportAll(): Promise<ExportBundle> {
    const records = [...this.records.entries()]
      .sort(([left], [right]) => compareStoreKeys(left, right))
      .map(([, record]) => record);
    const drafts = [...this.drafts.entries()]
      .sort(([left], [right]) => compareStoreKeys(left, right))
      .map(([, draft]) => draft);
    const corrections = [...this.corrections.entries()]
      .sort(([left], [right]) => compareStoreKeys(left, right))
      .flatMap(([, list]) => [...list].sort((left, right) => left.slice - right.slice));
    return { schemaVersion: 1, exportedAt: EXPORTED_AT, records, drafts, corrections };
  }

  async importAll(bundle: ExportBundle): Promise<void> {
    this.records.clear();
    this.drafts.clear();
    this.corrections.clear();
    for (const record of bundle.records) {
      this.records.set(toStoreKey(record.key), record);
    }
    for (const draft of bundle.drafts) {
      this.drafts.set(toStoreKey(draft.key), draft);
    }
    for (const correction of bundle.corrections) {
      await this.putCorrection(correction);
    }
  }

  async clearChat(key: StoryKey): Promise<void> {
    const storeKey = toStoreKey(key);
    this.records.delete(storeKey);
    this.drafts.delete(storeKey);
    this.corrections.delete(storeKey);
  }

  async clearAll(): Promise<void> {
    this.records.clear();
    this.drafts.clear();
    this.corrections.clear();
  }
}

const KEY_A: StoryKey = { chatIdentity: 'char-a:chat-1', storyHash: 'hash-a' };
const KEY_B: StoryKey = { chatIdentity: 'char-b:chat-2', storyHash: 'hash-b' };

function makeRecord(key: StoryKey, slice: number): AnnotationRecord {
  return {
    key,
    slice,
    ops: [makeStageOp('text.say')],
    source: 'sidecar',
    createdAt: '2026-11-23T00:00:00Z',
    updatedAt: '2026-11-23T00:01:00Z',
  };
}

function makeDraft(key: StoryKey): UnconfirmedDraft {
  return {
    key,
    rawJsonl: '{"v":1,"slice":1,"op":"stage.set","payload":{}}',
    parsedAt: '2026-11-23T00:02:00Z',
    warnings: [],
  };
}

function makeCorrection(key: StoryKey, slice: number): StageCorrection {
  return {
    key,
    slice,
    patch: { background: `bg-synthetic-${slice}` },
    note: '占位备注',
    createdAt: '2026-11-23T00:03:00Z',
  };
}

describe('StoryKey', () => {
  it('接受非空的 chatIdentity + storyHash', () => {
    const key = { chatIdentity: 'char-1:chat-1', storyHash: 'hash-1' };
    expect(StoryKeySchema.safeParse(key).success).toBe(true);
    expect(parseStoryKey(key)).toEqual(key);
  });

  it('拒绝空字符串', () => {
    expect(StoryKeySchema.safeParse({ chatIdentity: '', storyHash: 'hash-1' }).success).toBe(false);
    expect(StoryKeySchema.safeParse({ chatIdentity: 'char-1', storyHash: '' }).success).toBe(false);
  });

  it('拒绝纯空白字符串', () => {
    expect(StoryKeySchema.safeParse({ chatIdentity: '   ', storyHash: 'hash-1' }).success).toBe(
      false,
    );
    expect(StoryKeySchema.safeParse({ chatIdentity: 'char-1', storyHash: '   ' }).success).toBe(
      false,
    );
  });

  it('拒绝多余字段', () => {
    expect(
      StoryKeySchema.safeParse({ chatIdentity: 'char-1', storyHash: 'hash-1', extra: 1 }).success,
    ).toBe(false);
  });

  it('parseStoryKey 失败时抛 PersistValidationError', () => {
    expect(() => parseStoryKey({ chatIdentity: '', storyHash: '' })).toThrow(
      PersistValidationError,
    );
  });
});

describe('ExportBundle', () => {
  const bundle: ExportBundle = {
    schemaVersion: 1,
    exportedAt: '2026-11-23T00:00:00Z',
    records: [
      {
        key: { chatIdentity: 'char-1:chat-1', storyHash: 'hash-1' },
        slice: 12,
        ops: [makeStageOp('text.say'), makeStageOp('stage.background')],
        source: 'sidecar',
        createdAt: '2026-11-23T00:00:00Z',
        updatedAt: '2026-11-23T00:01:00Z',
      },
    ],
    drafts: [
      {
        key: { chatIdentity: 'char-1:chat-1', storyHash: 'hash-1' },
        rawJsonl: '{"slice":1,"op":"stage.set","payload":{}}',
        parsedAt: '2026-11-23T00:02:00Z',
        warnings: ['占位警告'],
      },
    ],
    corrections: [
      {
        key: { chatIdentity: 'char-1:chat-1', storyHash: 'hash-1' },
        slice: 12,
        patch: { background: 'bg-synthetic-01' },
        note: '占位备注',
        createdAt: '2026-11-23T00:03:00Z',
      },
    ],
  };

  it('JSON 往返后与原文相等', () => {
    const roundTripped = ExportBundleSchema.parse(JSON.parse(JSON.stringify(bundle)));
    expect(roundTripped).toEqual(bundle);
  });

  it('拒绝错误的 schemaVersion', () => {
    const result = ExportBundleSchema.safeParse({ ...bundle, schemaVersion: 2 });
    expect(result.success).toBe(false);
  });
});

describe('AnnotationStore 契约（真实内存实现）', () => {
  it('record 的 put/get/delete/list 均为 Promise 且行为正确', async () => {
    const store = new MemoryAnnotationStore();
    const recordA = makeRecord(KEY_A, 0);
    const recordB = makeRecord(KEY_B, 1);

    const putResult = store.putRecord(recordA);
    expect(putResult).toBeInstanceOf(Promise);
    await putResult;
    await store.putRecord(recordB);

    await expect(store.getRecord(KEY_A)).resolves.toEqual(recordA);
    expect(await store.listKeys()).toEqual([KEY_A, KEY_B]);

    const deleteResult = store.deleteRecord(KEY_A);
    expect(deleteResult).toBeInstanceOf(Promise);
    await deleteResult;
    await expect(store.getRecord(KEY_A)).resolves.toBeNull();
    expect(await store.listKeys()).toEqual([KEY_B]);
  });

  it('draft 支持 put/get/delete', async () => {
    const store = new MemoryAnnotationStore();
    const draft = makeDraft(KEY_A);

    const putResult = store.putDraft(draft);
    expect(putResult).toBeInstanceOf(Promise);
    await putResult;

    await expect(store.getDraft(KEY_A)).resolves.toEqual(draft);
    await expect(store.getDraft(KEY_B)).resolves.toBeNull();

    await store.deleteDraft(KEY_A);
    await expect(store.getDraft(KEY_A)).resolves.toBeNull();
  });

  it('correction 支持 put/list/delete，且按 slice 升序稳定', async () => {
    const store = new MemoryAnnotationStore();
    await store.putCorrection(makeCorrection(KEY_A, 2));
    await store.putCorrection(makeCorrection(KEY_A, 1));

    const listed = await store.listCorrections(KEY_A);
    expect(listed.map((item) => item.slice)).toEqual([1, 2]);

    await store.deleteCorrection(KEY_A, 1);
    expect((await store.listCorrections(KEY_A)).map((item) => item.slice)).toEqual([2]);
    await expect(store.listCorrections(KEY_B)).resolves.toEqual([]);
  });

  it('exportAll → importAll 往返相等，导出内容与顺序稳定', async () => {
    const store = new MemoryAnnotationStore();
    await store.putCorrection(makeCorrection(KEY_B, 3));
    await store.putCorrection(makeCorrection(KEY_A, 2));
    await store.putDraft(makeDraft(KEY_B));
    await store.putDraft(makeDraft(KEY_A));
    await store.putRecord(makeRecord(KEY_B, 1));
    await store.putRecord(makeRecord(KEY_A, 0));

    const bundle = await store.exportAll();
    expect(bundle.records.map((record) => record.key)).toEqual([KEY_A, KEY_B]);
    expect(bundle.drafts.map((draft) => draft.key)).toEqual([KEY_A, KEY_B]);
    expect(bundle.corrections.map((correction) => correction.key)).toEqual([KEY_A, KEY_B]);

    const parsed = ExportBundleSchema.parse(JSON.parse(JSON.stringify(bundle)));
    expect(parsed).toEqual(bundle);

    const restored = new MemoryAnnotationStore();
    await restored.importAll(parsed);
    await expect(restored.exportAll()).resolves.toEqual(bundle);
  });

  it('clearChat 只删除指定 key，clearAll 清空全部', async () => {
    const store = new MemoryAnnotationStore();
    await store.putRecord(makeRecord(KEY_A, 0));
    await store.putRecord(makeRecord(KEY_B, 1));
    await store.putDraft(makeDraft(KEY_A));
    await store.putDraft(makeDraft(KEY_B));
    await store.putCorrection(makeCorrection(KEY_A, 2));
    await store.putCorrection(makeCorrection(KEY_B, 3));

    await store.clearChat(KEY_A);
    await expect(store.getRecord(KEY_A)).resolves.toBeNull();
    await expect(store.getDraft(KEY_A)).resolves.toBeNull();
    await expect(store.listCorrections(KEY_A)).resolves.toEqual([]);
    await expect(store.getRecord(KEY_B)).resolves.toEqual(makeRecord(KEY_B, 1));
    expect(await store.listKeys()).toEqual([KEY_B]);

    await store.clearAll();
    expect(await store.listKeys()).toEqual([]);
    await expect(store.getDraft(KEY_B)).resolves.toBeNull();
    await expect(store.listCorrections(KEY_B)).resolves.toEqual([]);
  });
});

describe('memoryDelta 扩展', () => {
  const baseRecord = {
    key: { chatIdentity: 'char-1:chat-1', storyHash: 'hash-1' },
    slice: 3,
    ops: [makeStageOp('text.say')],
    source: 'sidecar' as const,
    createdAt: '2026-11-23T00:00:00Z',
    updatedAt: '2026-11-23T00:01:00Z',
  };

  it('memoryDelta 可选，缺省与携带时均能通过契约校验', () => {
    expect(AnnotationRecordSchema.safeParse(baseRecord).success).toBe(true);
    const withDelta = {
      ...baseRecord,
      memoryDelta: { affinity: 1, tags: ['合成'], nested: { flag: true } },
    };
    expect(parseAnnotationRecord(withDelta)).toEqual(withDelta);
  });

  it('memoryDelta 必须是对象，拒绝字符串等形状', () => {
    expect(
      AnnotationRecordSchema.safeParse({ ...baseRecord, memoryDelta: 'not-an-object' }).success,
    ).toBe(false);
    expect(AnnotationRecordSchema.safeParse({ ...baseRecord, memoryDelta: [1, 2] }).success).toBe(
      false,
    );
  });
});

describe('StageStorageBackend 契约（内存 fake）', () => {
  class MemoryStageBackend implements StageStorageBackend {
    private readonly chats = new Map<string, unknown>();
    private seq = 0;

    async loadChat(chatHash: string): Promise<unknown | null> {
      return this.chats.get(chatHash) ?? null;
    }

    async saveChat(chatHash: string, payload: unknown): Promise<{ pointer?: FilePointerEntry }> {
      this.chats.set(chatHash, payload);
      this.seq += 1;
      return {
        pointer: {
          chatHash,
          filename: `${chatHash}-${this.seq}.json`,
          seq: this.seq,
          updatedAt: '2026-11-23T00:00:00Z',
        },
      };
    }

    async deleteChat(chatHash: string): Promise<void> {
      this.chats.delete(chatHash);
    }

    async exportAll(): Promise<unknown> {
      return { chats: [...this.chats.entries()] };
    }

    async importAll(bundle: unknown): Promise<void> {
      const parsed = bundle as { chats?: readonly (readonly [string, unknown])[] };
      this.chats.clear();
      for (const [chatHash, payload] of parsed.chats ?? []) {
        this.chats.set(chatHash, payload);
      }
    }
  }

  it('save/load/delete 与 export/import 往返可用', async () => {
    const backend: StageStorageBackend = new MemoryStageBackend();
    const payload = { records: [{ slice: 0 }] };

    await expect(backend.loadChat('hash-a')).resolves.toBeNull();
    const saved = await backend.saveChat('hash-a', payload);
    expect(saved.pointer).toEqual({
      chatHash: 'hash-a',
      filename: 'hash-a-1.json',
      seq: 1,
      updatedAt: '2026-11-23T00:00:00Z',
    });
    await expect(backend.loadChat('hash-a')).resolves.toEqual(payload);

    const bundle = await backend.exportAll();
    await backend.deleteChat('hash-a');
    await expect(backend.loadChat('hash-a')).resolves.toBeNull();

    await backend.importAll(bundle);
    await expect(backend.loadChat('hash-a')).resolves.toEqual(payload);
  });
});
