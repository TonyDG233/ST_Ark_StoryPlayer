import type { SkinExtensionSettings } from '../skin/skin';
import { ChoiceRow, TextFieldRow } from './controls';
import type { SettingsStore } from './settings-store';

export interface DirectorTabProps {
  readonly hidden: boolean;
  readonly store: SettingsStore;
  readonly onEmitExtSettings: (patch: Partial<SkinExtensionSettings>) => void;
}

const BILLING_HINT =
  'DeepSeek 官方等按 Token 计费 API 推荐「d0 零字典两阶段」（短楼单阶段直出、长楼自动先探索再清历史写稿，高命中 KV Cache）；按调用次数计额的反代可在下方高级调参中切换「全量直出 (full)」（默认 1 轮直出）。';

export function DirectorTab({ hidden, store, onEmitExtSettings }: DirectorTabProps) {
  const ext = store.extensionSettings.value;
  if (ext === null) {
    return null;
  }

  return (
    <div
      className="ark-sp-settings-pane ark-sp-set-section"
      data-ark-settings-pane="director"
      hidden={hidden}
    >
      <div className="ark-sp-set-heading">AI 导演基础配置</div>

      <TextFieldRow
        title="API Base URL（直连或代理地址）"
        fieldName="apiBase"
        inputType="text"
        placeholder="https://api.deepseek.com"
        value={ext.apiBase}
        onCommit={(apiBase) =>
          onEmitExtSettings({ apiBase: apiBase || 'https://api.deepseek.com' })
        }
      />

      <TextFieldRow
        title="模型名称（Model）"
        fieldName="model"
        inputType="text"
        placeholder="deepseek-flash"
        value={ext.model}
        onCommit={(model) => onEmitExtSettings({ model: model || 'deepseek-flash' })}
      />

      <TextFieldRow
        title="API Key（写入全局设置时自动混淆存储）"
        fieldName="apiKey"
        inputType="password"
        placeholder="sk-...（本地代理可留空）"
        value={ext.apiKey}
        onCommit={(apiKey) => onEmitExtSettings({ apiKey })}
        note={BILLING_HINT}
      />

      <ChoiceRow<'manual' | 'auto_prefetch' | 'auto_play'>
        title="导演触发模式"
        items={[
          { value: 'manual', label: '手动按需' },
          { value: 'auto_prefetch', label: '后台预导演' },
          { value: 'auto_play', label: '自动全屏' },
        ]}
        current={ext.triggerMode ?? 'manual'}
        onPick={(triggerMode) => onEmitExtSettings({ triggerMode })}
      />

      <ChoiceRow<'on' | 'off'>
        title="流式边写边播"
        items={[
          { value: 'on', label: '开启(首批先播)' },
          { value: 'off', label: '关闭(整楼写完再播)' },
        ]}
        current={ext.streamingPlayback !== false ? 'on' : 'off'}
        onPick={(val) => onEmitExtSettings({ streamingPlayback: val === 'on' })}
        note="开启后长楼阶段二第 1 批出稿即刻开播，后台继续无闪烁追加后续批次；若希望等全楼编完再统一开播可关闭。"
      />

      <details className="ark-sp-override-advanced ark-sp-director-advanced">
        <summary>高级引擎调参（索引模式、思考深度与分批阈值）</summary>
        <div className="ark-sp-director-advanced-body">
          <ChoiceRow<'d0' | 'full'>
            title="索引模式"
            items={[
              { value: 'd0', label: '零字典两阶段 (d0·默认)' },
              { value: 'full', label: '全量直出 (full)' },
            ]}
            current={ext.indexMode === 'full' ? 'full' : 'd0'}
            onPick={(indexMode) =>
              onEmitExtSettings({
                indexMode,
                maxAgentTurns: indexMode === 'full' ? 1 : 30,
              })
            }
          />

          <ChoiceRow<'' | 'low' | 'high' | 'max'>
            title="全局思考深度（作用于全会话所有阶段）"
            items={[
              { value: '', label: '默认(不传)' },
              { value: 'low', label: 'low' },
              { value: 'high', label: 'high' },
              { value: 'max', label: 'max' },
            ]}
            current={ext.reasoningEffort ?? ''}
            onPick={(reasoningEffort) => onEmitExtSettings({ reasoningEffort })}
          />

          <TextFieldRow
            title="最大 Agent 调用轮次（1–100，默认 30）"
            fieldName="maxAgentTurns"
            inputType="text"
            placeholder="30"
            value={String(ext.maxAgentTurns ?? 30)}
            onCommit={(raw) => {
              const parsed = Number.parseInt(raw, 10);
              if (Number.isFinite(parsed)) {
                onEmitExtSettings({ maxAgentTurns: Math.min(100, Math.max(1, parsed)) });
              }
            }}
          />

          <TextFieldRow
            title="上下文预算上限 Tokens（默认 400000，需不超模型服务端上限）"
            fieldName="maxContextTokens"
            inputType="text"
            placeholder="400000"
            value={String(ext.maxContextTokens ?? 400000)}
            onCommit={(raw) => {
              const parsed = Number.parseInt(raw, 10);
              if (Number.isFinite(parsed)) {
                onEmitExtSettings({
                  maxContextTokens: Math.min(1000000, Math.max(8000, parsed)),
                });
              }
            }}
          />

          <TextFieldRow
            title="单次输出上限 max_tokens（留空或 0 = 不限制，默认不传该字段）"
            fieldName="maxOutputTokens"
            inputType="text"
            placeholder="留空或 0 表示不限制"
            value={(ext.maxOutputTokens ?? 0) > 0 ? String(ext.maxOutputTokens) : ''}
            onCommit={(raw) => {
              if (raw.length === 0) {
                onEmitExtSettings({ maxOutputTokens: 0 });
                return;
              }
              const parsed = Number.parseInt(raw, 10);
              if (Number.isFinite(parsed)) {
                onEmitExtSettings({
                  maxOutputTokens: parsed <= 0 ? 0 : Math.min(384000, Math.max(256, parsed)),
                });
              }
            }}
          />

          <TextFieldRow
            title="双阶段起切字数阈值（默认 6000：≤6000 字单阶段直出，>6000 字先探索规划再清历史写稿；0=始终双阶段）"
            fieldName="twoStageThresholdChars"
            inputType="text"
            placeholder="6000"
            value={String(ext.twoStageThresholdChars ?? 6000)}
            onCommit={(raw) => {
              if (raw.length === 0) {
                onEmitExtSettings({ twoStageThresholdChars: 6000 });
                return;
              }
              const parsed = Number.parseInt(raw, 10);
              if (Number.isFinite(parsed)) {
                onEmitExtSettings({
                  twoStageThresholdChars: Math.min(100000, Math.max(0, parsed)),
                });
              }
            }}
          />

          <TextFieldRow
            title="阶段二单批最大字符数（默认 3200，可调 800–20000）"
            fieldName="stage2BatchMaxChars"
            inputType="text"
            placeholder="3200"
            value={String(ext.stage2BatchMaxChars ?? 3200)}
            onCommit={(raw) => {
              if (raw.length === 0) {
                onEmitExtSettings({ stage2BatchMaxChars: 3200 });
                return;
              }
              const parsed = Number.parseInt(raw, 10);
              if (Number.isFinite(parsed)) {
                onEmitExtSettings({
                  stage2BatchMaxChars: Math.min(20000, Math.max(800, parsed)),
                });
              }
            }}
          />

          <TextFieldRow
            title="阶段二单批最大自然段行数（默认 48，可调 10–200）"
            fieldName="stage2BatchMaxLines"
            inputType="text"
            placeholder="48"
            value={String(ext.stage2BatchMaxLines ?? 48)}
            onCommit={(raw) => {
              if (raw.length === 0) {
                onEmitExtSettings({ stage2BatchMaxLines: 48 });
                return;
              }
              const parsed = Number.parseInt(raw, 10);
              if (Number.isFinite(parsed)) {
                onEmitExtSettings({
                  stage2BatchMaxLines: Math.min(200, Math.max(10, parsed)),
                });
              }
            }}
          />

          <ChoiceRow<'off' | 'on'>
            title="实验：演出审查"
            items={[
              { value: 'off', label: '关闭(默认)' },
              { value: 'on', label: '开启(Warning 返工)' },
            ]}
            current={ext.experimentalStagingLint === true ? 'on' : 'off'}
            onPick={(val) => onEmitExtSettings({ experimentalStagingLint: val === 'on' })}
            note="实验项（默认关闭）：格式/结构 Error 始终自动修复；开启后在每批进入流式播放前额外检查暗幕/震动/精神冲击未闭合、连续 14 拍画面僵死、漏行、无效预设与未闭合斜体星号，发现问题最多返工 1 轮（不干涉人物站位创意）。"
          />
        </div>
      </details>
    </div>
  );
}
