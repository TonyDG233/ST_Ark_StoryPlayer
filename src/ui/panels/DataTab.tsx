import { useRef } from 'preact/hooks';
import { ScopeSection } from './controls';
import type { SettingsStore } from './settings-store';

export interface DataTabProps {
  readonly hidden: boolean;
  readonly doc: Document;
  readonly store: SettingsStore;
  readonly onExportSidecarArchive?: () => Promise<string> | string;
  readonly onImportSidecarArchive?: (
    rawJson: string,
  ) => Promise<{ readonly hydratedCount: number }> | { readonly hydratedCount: number };
  readonly onClearDirectorCache?: () => Promise<number> | number;
  readonly onAfterImport?: () => void;
}

export function DataTab({
  hidden,
  doc,
  store,
  onExportSidecarArchive,
  onImportSidecarArchive,
  onClearDirectorCache,
  onAfterImport,
}: DataTabProps) {
  const ext = store.extensionSettings.value;
  const archiveHint = store.dataArchiveHint.value;
  const cacheHint = store.cacheHint.value;
  const cacheClearing = store.cacheClearing.value;
  const importInputRef = useRef<HTMLInputElement | null>(null);

  if (ext === null) {
    return null;
  }

  return (
    <div
      className="ark-sp-settings-pane ark-sp-set-section"
      data-ark-settings-pane="data"
      hidden={hidden}
    >
      {onExportSidecarArchive !== undefined || onImportSidecarArchive !== undefined ? (
        <ScopeSection title="本聊独立归档" badge="本聊作用域 · 含楼层缓存与立绘锁定" scope="chat">
          <div className="ark-sp-data-actions">
            {onExportSidecarArchive !== undefined ? (
              <button
                type="button"
                className="ark-sp-set-action"
                data-ark-action="export-sidecar-archive"
                onClick={(event) => {
                  event.stopPropagation();
                  void Promise.resolve(onExportSidecarArchive())
                    .then((jsonText) => {
                      if (!jsonText) {
                        store.setDataArchiveHint('当前聊天无可导出的归档数据');
                        return;
                      }
                      try {
                        const blob = new Blob([jsonText], {
                          type: 'application/json;charset=utf-8',
                        });
                        const url = URL.createObjectURL(blob);
                        const link = doc.createElement('a');
                        link.href = url;
                        link.download = `ark_stage_archive_${Date.now()}.json`;
                        link.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                        store.setDataArchiveHint(
                          `已导出本聊独立归档 JSON（${Math.round(jsonText.length / 1024)} KB）`,
                        );
                      } catch {
                        store.setDataArchiveHint('已生成归档 JSON，但当前环境限制自动下载');
                      }
                    })
                    .catch((err) => {
                      store.setDataArchiveHint(
                        `导出归档失败：${err instanceof Error ? err.message : String(err)}`,
                      );
                    });
                }}
              >
                导出本聊归档 (.json)
              </button>
            ) : null}

            {onImportSidecarArchive !== undefined ? (
              <>
                <button
                  type="button"
                  className="ark-sp-set-action"
                  data-ark-action="import-sidecar-archive"
                  onClick={(event) => {
                    event.stopPropagation();
                    importInputRef.current?.click();
                  }}
                >
                  导入本聊归档 (.json)
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  data-ark-action="import-sidecar-file-input"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = '';
                    if (!file) return;
                    void file
                      .text()
                      .then((raw) => onImportSidecarArchive(raw))
                      .then((res) => {
                        store.setDataArchiveHint(
                          `导入成功：已恢复 ${res?.hydratedCount ?? 0} 个楼层缓存与立绘锁定`,
                        );
                        onAfterImport?.();
                      })
                      .catch((err) => {
                        store.setDataArchiveHint(
                          `导入归档失败：${err instanceof Error ? err.message : String(err)}`,
                        );
                      });
                  }}
                />
              </>
            ) : null}
          </div>
          {archiveHint ? <div className="ark-sp-set-hint">{archiveHint}</div> : null}
        </ScopeSection>
      ) : null}

      {onClearDirectorCache !== undefined ? (
        <ScopeSection title="本地导演缓存" badge="全局缓存" scope="global">
          <div className="ark-sp-set-row">
            <button
              type="button"
              className="ark-sp-set-action"
              data-ark-action="clear-cache"
              disabled={cacheClearing}
              onClick={(event) => {
                event.stopPropagation();
                store.setCacheClearing(true);
                void Promise.resolve(onClearDirectorCache())
                  .then((cleared) => {
                    store.setCacheHint(`已清空 ${cleared ?? 0} 条楼层导演缓存`);
                  })
                  .catch(() => {
                    store.setCacheHint('清空缓存失败');
                  })
                  .finally(() => {
                    store.setCacheClearing(false);
                  });
              }}
            >
              清空导演缓存
            </button>
            {cacheHint ? <div className="ark-sp-set-hint">{cacheHint}</div> : null}
          </div>
        </ScopeSection>
      ) : null}

      {/* 架构边界预留：未来世界书（Worldbook）显式管理面板将挂载于本 Tab 下方分区 */}
    </div>
  );
}
