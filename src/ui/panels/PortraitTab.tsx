import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  CustomPortraitAutoFrame,
  PortraitTransformOverride,
} from '../../core/compile/portrait-auto-frame';
import type {
  SkinExtensionSettings,
  SkinPortraitCharacterOption,
  SkinPortraitLock,
  SkinPortraitOverrides,
  SkinUploadedPortraitResult,
} from '../skin/skin';
import { CUSTOM_PORTRAIT_GEOMETRY } from '../sprites';
import { computeActorBox } from '../stage-layout';
import { ChoiceRow, ScopeSection } from './controls';
import type { SettingsStore } from './settings-store';

export interface PortraitTabProps {
  readonly hidden: boolean;
  readonly store: SettingsStore;
  readonly onEmitExtSettings: (patch: Partial<SkinExtensionSettings>) => void;
  readonly onPortraitOverridesChange?: (next: SkinPortraitOverrides) => void | Promise<void>;
  readonly onLoadPortraitCatalog?: () =>
    | Promise<readonly SkinPortraitCharacterOption[]>
    | readonly SkinPortraitCharacterOption[];
  readonly onUploadUserPortraitFile?: (
    file: File,
    options?: { readonly removeSolidBg?: boolean },
  ) => Promise<SkinUploadedPortraitResult> | SkinUploadedPortraitResult;
}

const PREVIEW_SCALE = 0.2;

const FRAMING_LABEL: Readonly<Record<CustomPortraitAutoFrame['framing'], string>> = {
  'full-body': '全身',
  'half-body': '半身',
  bust: '胸像',
};

const AI_PORTRAIT_PROMPT_TEMPLATE = `【中文提示词模板】
二次元视觉小说对话立绘，明日方舟厚涂机能风，单人正面略微侧身，膝上/大腿以上半身构图，头部与双肩完整留在画面内（勿切头顶），清晰轮廓，无光晕无地面投影，纯色无渐变绿幕背景 #00FF00（若角色服装含绿色请改为纯品红 #FF00FF 或纯白 #FFFFFF），禁止生成棋盘格背景。

[English Prompt Template]
anime visual novel character sprite, Arknights tactical cel-shaded style, single character, upper-body / thigh-up portrait, head and shoulders fully inside frame, crisp clean outline, no glow, no drop shadow, flat uniform chroma-key green background #00FF00 (use #FF00FF or pure white #FFFFFF if outfit has green), no checkerboard pattern.`;

function PortraitFramingEditor({
  targetKey,
  previewUrl,
  autoFrame,
  transform,
  onChange,
  onReset,
}: {
  readonly targetKey: string;
  readonly previewUrl: string | null;
  readonly autoFrame?: CustomPortraitAutoFrame;
  readonly transform?: PortraitTransformOverride;
  readonly onChange: (next: PortraitTransformOverride) => void;
  readonly onReset: () => void;
}) {
  const scale = transform?.scale ?? 1;
  const offsetX = transform?.offsetX ?? 0;
  const offsetY = transform?.offsetY ?? 0;
  const scalePct = Math.round(scale * 100);
  const sourceGeom = autoFrame ?? CUSTOM_PORTRAIT_GEOMETRY;
  const box = computeActorBox(sourceGeom, 'm', {
    scale,
    dx: offsetX,
    dy: offsetY,
  });

  return (
    <details className="ark-sp-framing-details" data-ark-framing-editor={targetKey}>
      <summary>位置与大小微调</summary>
      <div className="ark-sp-framing-body">
        <div className="ark-sp-framing-preview">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="立绘位置预览"
              className="ark-sp-framing-preview-img"
              style={{
                left: `${(box.left * PREVIEW_SCALE).toFixed(1)}px`,
                top: `${(box.top * PREVIEW_SCALE).toFixed(1)}px`,
                width: `${(box.width * PREVIEW_SCALE).toFixed(1)}px`,
                height: `${(box.height * PREVIEW_SCALE).toFixed(1)}px`,
              }}
            />
          ) : (
            <div className="ark-sp-framing-preview-empty">
              暂无预览图（拖动滑块仍将实时作用于舞台）
            </div>
          )}
          <svg
            className="ark-sp-framing-guides"
            viewBox="0 0 1280 720"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <rect x="0" y="140" width="1280" height="100" fill="rgba(255, 207, 40, 0.12)" />
            <line
              x1="0"
              y1="95"
              x2="1280"
              y2="95"
              stroke="rgba(255, 207, 40, 0.65)"
              strokeWidth="4"
              strokeDasharray="16 12"
            />
            <rect x="0" y="560" width="1280" height="160" fill="rgba(12, 13, 18, 0.62)" />
            <line
              x1="0"
              y1="560"
              x2="1280"
              y2="560"
              stroke="rgba(255, 255, 255, 0.35)"
              strokeWidth="3"
            />
          </svg>
        </div>

        <div className="ark-sp-framing-sliders">
          <label className="ark-sp-framing-slider">
            <span className="ark-sp-framing-slider-head">
              <span>缩放</span>
              <span>{`${scalePct}%`}</span>
            </span>
            <input
              type="range"
              min="50"
              max="200"
              step="1"
              value={scalePct}
              data-ark-framing-slider="scale"
              onInput={(event) => {
                const nextScale = Number(event.currentTarget.value) / 100;
                onChange({ scale: nextScale, offsetX, offsetY });
              }}
            />
          </label>

          <label className="ark-sp-framing-slider">
            <span className="ark-sp-framing-slider-head">
              <span>左右</span>
              <span>{`${offsetX >= 0 ? '+' : ''}${offsetX}px`}</span>
            </span>
            <input
              type="range"
              min="-300"
              max="300"
              step="5"
              value={offsetX}
              data-ark-framing-slider="offsetX"
              onInput={(event) => {
                const nextX = Number(event.currentTarget.value);
                onChange({ scale, offsetX: nextX, offsetY });
              }}
            />
          </label>

          <label className="ark-sp-framing-slider">
            <span className="ark-sp-framing-slider-head">
              <span>上下</span>
              <span>{`${offsetY >= 0 ? '+' : ''}${offsetY}px`}</span>
            </span>
            <input
              type="range"
              min="-300"
              max="300"
              step="5"
              value={offsetY}
              data-ark-framing-slider="offsetY"
              onInput={(event) => {
                const nextY = Number(event.currentTarget.value);
                onChange({ scale, offsetX, offsetY: nextY });
              }}
            />
          </label>
        </div>

        <div className="ark-sp-framing-actions">
          <span className="ark-sp-framing-meta">
            {autoFrame
              ? `自动构图：${FRAMING_LABEL[autoFrame.framing]} (${autoFrame.width}×${autoFrame.height})`
              : '默认参考框（舞台实时叠加）'}
          </span>
          <button
            type="button"
            className="ark-sp-override-rm"
            data-ark-framing-reset={targetKey}
            onClick={(event) => {
              event.stopPropagation();
              onReset();
            }}
          >
            重置
          </button>
        </div>
      </div>
    </details>
  );
}

function isDirectImageUrl(value: string): boolean {
  return /^(?:https?:\/\/|data:image\/|\/|blob:)/iu.test(value.trim());
}

function PortraitThumb({
  previewUrl,
  fallbackText,
  className,
  dataAttr,
}: {
  readonly previewUrl: string | null;
  readonly fallbackText: string;
  readonly className: string;
  readonly dataAttr?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImg = previewUrl !== null && previewUrl.length > 0 && failedUrl !== previewUrl;

  return (
    <div className={className} data-ark-portrait-preview={dataAttr}>
      {showImg ? (
        <img
          src={previewUrl}
          alt={fallbackText}
          loading="lazy"
          className="ark-sp-portrait-thumb-img"
          onError={() => setFailedUrl(previewUrl)}
        />
      ) : (
        <span className="ark-sp-portrait-thumb-fallback">{fallbackText}</span>
      )}
    </div>
  );
}

export function PortraitTab({
  hidden,
  store,
  onEmitExtSettings,
  onPortraitOverridesChange,
  onLoadPortraitCatalog,
  onUploadUserPortraitFile,
}: PortraitTabProps) {
  const ext = store.extensionSettings.value;
  const overrides = store.portraitOverrides.value;
  const catalog = store.portraitCatalog.value;
  const searchQuery = store.searchQuery.value;
  const selectedCharacterId = store.selectedCharacterId.value;
  const portraitHint = store.portraitHint.value;
  const portraitUploading = store.portraitUploading.value;

  const catalogLoadingRef = useRef(false);
  const pendingUploadTargetCharRef = useRef<string | null>(null);
  const userFileInputRef = useRef<HTMLInputElement | null>(null);
  const userManualInputRef = useRef<HTMLInputElement | null>(null);
  const charFileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lockNameInputRef = useRef<HTMLInputElement | null>(null);
  const lockModeSelectRef = useRef<HTMLSelectElement | null>(null);
  const lockPackInputRef = useRef<HTMLInputElement | null>(null);
  const [manualLockMode, setManualLockMode] = useState<'bind' | 'none'>('bind');
  const [removeSolidBg, setRemoveSolidBg] = useState(false);
  const [promptCopyTip, setPromptCopyTip] = useState('');

  const nextUserVal = overrides.userCustomPortraitId ?? '';
  useEffect(() => {
    const el = userManualInputRef.current;
    if (el !== null && el.value !== nextUserVal) {
      el.value = nextUserVal;
    }
  }, [nextUserVal]);

  useEffect(() => {
    const el = searchInputRef.current;
    if (el !== null && el.value !== searchQuery) {
      el.value = searchQuery;
    }
  }, [searchQuery]);

  if (ext === null) {
    return null;
  }

  const findCatalogFormMeta = (
    packId: string,
  ): {
    readonly charName: string;
    readonly label: string;
    readonly previewUrl: string | null;
  } | null => {
    const lower = packId.trim().toLowerCase();
    if (lower.length === 0) return null;
    for (const ch of catalog) {
      for (const form of ch.forms) {
        if (form.packId.toLowerCase() === lower) {
          return { charName: ch.name, label: form.label, previewUrl: form.previewUrl };
        }
      }
    }
    return null;
  };

  const describeBoundPortrait = (
    raw: string,
  ): { readonly text: string; readonly previewUrl: string | null } => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return { text: '默认：按博士 / 无立绘规则', previewUrl: null };
    }
    if (trimmed.startsWith('/user/files/')) {
      return { text: '本地上传图片（酒馆持久化文件）', previewUrl: trimmed };
    }
    if (trimmed.startsWith('data:image/')) {
      return { text: '本地上传图片（本聊内嵌保存）', previewUrl: trimmed };
    }
    if (isDirectImageUrl(trimmed)) {
      return { text: '自定义图片链接', previewUrl: trimmed };
    }
    const meta = findCatalogFormMeta(trimmed);
    if (meta !== null) {
      return { text: `${meta.charName} · ${meta.label}`, previewUrl: meta.previewUrl };
    }
    return { text: trimmed, previewUrl: null };
  };

  const uploadPortraitFile = async (file: File): Promise<SkinUploadedPortraitResult> => {
    if (onUploadUserPortraitFile !== undefined) {
      return await Promise.resolve(onUploadUserPortraitFile(file, { removeSolidBg }));
    }
    if (typeof FileReader !== 'undefined') {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
            resolve(reader.result);
          } else {
            reject(new Error('所选文件不是有效的图片'));
          }
        };
        reader.onerror = () => reject(new Error('读取本地图片失败'));
        reader.readAsDataURL(file);
      });
      return { url: dataUrl, storage: 'data-url' };
    }
    throw new Error('当前环境不支持读取本地图片');
  };

  const emitPortraitOverrides = (next: SkinPortraitOverrides, tip: string): void => {
    const cur = store.portraitOverrides.value;
    const autoFrames = next.portraitAutoFrames ?? cur.portraitAutoFrames;
    const transforms = next.portraitTransforms ?? cur.portraitTransforms;
    const normalized: SkinPortraitOverrides = {
      ...(next.userCustomPortraitId ? { userCustomPortraitId: next.userCustomPortraitId } : {}),
      characterLocks: { ...next.characterLocks },
      ...(autoFrames && Object.keys(autoFrames).length > 0
        ? { portraitAutoFrames: { ...autoFrames } }
        : {}),
      ...(transforms && Object.keys(transforms).length > 0
        ? { portraitTransforms: { ...transforms } }
        : {}),
    };
    store.setPortraitOverrides(normalized);
    void Promise.resolve(onPortraitOverridesChange?.(normalized))
      .then(() => {
        if (tip.length > 0) {
          store.setPortraitHint(tip);
        }
      })
      .catch(() => {
        store.setPortraitHint('保存立绘锁定失败');
      });
  };

  const updatePortraitTransform = (key: string, nextTransform: PortraitTransformOverride): void => {
    const cur = store.portraitOverrides.value;
    emitPortraitOverrides(
      {
        ...(cur.userCustomPortraitId ? { userCustomPortraitId: cur.userCustomPortraitId } : {}),
        characterLocks: { ...cur.characterLocks },
        ...(cur.portraitAutoFrames ? { portraitAutoFrames: { ...cur.portraitAutoFrames } } : {}),
        portraitTransforms: {
          ...(cur.portraitTransforms ?? {}),
          [key]: nextTransform,
        },
      },
      '',
    );
  };

  const resetPortraitTransform = (key: string): void => {
    const cur = store.portraitOverrides.value;
    const nextTransforms: Record<string, PortraitTransformOverride> = {
      ...(cur.portraitTransforms ?? {}),
    };
    delete nextTransforms[key];
    emitPortraitOverrides(
      {
        ...(cur.userCustomPortraitId ? { userCustomPortraitId: cur.userCustomPortraitId } : {}),
        characterLocks: { ...cur.characterLocks },
        ...(cur.portraitAutoFrames ? { portraitAutoFrames: { ...cur.portraitAutoFrames } } : {}),
        portraitTransforms: nextTransforms,
      },
      '已重置该立绘的位置与缩放微调',
    );
  };

  const ensurePortraitCatalogLoaded = (): void => {
    if (catalog.length > 0 || catalogLoadingRef.current || onLoadPortraitCatalog === undefined) {
      return;
    }
    catalogLoadingRef.current = true;
    store.setPortraitHint('正在加载干员/NPC 立绘目录…');
    void Promise.resolve(onLoadPortraitCatalog())
      .then((items) => {
        catalogLoadingRef.current = false;
        store.setPortraitHint('');
        store.setPortraitCatalog(items);
      })
      .catch(() => {
        catalogLoadingRef.current = false;
        store.setPortraitHint('加载立绘目录失败，可展开下方高级栏手动绑定');
      });
  };

  const bindCharacterLock = (charName: string, rule: SkinPortraitLock, labelText: string): void => {
    const cur = store.portraitOverrides.value;
    const nextLocks: Record<string, SkinPortraitLock> = {
      ...cur.characterLocks,
      [charName]: rule,
    };
    store.setSelectedCharacterId(null);
    store.setSearchQuery('');
    emitPortraitOverrides(
      {
        ...(cur.userCustomPortraitId ? { userCustomPortraitId: cur.userCustomPortraitId } : {}),
        characterLocks: nextLocks,
      },
      `已锁定「${charName}」→ ${labelText}（重播或下一楼生效）`,
    );
  };

  const rawQuery = searchQuery.trim();
  const qLower = rawQuery.toLowerCase();
  const topMatches: SkinPortraitCharacterOption[] = [];
  if (rawQuery.length > 0) {
    const scored: Array<{ readonly item: SkinPortraitCharacterOption; readonly score: number }> =
      [];
    for (const item of catalog) {
      const nameLower = item.name.toLowerCase();
      let score = 0;
      if (nameLower === qLower) {
        score = 100;
      } else if (nameLower.startsWith(qLower)) {
        score = 80;
      } else if (nameLower.includes(qLower)) {
        score = 60;
      } else if (item.aliases.some((a) => a.toLowerCase() === qLower)) {
        score = 75;
      } else if (item.aliases.some((a) => a.toLowerCase().includes(qLower))) {
        score = 45;
      } else if (item.forms.some((f) => f.label.toLowerCase().includes(qLower))) {
        score = 30;
      }
      if (score > 0) {
        scored.push({ item, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || b.item.forms.length - a.item.forms.length);
    for (const entry of scored.slice(0, 8)) {
      topMatches.push(entry.item);
    }
  }
  const hasExactNameMatch = topMatches.some((item) => item.name.toLowerCase() === qLower);
  const selectedCharacter =
    selectedCharacterId !== null
      ? (catalog.find((c) => c.entityId === selectedCharacterId) ?? null)
      : null;

  const userDesc = describeBoundPortrait(nextUserVal);
  const lockEntries = Object.entries(overrides.characterLocks);

  return (
    <div
      className="ark-sp-settings-pane ark-sp-set-section"
      data-ark-settings-pane="portraits"
      hidden={hidden}
    >
      {onPortraitOverridesChange !== undefined ? (
        <ScopeSection
          title="本聊立绘锁定与主角外观"
          badge="本聊作用域 · 仅作用于当前聊天"
          scope="chat"
        >
          {/* 1. {{user}} 专属立绘 */}
          <div className="ark-sp-set-row">
            <div className="ark-sp-set-label">{'{{user}} 专属立绘（主角外观）'}</div>
            <div className="ark-sp-portrait-user-card">
              <PortraitThumb
                previewUrl={userDesc.previewUrl}
                fallbackText={nextUserVal.length > 0 ? '立绘' : '默认'}
                className="ark-sp-portrait-thumb"
                dataAttr="user"
              />
              <div className="ark-sp-portrait-user-meta">
                <div className="ark-sp-portrait-user-status">{userDesc.text}</div>
                <div className="ark-sp-portrait-user-actions">
                  <button
                    type="button"
                    className="ark-sp-set-action"
                    data-ark-action="upload-user-portrait"
                    disabled={portraitUploading}
                    onClick={(event) => {
                      event.stopPropagation();
                      userFileInputRef.current?.click();
                    }}
                  >
                    上传本地图片
                  </button>
                  <button
                    type="button"
                    className="ark-sp-override-rm"
                    data-ark-action="clear-user-portrait"
                    hidden={nextUserVal.length === 0}
                    onClick={(event) => {
                      event.stopPropagation();
                      emitPortraitOverrides(
                        { characterLocks: { ...store.portraitOverrides.value.characterLocks } },
                        '已恢复 {{user}} 默认立绘规则（重播或下一楼生效）',
                      );
                    }}
                  >
                    恢复默认
                  </button>
                  <input
                    ref={userFileInputRef}
                    type="file"
                    accept="image/png,image/webp,image/jpeg,image/gif"
                    hidden
                    data-ark-portrait-upload="user"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (!file) return;
                      store.setPortraitUploading(true);
                      store.setPortraitHint('正在处理并保存本地立绘图片…');
                      void uploadPortraitFile(file)
                        .then((res) => {
                          const cur = store.portraitOverrides.value;
                          const storageLabel =
                            res.storage === 'tavern-files'
                              ? '已持久化到酒馆文件目录'
                              : '已压缩并内嵌保存到本聊存档';
                          const autoNote = res.autoFrame
                            ? `，已自动去透明边并按${FRAMING_LABEL[res.autoFrame.framing]}构图对齐半身比例`
                            : '';
                          const bgNote = res.bgRemoved ? '（已自动去纯色底）' : '';
                          emitPortraitOverrides(
                            {
                              userCustomPortraitId: res.url,
                              characterLocks: { ...cur.characterLocks },
                              ...(res.autoFrame
                                ? {
                                    portraitAutoFrames: {
                                      ...(cur.portraitAutoFrames ?? {}),
                                      [res.url]: res.autoFrame,
                                    },
                                  }
                                : {}),
                            },
                            `已保存 {{user}} 专属立绘${bgNote}（${storageLabel}${autoNote}）`,
                          );
                        })
                        .catch((err) => {
                          store.setPortraitHint(
                            `上传失败：${err instanceof Error ? err.message : String(err)}`,
                          );
                        })
                        .finally(() => {
                          store.setPortraitUploading(false);
                        });
                    }}
                  />
                </div>
                <label className="ark-sp-solid-bg-toggle">
                  <input
                    type="checkbox"
                    checked={removeSolidBg}
                    data-ark-portrait-option="remove-solid-bg"
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => {
                      setRemoveSolidBg(event.currentTarget.checked);
                    }}
                  />
                  <span>纯色背景一键去底（AI 绿幕/白底生图适用）</span>
                </label>
              </div>
            </div>

            <div className="ark-sp-portrait-framing-slot" data-ark-slot="custom-portrait-framing">
              {nextUserVal.length > 0 ? (
                <PortraitFramingEditor
                  targetKey="__user__"
                  previewUrl={userDesc.previewUrl}
                  {...(overrides.portraitAutoFrames?.[nextUserVal]
                    ? { autoFrame: overrides.portraitAutoFrames[nextUserVal] }
                    : {})}
                  {...((overrides.portraitTransforms?.[nextUserVal] ??
                  overrides.portraitTransforms?.__user__)
                    ? {
                        transform:
                          overrides.portraitTransforms?.[nextUserVal] ??
                          overrides.portraitTransforms?.__user__,
                      }
                    : {})}
                  onChange={(t) => updatePortraitTransform(nextUserVal, t)}
                  onReset={() => resetPortraitTransform(nextUserVal)}
                />
              ) : null}
            </div>

            <details className="ark-sp-override-advanced">
              <summary>高级：手动填写立绘 ID 或外链 URL</summary>
              <div className="ark-sp-override-bar">
                <input
                  ref={userManualInputRef}
                  type="text"
                  className="ark-sp-set-input"
                  data-ark-portrait-override="user"
                  placeholder="如 avg_npc_048 或 https://.../portrait.png"
                  defaultValue={nextUserVal}
                  spellcheck={false}
                  onClick={(event) => event.stopPropagation()}
                />
                <button
                  type="button"
                  className="ark-sp-set-action"
                  data-ark-action="save-user-portrait"
                  onClick={(event) => {
                    event.stopPropagation();
                    const val = userManualInputRef.current?.value.trim() ?? '';
                    emitPortraitOverrides(
                      {
                        ...(val.length > 0 ? { userCustomPortraitId: val } : {}),
                        characterLocks: { ...store.portraitOverrides.value.characterLocks },
                      },
                      val.length > 0
                        ? `已保存玩家专属立绘：${val}`
                        : '已清除玩家专属立绘（恢复默认规则）',
                    );
                  }}
                >
                  保存
                </button>
              </div>
            </details>
          </div>

          {/* 2. 角色立绘锁定 */}
          <div className="ark-sp-set-row">
            <div className="ark-sp-set-label">
              角色立绘锁定（按中文名搜索立绘形态，或绑定本地图片 / 强制无立绘）
            </div>
            <input
              ref={searchInputRef}
              type="search"
              className="ark-sp-set-input"
              data-ark-portrait-lock="search"
              placeholder="搜索角色名或别称（如 苇草、阿米娅、凯尔希），或输入 OC 名…"
              autocomplete="off"
              spellcheck={false}
              defaultValue={searchQuery}
              onClick={(event) => event.stopPropagation()}
              onFocus={() => {
                ensurePortraitCatalogLoaded();
              }}
              onInput={(event) => {
                ensurePortraitCatalogLoaded();
                store.setSearchQuery(event.currentTarget.value);
              }}
            />

            <input
              ref={charFileInputRef}
              type="file"
              accept="image/png,image/webp,image/jpeg,image/gif"
              hidden
              data-ark-portrait-upload="character"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                const targetChar = pendingUploadTargetCharRef.current;
                event.currentTarget.value = '';
                pendingUploadTargetCharRef.current = null;
                if (!file || !targetChar) return;
                store.setPortraitHint(`正在为「${targetChar}」保存本地立绘图片…`);
                void uploadPortraitFile(file)
                  .then((res) => {
                    const cur = store.portraitOverrides.value;
                    const nextLocks: Record<string, SkinPortraitLock> = {
                      ...cur.characterLocks,
                      [targetChar]: { mode: 'bind', packId: res.url },
                    };
                    const autoNote = res.autoFrame
                      ? `，已自动去透明边并按${FRAMING_LABEL[res.autoFrame.framing]}构图对齐半身比例`
                      : '';
                    const bgNote = res.bgRemoved ? '（已自动去纯色底）' : '';
                    store.setSelectedCharacterId(null);
                    store.setSearchQuery('');
                    emitPortraitOverrides(
                      {
                        ...(cur.userCustomPortraitId
                          ? { userCustomPortraitId: cur.userCustomPortraitId }
                          : {}),
                        characterLocks: nextLocks,
                        ...(res.autoFrame
                          ? {
                              portraitAutoFrames: {
                                ...(cur.portraitAutoFrames ?? {}),
                                [res.url]: res.autoFrame,
                              },
                            }
                          : {}),
                      },
                      `已为「${targetChar}」绑定本地上传立绘${bgNote}${autoNote}`,
                    );
                  })
                  .catch((err) => {
                    store.setPortraitHint(
                      `上传失败：${err instanceof Error ? err.message : String(err)}`,
                    );
                  });
              }}
            />

            <div
              className="ark-sp-portrait-search-results"
              hidden={rawQuery.length === 0 || selectedCharacter !== null}
            >
              {topMatches.map((item) => {
                const aliasPreview = item.aliases.slice(0, 2).join(' / ');
                const subText =
                  aliasPreview.length > 0
                    ? `${item.forms.length} 种形态 · ${aliasPreview}`
                    : `${item.forms.length} 种形态`;
                return (
                  <button
                    key={item.entityId}
                    type="button"
                    className="ark-sp-portrait-search-item"
                    data-ark-portrait-candidate={item.name}
                    onClick={(event) => {
                      event.stopPropagation();
                      store.setSelectedCharacterId(item.entityId);
                    }}
                  >
                    <PortraitThumb
                      previewUrl={item.forms[0]?.previewUrl ?? null}
                      fallbackText={item.name.slice(0, 1)}
                      className="ark-sp-portrait-mini-thumb"
                    />
                    <div className="ark-sp-portrait-search-info">
                      <span className="ark-sp-portrait-search-name">{item.name}</span>
                      <span className="ark-sp-portrait-search-sub">{subText}</span>
                    </div>
                  </button>
                );
              })}

              {rawQuery.length > 0 && !hasExactNameMatch ? (
                <div className="ark-sp-portrait-custom-actions">
                  <button
                    type="button"
                    className="ark-sp-set-action"
                    data-ark-action="upload-custom-character-portrait"
                    onClick={(event) => {
                      event.stopPropagation();
                      pendingUploadTargetCharRef.current = rawQuery;
                      charFileInputRef.current?.click();
                    }}
                  >
                    {`为「${rawQuery}」上传本地立绘`}
                  </button>
                  <button
                    type="button"
                    className="ark-sp-override-rm"
                    data-ark-action="lock-custom-character-none"
                    onClick={(event) => {
                      event.stopPropagation();
                      bindCharacterLock(rawQuery, { mode: 'none' }, '强制无立绘');
                    }}
                  >
                    {`锁定「${rawQuery}」无立绘`}
                  </button>
                </div>
              ) : null}
            </div>

            <div className="ark-sp-portrait-form-picker" hidden={selectedCharacter === null}>
              {selectedCharacter !== null ? (
                <>
                  <div className="ark-sp-portrait-picker-head">
                    <span>{`选择「${selectedCharacter.name}」的立绘形态`}</span>
                    <button
                      type="button"
                      className="ark-sp-override-rm"
                      onClick={(event) => {
                        event.stopPropagation();
                        store.setSelectedCharacterId(null);
                      }}
                    >
                      收起
                    </button>
                  </div>
                  <div className="ark-sp-portrait-form-grid">
                    {selectedCharacter.forms.map((form) => {
                      const existingLock = overrides.characterLocks[selectedCharacter.name];
                      const active =
                        existingLock?.mode === 'bind' && existingLock.packId === form.packId;
                      return (
                        <button
                          key={form.packId}
                          type="button"
                          className={`ark-sp-portrait-form-card${active ? ' ark-sp-set-on' : ''}`}
                          data-ark-form-pack={form.packId}
                          onClick={(event) => {
                            event.stopPropagation();
                            bindCharacterLock(
                              selectedCharacter.name,
                              { mode: 'bind', packId: form.packId },
                              form.label,
                            );
                          }}
                        >
                          <PortraitThumb
                            previewUrl={form.previewUrl}
                            fallbackText={selectedCharacter.name.slice(0, 2)}
                            className="ark-sp-portrait-form-thumb"
                          />
                          <span className="ark-sp-portrait-form-label">{form.label}</span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      className={`ark-sp-portrait-form-card ark-sp-portrait-form-special${
                        overrides.characterLocks[selectedCharacter.name]?.mode === 'none'
                          ? ' ark-sp-set-on'
                          : ''
                      }`}
                      data-ark-form-mode="none"
                      onClick={(event) => {
                        event.stopPropagation();
                        bindCharacterLock(selectedCharacter.name, { mode: 'none' }, '强制无立绘');
                      }}
                    >
                      <PortraitThumb
                        previewUrl={null}
                        fallbackText="无"
                        className="ark-sp-portrait-form-thumb"
                      />
                      <span className="ark-sp-portrait-form-label">强制无立绘</span>
                    </button>

                    <button
                      type="button"
                      className="ark-sp-portrait-form-card ark-sp-portrait-form-special"
                      data-ark-form-mode="upload"
                      onClick={(event) => {
                        event.stopPropagation();
                        pendingUploadTargetCharRef.current = selectedCharacter.name;
                        charFileInputRef.current?.click();
                      }}
                    >
                      <PortraitThumb
                        previewUrl={null}
                        fallbackText="+图"
                        className="ark-sp-portrait-form-thumb"
                      />
                      <span className="ark-sp-portrait-form-label">上传本地图</span>
                    </button>
                  </div>
                </>
              ) : null}
            </div>

            <ul className="ark-sp-override-list">
              {lockEntries.length === 0 ? (
                <li className="ark-sp-override-empty">当前聊天未设置角色立绘锁定</li>
              ) : (
                lockEntries.map(([charName, rule]) => {
                  const boundDesc =
                    rule.mode === 'bind' ? describeBoundPortrait(rule.packId) : null;
                  return (
                    <li
                      key={charName}
                      className="ark-sp-override-item"
                      data-ark-lock-key={charName}
                    >
                      <div className="ark-sp-override-item-row">
                        <div className="ark-sp-override-item-main">
                          <PortraitThumb
                            previewUrl={boundDesc?.previewUrl ?? null}
                            fallbackText={rule.mode === 'bind' ? charName.slice(0, 1) : '无'}
                            className="ark-sp-portrait-mini-thumb"
                          />
                          <span className="ark-sp-override-item-label">
                            {rule.mode === 'bind'
                              ? `${charName} → ${boundDesc?.text ?? rule.packId}`
                              : `${charName} → 强制无立绘`}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="ark-sp-override-rm"
                          onClick={(event) => {
                            event.stopPropagation();
                            const cur = store.portraitOverrides.value;
                            const nextLocks = { ...cur.characterLocks };
                            delete nextLocks[charName];
                            emitPortraitOverrides(
                              {
                                ...(cur.userCustomPortraitId
                                  ? { userCustomPortraitId: cur.userCustomPortraitId }
                                  : {}),
                                characterLocks: nextLocks,
                              },
                              `已移除「${charName}」的立绘锁定`,
                            );
                          }}
                        >
                          移除
                        </button>
                      </div>
                      {rule.mode === 'bind' ? (
                        <PortraitFramingEditor
                          targetKey={rule.packId}
                          previewUrl={boundDesc?.previewUrl ?? null}
                          {...(overrides.portraitAutoFrames?.[rule.packId]
                            ? { autoFrame: overrides.portraitAutoFrames[rule.packId] }
                            : {})}
                          {...(overrides.portraitTransforms?.[rule.packId]
                            ? { transform: overrides.portraitTransforms[rule.packId] }
                            : {})}
                          onChange={(t) => updatePortraitTransform(rule.packId, t)}
                          onReset={() => resetPortraitTransform(rule.packId)}
                        />
                      ) : null}
                    </li>
                  );
                })
              )}
            </ul>

            <details className="ark-sp-override-advanced">
              <summary>高级：手动填写角色名与 packId / URL</summary>
              <div className="ark-sp-override-form">
                <input
                  ref={lockNameInputRef}
                  type="text"
                  className="ark-sp-set-input"
                  data-ark-portrait-lock="name"
                  placeholder="角色名（如 苇草）"
                  onClick={(event) => event.stopPropagation()}
                />
                <select
                  ref={lockModeSelectRef}
                  className="ark-sp-set-select"
                  data-ark-portrait-lock="mode"
                  value={manualLockMode}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    setManualLockMode(event.currentTarget.value === 'none' ? 'none' : 'bind');
                  }}
                >
                  <option value="bind">绑定立绘</option>
                  <option value="none">无立绘</option>
                </select>
                <input
                  ref={lockPackInputRef}
                  type="text"
                  className="ark-sp-set-input"
                  data-ark-portrait-lock="packId"
                  placeholder="packId 或 URL"
                  spellcheck={false}
                  disabled={manualLockMode === 'none'}
                  onClick={(event) => event.stopPropagation()}
                />
                <button
                  type="button"
                  className="ark-sp-set-action"
                  data-ark-action="add-character-lock"
                  onClick={(event) => {
                    event.stopPropagation();
                    const name = lockNameInputRef.current?.value.trim() ?? '';
                    if (name.length === 0) {
                      store.setPortraitHint('请填写角色名');
                      return;
                    }
                    const mode =
                      (lockModeSelectRef.current?.value ?? manualLockMode) === 'none'
                        ? 'none'
                        : 'bind';
                    const packId = lockPackInputRef.current?.value.trim() ?? '';
                    if (mode === 'bind' && packId.length === 0) {
                      store.setPortraitHint('绑定模式需填写 packId 或图片 URL');
                      return;
                    }
                    const cur = store.portraitOverrides.value;
                    const nextLocks: Record<string, SkinPortraitLock> = {
                      ...cur.characterLocks,
                      [name]: mode === 'none' ? { mode: 'none' } : { mode: 'bind', packId },
                    };
                    if (lockNameInputRef.current) lockNameInputRef.current.value = '';
                    if (lockPackInputRef.current) lockPackInputRef.current.value = '';
                    emitPortraitOverrides(
                      {
                        ...(cur.userCustomPortraitId
                          ? { userCustomPortraitId: cur.userCustomPortraitId }
                          : {}),
                        characterLocks: nextLocks,
                      },
                      mode === 'none'
                        ? `已锁定「${name}」为无立绘`
                        : `已锁定「${name}」→ ${packId}`,
                    );
                  }}
                >
                  添加
                </button>
              </div>
            </details>

            <div className="ark-sp-set-hint">{portraitHint}</div>
          </div>

          <details className="ark-sp-override-advanced ark-sp-ai-prompt-guide">
            <summary>AI 生图透明底立绘制作指南与提示词模板</summary>
            <div className="ark-sp-ai-prompt-body">
              <ul className="ark-sp-ai-prompt-tips">
                <li>
                  切勿直接向 Gemini / GPT /
                  即梦等生图模型要求“透明背景”（极易画出不透明假灰白棋盘格）；请要求
                  <strong>无阴影纯绿幕 #00FF00</strong>
                  （角色服装含绿色请换 <strong>#FF00FF</strong> 或纯白 <strong>#FFFFFF</strong>
                  ），上传时勾选上方「纯色背景一键去底」。
                </li>
                <li>
                  推荐<strong>膝上/大腿以上半身立绘</strong>
                  （全身图也会自动裁透明边并放大对齐半身比例，但半身构图面部清晰度更高）。
                </li>
              </ul>
              <pre className="ark-sp-ai-prompt-pre">{AI_PORTRAIT_PROMPT_TEMPLATE}</pre>
              <div className="ark-sp-ai-prompt-actions">
                <button
                  type="button"
                  className="ark-sp-set-action"
                  data-ark-action="copy-ai-portrait-prompt"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (
                      typeof navigator !== 'undefined' &&
                      navigator.clipboard &&
                      typeof navigator.clipboard.writeText === 'function'
                    ) {
                      void navigator.clipboard
                        .writeText(AI_PORTRAIT_PROMPT_TEMPLATE)
                        .then(() => setPromptCopyTip('已复制中英提示词模板到剪贴板'))
                        .catch(() => setPromptCopyTip('剪贴板写入受限，请手动选中上方文本复制'));
                    } else {
                      setPromptCopyTip('当前环境不支持自动复制，请手动选中上方文本复制');
                    }
                  }}
                >
                  复制模板
                </button>
                {promptCopyTip ? <span className="ark-sp-set-hint">{promptCopyTip}</span> : null}
              </div>
            </div>
          </details>
        </ScopeSection>
      ) : null}

      {/* 全局立绘与资产规则 */}
      <ScopeSection title="全局立绘与资产规则" badge="全局生效" scope="global">
        <ChoiceRow<'annotate' | 'lock' | 'off'>
          title="世界书立绘形态联动"
          items={[
            { value: 'annotate', label: '软标注(默认)' },
            { value: 'lock', label: '直接锁定' },
            { value: 'off', label: '关闭' },
          ]}
          current={ext.worldbookPortraitMode ?? 'annotate'}
          onPick={(worldbookPortraitMode) => onEmitExtSettings({ worldbookPortraitMode })}
        />
        <ChoiceRow<'on' | 'off'>
          title="{{user}} 宏绑定"
          items={[
            { value: 'on', label: '自动绑定' },
            { value: 'off', label: '默认博士' },
          ]}
          current={ext.bindUserMacro !== false ? 'on' : 'off'}
          onPick={(val) => onEmitExtSettings({ bindUserMacro: val === 'on' })}
        />
        <ChoiceRow<'on' | 'off'>
          title="PRTS 线上资产"
          items={[
            { value: 'on', label: '开启' },
            { value: 'off', label: '仅本地/占位' },
          ]}
          current={ext.prtsOnlineAssets !== false ? 'on' : 'off'}
          onPick={(val) => onEmitExtSettings({ prtsOnlineAssets: val === 'on' })}
        />
        <ChoiceRow<'on' | 'off'>
          title="PRTS Wiki 未标素材检索"
          items={[
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ]}
          current={ext.enablePrtsWikiSearch !== false ? 'on' : 'off'}
          onPick={(val) => onEmitExtSettings({ enablePrtsWikiSearch: val === 'on' })}
        />
      </ScopeSection>
    </div>
  );
}
