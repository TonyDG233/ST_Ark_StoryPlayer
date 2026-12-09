import { render } from 'preact';
import type {
  SkinDiagnosticsSnapshot,
  SkinExtensionSettings,
  SkinPortraitCharacterOption,
  SkinPortraitOverrides,
  SkinPreferences,
  SkinUpdateState,
  SkinUploadedPortraitResult,
} from '../skin/skin';
import { DataTab } from './DataTab';
import { DirectorTab } from './DirectorTab';
import { PlaybackTab } from './PlaybackTab';
import { PortraitTab } from './PortraitTab';
import {
  createSettingsStore,
  type LegacySettingsTabId,
  normalizeSettingsTab,
  type SettingsStore,
  type SettingsStoreInit,
  type SettingsTabId,
} from './settings-store';
import { UpdatesDiagnosticsTab } from './UpdatesDiagnosticsTab';

export interface SettingsDrawerCallbacks {
  readonly doc: Document;
  readonly initial?: SettingsStoreInit;
  readonly onClose: () => void;
  readonly onPreferencesChange?: (next: SkinPreferences) => void;
  readonly onExtensionSettingsChange?: (next: SkinExtensionSettings) => void;
  readonly onPortraitOverridesChange?: (next: SkinPortraitOverrides) => void | Promise<void>;
  readonly onLoadPortraitCatalog?: () =>
    | Promise<readonly SkinPortraitCharacterOption[]>
    | readonly SkinPortraitCharacterOption[];
  readonly onUploadUserPortraitFile?: (
    file: File,
    options?: { readonly removeSolidBg?: boolean },
  ) => Promise<SkinUploadedPortraitResult> | SkinUploadedPortraitResult;
  readonly onExportSidecarArchive?: () => Promise<string> | string;
  readonly onImportSidecarArchive?: (
    rawJson: string,
  ) => Promise<{ readonly hydratedCount: number }> | { readonly hydratedCount: number };
  readonly onClearDirectorCache?: () => Promise<number> | number;
  readonly onGetDiagnostics?: () => Promise<SkinDiagnosticsSnapshot> | SkinDiagnosticsSnapshot;
  readonly onRefreshFloorButton?: () => number | null;
  readonly onCheckUpdates?: () => void;
  readonly onApplyUpdate?: () => void;
}

export interface SettingsDrawerHandle {
  readonly store: SettingsStore;
  openTab(tab: SettingsTabId | LegacySettingsTabId | string): void;
  refreshDiagnostics(): void;
  unmount(): void;
}

const TAB_ITEMS: readonly { readonly id: SettingsTabId; readonly label: string }[] = [
  { id: 'playback', label: '播放与画面' },
  { id: 'portraits', label: '立绘与外观' },
  { id: 'director', label: 'AI 导演' },
  { id: 'data', label: '存档与数据' },
  { id: 'diagnostics', label: '更新与诊断' },
];

/**
 * 兼容 Node + HappyDomWindow 单测（globalThis.document 未定义）与跨 iframe 挂载：
 * 仅在 globalThis.document 缺失时临时绑定目标 doc，确保 Preact diff 始终安全创建节点。
 */
function runWithDocument<T>(doc: Document, fn: () => T): T {
  const g = globalThis as { document?: Document };
  if (g.document !== undefined) {
    return fn();
  }
  g.document = doc;
  try {
    return fn();
  } finally {
    g.document = undefined;
  }
}

interface SettingsDrawerRootProps {
  readonly store: SettingsStore;
  readonly callbacks: SettingsDrawerCallbacks;
  readonly onEmitPrefs: (patch: Partial<SkinPreferences>) => void;
  readonly onEmitExtSettings: (patch: Partial<SkinExtensionSettings>) => void;
  readonly onRefreshDiagnostics: () => void;
}

function SettingsDrawerRoot({
  store,
  callbacks,
  onEmitPrefs,
  onEmitExtSettings,
  onRefreshDiagnostics,
}: SettingsDrawerRootProps) {
  const activeTab = store.activeTab.value;
  const hasExt = store.extensionSettings.value !== null;
  const hasUpdate = store.updateState.value.status === 'available';

  const handleSelectTab = (tab: SettingsTabId): void => {
    store.openTab(tab);
    if (tab === 'diagnostics') {
      onRefreshDiagnostics();
    }
  };

  return (
    <>
      <header className="ark-sp-drawer-head">
        <h2>播放器设置</h2>
        <button
          type="button"
          className="ark-sp-drawer-close"
          onClick={(event) => {
            event.stopPropagation();
            callbacks.onClose();
          }}
        >
          返回
        </button>
      </header>

      {hasExt ? (
        <div className="ark-sp-set-tabs" role="tablist">
          {TAB_ITEMS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active ? 'true' : 'false'}
                className={`ark-sp-set-tab${active ? ' ark-sp-set-on' : ''}`}
                data-ark-settings-tab={tab.id}
                data-has-update={tab.id === 'diagnostics' && hasUpdate ? 'true' : undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  handleSelectTab(tab.id);
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="ark-sp-settings-body">
        <PlaybackTab
          hidden={hasExt && activeTab !== 'playback'}
          store={store}
          onEmitPrefs={onEmitPrefs}
          onEmitExtSettings={onEmitExtSettings}
        />
        {hasExt ? (
          <>
            <PortraitTab
              hidden={activeTab !== 'portraits'}
              store={store}
              onEmitExtSettings={onEmitExtSettings}
              onPortraitOverridesChange={callbacks.onPortraitOverridesChange}
              onLoadPortraitCatalog={callbacks.onLoadPortraitCatalog}
              onUploadUserPortraitFile={callbacks.onUploadUserPortraitFile}
            />
            <DirectorTab
              hidden={activeTab !== 'director'}
              store={store}
              onEmitExtSettings={onEmitExtSettings}
            />
            <DataTab
              hidden={activeTab !== 'data'}
              doc={callbacks.doc}
              store={store}
              onExportSidecarArchive={callbacks.onExportSidecarArchive}
              onImportSidecarArchive={callbacks.onImportSidecarArchive}
              onClearDirectorCache={callbacks.onClearDirectorCache}
              onAfterImport={onRefreshDiagnostics}
            />
            <UpdatesDiagnosticsTab
              hidden={activeTab !== 'diagnostics'}
              doc={callbacks.doc}
              store={store}
              onEmitExtSettings={onEmitExtSettings}
              onCheckUpdates={callbacks.onCheckUpdates}
              onApplyUpdate={callbacks.onApplyUpdate}
              onRefreshDiagnostics={onRefreshDiagnostics}
              onRefreshFloorButton={callbacks.onRefreshFloorButton}
            />
          </>
        ) : null}
      </div>
    </>
  );
}

export function mountSettingsDrawer(
  container: HTMLElement,
  callbacks: SettingsDrawerCallbacks,
): SettingsDrawerHandle {
  const store = createSettingsStore(callbacks.initial);
  let mounted = true;

  const emitPrefs = (patch: Partial<SkinPreferences>): void => {
    const next: SkinPreferences = { ...store.preferences.value, ...patch };
    store.setPreferences(next);
    callbacks.onPreferencesChange?.(next);
  };

  const emitExtSettings = (patch: Partial<SkinExtensionSettings>): void => {
    const cur = store.extensionSettings.value;
    if (cur === null) return;
    const next: SkinExtensionSettings = { ...cur, ...patch };
    store.setExtensionSettings(next);
    callbacks.onExtensionSettingsChange?.(next);
  };

  const refreshDiagnostics = (): void => {
    if (!mounted) return;
    if (callbacks.onGetDiagnostics === undefined) {
      store.setDiagnostics(null);
      store.setDiagnosticsHint('当前环境未挂载诊断数据源');
      return;
    }
    void Promise.resolve(callbacks.onGetDiagnostics())
      .then((snap) => {
        if (!mounted) return;
        store.setDiagnostics(snap);
      })
      .catch(() => {
        if (!mounted) return;
        store.setDiagnosticsHint('读取诊断快照失败');
      });
  };

  const renderTree = (): void => {
    if (!mounted) return;
    runWithDocument(callbacks.doc, () => {
      render(
        <SettingsDrawerRoot
          store={store}
          callbacks={callbacks}
          onEmitPrefs={emitPrefs}
          onEmitExtSettings={emitExtSettings}
          onRefreshDiagnostics={refreshDiagnostics}
        />,
        container,
      );
    });
  };

  store.setRenderHook(renderTree);
  renderTree();

  return {
    store,
    openTab(tab) {
      const normalized = normalizeSettingsTab(tab);
      store.openTab(normalized);
      if (normalized === 'diagnostics') {
        refreshDiagnostics();
      }
    },
    refreshDiagnostics,
    unmount() {
      if (!mounted) return;
      mounted = false;
      store.setRenderHook(null);
      runWithDocument(callbacks.doc, () => {
        render(null, container);
      });
    },
  };
}

export type { LegacySettingsTabId, SettingsStore, SettingsTabId, SkinUpdateState };
