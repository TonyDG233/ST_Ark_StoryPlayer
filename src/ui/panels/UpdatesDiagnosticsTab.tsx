import type {
  SkinDiagnosticLogLine,
  SkinDiagnosticMetric,
  SkinExtensionSettings,
} from '../skin/skin';
import { ChoiceRow } from './controls';
import type { SettingsLogFilter, SettingsStore } from './settings-store';

export interface UpdatesDiagnosticsTabProps {
  readonly hidden: boolean;
  readonly doc: Document;
  readonly store: SettingsStore;
  readonly onEmitExtSettings: (patch: Partial<SkinExtensionSettings>) => void;
  readonly onCheckUpdates?: () => void;
  readonly onApplyUpdate?: () => void;
  readonly onRefreshDiagnostics: () => void;
  readonly onRefreshFloorButton?: () => number | null;
}

function matchesLogFilter(
  level: SkinDiagnosticLogLine['level'],
  filter: SettingsLogFilter,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'debug') return level === 'debug';
  if (filter === 'warn') return level === 'warn' || level === 'error';
  return level !== 'debug';
}

function MetricGroupCard({
  title,
  metrics,
}: {
  readonly title: string;
  readonly metrics: readonly SkinDiagnosticMetric[];
}) {
  if (metrics.length === 0) return null;
  return (
    <div className="ark-sp-diag-card">
      <div className="ark-sp-diag-card-title">{title}</div>
      {metrics.map((metric, idx) => (
        <div key={`${metric.label}-${idx}`} className="ark-sp-diag-row">
          <span>{metric.label}</span>
          <code>{metric.value}</code>
        </div>
      ))}
    </div>
  );
}

const LOG_FILTER_SPECS: readonly { readonly key: SettingsLogFilter; readonly label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'info', label: 'INFO+' },
  { key: 'warn', label: 'WARN+' },
  { key: 'debug', label: 'DEBUG' },
];

export function UpdatesDiagnosticsTab({
  hidden,
  doc,
  store,
  onEmitExtSettings,
  onCheckUpdates,
  onApplyUpdate,
  onRefreshDiagnostics,
  onRefreshFloorButton,
}: UpdatesDiagnosticsTabProps) {
  const ext = store.extensionSettings.value;
  const updateState = store.updateState.value;
  const snap = store.diagnostics.value;
  const diagHint = store.diagnosticsHint.value;
  const logFilter = store.logFilter.value;

  if (ext === null) {
    return null;
  }

  const verLabel = updateState.currentVersion.startsWith('v')
    ? updateState.currentVersion
    : `v${updateState.currentVersion}`;
  const statusText =
    updateState.message && updateState.message.trim().length > 0
      ? updateState.message.trim()
      : updateState.status === 'checking'
        ? '正在检查更新…'
        : updateState.status === 'up-to-date'
          ? '当前已是最新版本'
          : updateState.status === 'available'
            ? `发现新版本 v${updateState.latestVersion ?? ''}`
            : updateState.status === 'updating'
              ? '正在更新，请勿关闭页面…'
              : '点击「检查更新」获取最新版本';

  const changelogItems = (updateState.changelog ?? []).slice(0, 6);
  const showChangelog = updateState.status === 'available' && changelogItems.length > 0;
  const busy = updateState.status === 'checking' || updateState.status === 'updating';
  const hideApplyBtn = updateState.status !== 'available' && updateState.status !== 'updating';

  const traces = snap?.traces ?? [];
  const recentLogs = snap
    ? snap.logs
        .filter((item) => matchesLogFilter(item.level, logFilter))
        .slice(-80)
        .reverse()
    : [];

  return (
    <div
      className="ark-sp-settings-pane ark-sp-diag-section"
      data-ark-settings-pane="diagnostics"
      hidden={hidden}
    >
      {/* 顶部：版本与更新卡 */}
      <div className="ark-sp-update-card">
        <div className="ark-sp-set-heading">版本与更新</div>
        <div className="ark-sp-update-meta" data-update-status={updateState.status}>
          {`当前版本 ${verLabel} · ${statusText}`}
        </div>
        <ul className="ark-sp-update-changelog" hidden={!showChangelog}>
          {showChangelog
            ? changelogItems.map((item, idx) => <li key={`${idx}-${item}`}>{item}</li>)
            : null}
        </ul>
        <ChoiceRow<'on' | 'off'>
          title="启动时静默检查更新"
          items={[
            { value: 'on', label: '开启' },
            { value: 'off', label: '关闭' },
          ]}
          current={ext.autoCheckUpdates !== false ? 'on' : 'off'}
          onPick={(val) => onEmitExtSettings({ autoCheckUpdates: val === 'on' })}
        />
        <div className="ark-sp-update-actions">
          <button
            type="button"
            className="ark-sp-set-action"
            data-ark-action="check-updates"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              onCheckUpdates?.();
            }}
          >
            {updateState.status === 'checking' ? '检查中…' : '检查更新'}
          </button>
          <button
            type="button"
            className="ark-sp-set-action ark-sp-update-apply"
            data-ark-action="apply-update"
            hidden={hideApplyBtn}
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              onApplyUpdate?.();
            }}
          >
            {updateState.status === 'updating' ? '更新中…' : '一键更新并刷新'}
          </button>
        </div>
      </div>

      {/* 下方：运行诊断与日志 */}
      <div className="ark-sp-set-heading">运行环境体检与实时脱敏日志</div>

      <div className="ark-sp-diag-actions">
        <button
          type="button"
          className="ark-sp-set-action"
          data-ark-action="refresh-diagnostics"
          onClick={(event) => {
            event.stopPropagation();
            onRefreshDiagnostics();
            store.setDiagnosticsHint('已刷新运行诊断快照');
          }}
        >
          刷新体检
        </button>
        <button
          type="button"
          className="ark-sp-set-action"
          data-ark-action="rescan-floor-button"
          onClick={(event) => {
            event.stopPropagation();
            const attached = onRefreshFloorButton?.() ?? null;
            store.setDiagnosticsHint(
              attached === null
                ? '当前未找到可挂载的最新 AI 楼层'
                : `已挂载最新 AI 楼层 #${attached} 快捷入口`,
            );
            onRefreshDiagnostics();
          }}
        >
          重扫楼层入口
        </button>
        <button
          type="button"
          className="ark-sp-set-action"
          data-ark-action="copy-diagnostics"
          onClick={(event) => {
            event.stopPropagation();
            const reportText = store.diagnostics.value?.reportText ?? '';
            const clip = doc.defaultView?.navigator?.clipboard;
            if (clip && typeof clip.writeText === 'function' && reportText.length > 0) {
              void clip
                .writeText(reportText)
                .then(() => {
                  store.setDiagnosticsHint('脱敏诊断报告已复制到剪贴板');
                })
                .catch(() => {
                  store.setDiagnosticsHint('剪贴板写入受限，请从脚本日志查看');
                });
            } else {
              store.setDiagnosticsHint('当前环境不支持一键复制，请从脚本日志面板查看');
            }
          }}
        >
          复制脱敏报告
        </button>
      </div>

      <ChoiceRow<'off' | 'on'>
        title="详细调试日志"
        items={[
          { value: 'off', label: '标准' },
          { value: 'on', label: '详细 (debug)' },
        ]}
        current={ext.debugLogs === true ? 'on' : 'off'}
        onPick={(val) => onEmitExtSettings({ debugLogs: val === 'on' })}
      />

      <div className="ark-sp-set-hint">{diagHint}</div>

      <div className="ark-sp-diag-cards">
        {snap ? (
          <>
            <MetricGroupCard title="宿主与运行环境" metrics={snap.environment} />
            <MetricGroupCard title="目录与资产覆盖" metrics={snap.catalogs} />
            {snap.assetCoverage && snap.assetCoverage.domains.length > 0 ? (
              <div className="ark-sp-diag-card ark-sp-diag-coverage-card">
                <div className="ark-sp-diag-card-title">三阶段数据底座自检（构建期自动统计）</div>
                <table className="ark-sp-cov-table">
                  <thead>
                    <tr>
                      <th>资产域</th>
                      <th>无语义</th>
                      <th>Agent</th>
                      <th>人工核验</th>
                      <th>语义率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap.assetCoverage.domains.map((d) => (
                      <tr key={d.id} data-ark-cov-domain={d.id}>
                        <td>{`${d.label}(${d.total})`}</td>
                        <td>{String(d.untagged)}</td>
                        <td>{String(d.agentTagged)}</td>
                        <td>{String(d.verified)}</td>
                        <td>{`${d.semanticCoveragePct}%`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <MetricGroupCard title="最近导演调度" metrics={snap.director} />
          </>
        ) : null}
      </div>

      <div className="ark-sp-diag-traces">
        {traces.length > 0 ? (
          <div className="ark-sp-diag-card">
            <div className="ark-sp-diag-card-title">
              {`最近 Agent 轨迹（最多保留 5 次 · 当前 ${traces.length} 次）`}
            </div>
            {[...traces].reverse().map((tr, idx) => {
              const toolsText =
                tr.toolSummary.length > 0 ? tr.toolSummary.join(', ') : '零工具直出';
              return (
                <div key={`${tr.ts}-${idx}`} className="ark-sp-diag-row">
                  <span>{`#${tr.mesId ?? '?'} · ${tr.modelTurns}轮/${tr.toolCallCount}工具`}</span>
                  <code>{`${toolsText} · ${tr.latencyMs}ms`}</code>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="ark-sp-diag-filters">
        {LOG_FILTER_SPECS.map((spec) => (
          <button
            key={spec.key}
            type="button"
            className={`ark-sp-diag-filter-btn${logFilter === spec.key ? ' ark-sp-set-on' : ''}`}
            data-ark-log-filter={spec.key}
            onClick={(event) => {
              event.stopPropagation();
              store.setLogFilter(spec.key);
            }}
          >
            {spec.label}
          </button>
        ))}
      </div>

      <ul className="ark-sp-diag-logs" aria-label="运行日志流">
        {snap === null ? null : recentLogs.length === 0 ? (
          <li className="ark-sp-diag-log-item">当前筛选级别暂无日志记录</li>
        ) : (
          recentLogs.map((item, idx) => (
            <li key={`${item.ts}-${idx}`} className="ark-sp-diag-log-item" data-level={item.level}>
              {`${item.ts.slice(11, 19)} [${item.level.toUpperCase()}][${item.stage}] ${item.text}`}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
