import { batch, type Signal, signal } from '@preact/signals';
import {
  DEFAULT_SKIN_PREFERENCES,
  type SkinDiagnosticsSnapshot,
  type SkinExtensionSettings,
  type SkinPortraitCharacterOption,
  type SkinPortraitOverrides,
  type SkinPreferences,
  type SkinUpdateState,
} from '../skin/skin';

export type SettingsTabId = 'playback' | 'portraits' | 'director' | 'data' | 'diagnostics';
export type LegacySettingsTabId = 'playback' | 'director' | 'diagnostics';
export type SettingsLogFilter = 'all' | 'info' | 'warn' | 'debug';

export function normalizeSettingsTab(tab?: string | null): SettingsTabId {
  switch (tab) {
    case 'playback':
    case 'portraits':
    case 'director':
    case 'data':
    case 'diagnostics':
      return tab;
    default:
      return 'playback';
  }
}

export interface SettingsStoreInit {
  readonly preferences?: SkinPreferences;
  readonly extensionSettings?: SkinExtensionSettings | null;
  readonly portraitOverrides?: SkinPortraitOverrides;
  readonly portraitCatalog?: readonly SkinPortraitCharacterOption[];
  readonly updateState?: SkinUpdateState;
}

export interface SettingsStore {
  readonly activeTab: Signal<SettingsTabId>;
  readonly preferences: Signal<SkinPreferences>;
  readonly extensionSettings: Signal<SkinExtensionSettings | null>;
  readonly portraitOverrides: Signal<SkinPortraitOverrides>;
  readonly portraitCatalog: Signal<readonly SkinPortraitCharacterOption[]>;
  readonly updateState: Signal<SkinUpdateState>;
  readonly diagnostics: Signal<SkinDiagnosticsSnapshot | null>;
  readonly diagnosticsHint: Signal<string>;
  readonly logFilter: Signal<SettingsLogFilter>;
  readonly searchQuery: Signal<string>;
  readonly selectedCharacterId: Signal<string | null>;
  readonly portraitHint: Signal<string>;
  readonly portraitUploading: Signal<boolean>;
  readonly dataArchiveHint: Signal<string>;
  readonly cacheHint: Signal<string>;
  readonly cacheClearing: Signal<boolean>;
  setRenderHook(fn: (() => void) | null): void;
  flush(): void;
  openTab(tab: SettingsTabId | LegacySettingsTabId | string): void;
  setPreferences(prefs: SkinPreferences): void;
  setExtensionSettings(next: SkinExtensionSettings): void;
  setPortraitOverrides(next: SkinPortraitOverrides): void;
  setPortraitCatalog(items: readonly SkinPortraitCharacterOption[]): void;
  setUpdateState(state: SkinUpdateState): void;
  setDiagnostics(snap: SkinDiagnosticsSnapshot | null): void;
  setDiagnosticsHint(hint: string): void;
  setLogFilter(filter: SettingsLogFilter): void;
  setSearchQuery(query: string): void;
  setSelectedCharacterId(entityId: string | null): void;
  setPortraitHint(hint: string): void;
  setPortraitUploading(uploading: boolean): void;
  setDataArchiveHint(hint: string): void;
  setCacheHint(hint: string): void;
  setCacheClearing(clearing: boolean): void;
}

function clonePortraitOverrides(src?: SkinPortraitOverrides): SkinPortraitOverrides {
  return {
    ...(src?.userCustomPortraitId ? { userCustomPortraitId: src.userCustomPortraitId } : {}),
    characterLocks: { ...(src?.characterLocks ?? {}) },
    ...(src?.portraitAutoFrames && Object.keys(src.portraitAutoFrames).length > 0
      ? { portraitAutoFrames: { ...src.portraitAutoFrames } }
      : {}),
    ...(src?.portraitTransforms && Object.keys(src.portraitTransforms).length > 0
      ? { portraitTransforms: { ...src.portraitTransforms } }
      : {}),
  };
}

export function createSettingsStore(init: SettingsStoreInit = {}): SettingsStore {
  const activeTab = signal<SettingsTabId>('playback');
  const preferences = signal<SkinPreferences>({
    ...(init.preferences ?? DEFAULT_SKIN_PREFERENCES),
  });
  const extensionSettings = signal<SkinExtensionSettings | null>(
    init.extensionSettings !== undefined && init.extensionSettings !== null
      ? { ...init.extensionSettings }
      : null,
  );
  const portraitOverrides = signal<SkinPortraitOverrides>(
    clonePortraitOverrides(init.portraitOverrides),
  );
  const portraitCatalog = signal<readonly SkinPortraitCharacterOption[]>(
    init.portraitCatalog ? [...init.portraitCatalog] : [],
  );
  const updateState = signal<SkinUpdateState>(
    init.updateState ?? {
      status: 'idle',
      currentVersion: '0.0.0-dev',
    },
  );
  const diagnostics = signal<SkinDiagnosticsSnapshot | null>(null);
  const diagnosticsHint = signal<string>('');
  const logFilter = signal<SettingsLogFilter>('all');
  const searchQuery = signal<string>('');
  const selectedCharacterId = signal<string | null>(null);
  const portraitHint = signal<string>('');
  const portraitUploading = signal<boolean>(false);
  const dataArchiveHint = signal<string>('');
  const cacheHint = signal<string>('');
  const cacheClearing = signal<boolean>(false);

  let renderHook: (() => void) | null = null;

  const flush = (): void => {
    renderHook?.();
  };

  return {
    activeTab,
    preferences,
    extensionSettings,
    portraitOverrides,
    portraitCatalog,
    updateState,
    diagnostics,
    diagnosticsHint,
    logFilter,
    searchQuery,
    selectedCharacterId,
    portraitHint,
    portraitUploading,
    dataArchiveHint,
    cacheHint,
    cacheClearing,
    setRenderHook(fn) {
      renderHook = fn;
    },
    flush,
    openTab(tab) {
      activeTab.value = normalizeSettingsTab(tab);
      flush();
    },
    setPreferences(prefs) {
      preferences.value = { ...prefs };
      flush();
    },
    setExtensionSettings(next) {
      extensionSettings.value = { ...next };
      flush();
    },
    setPortraitOverrides(next) {
      portraitOverrides.value = clonePortraitOverrides(next);
      flush();
    },
    setPortraitCatalog(items) {
      batch(() => {
        portraitCatalog.value = [...items];
        if (selectedCharacterId.value !== null) {
          const exists = items.some((c) => c.entityId === selectedCharacterId.value);
          if (!exists) {
            selectedCharacterId.value = null;
          }
        }
      });
      flush();
    },
    setUpdateState(state) {
      updateState.value = { ...state };
      flush();
    },
    setDiagnostics(snap) {
      diagnostics.value = snap;
      flush();
    },
    setDiagnosticsHint(hint) {
      diagnosticsHint.value = hint;
      flush();
    },
    setLogFilter(filter) {
      logFilter.value = filter;
      flush();
    },
    setSearchQuery(query) {
      searchQuery.value = query;
      flush();
    },
    setSelectedCharacterId(entityId) {
      selectedCharacterId.value = entityId;
      flush();
    },
    setPortraitHint(hint) {
      portraitHint.value = hint;
      flush();
    },
    setPortraitUploading(uploading) {
      portraitUploading.value = uploading;
      flush();
    },
    setDataArchiveHint(hint) {
      dataArchiveHint.value = hint;
      flush();
    },
    setCacheHint(hint) {
      cacheHint.value = hint;
      flush();
    },
    setCacheClearing(clearing) {
      cacheClearing.value = clearing;
      flush();
    },
  };
}
