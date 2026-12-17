import { useEffect, useMemo, useRef, useState } from 'react';
import { computeStitchMetrics } from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { Badge, Button } from './Controls';
import { Icon } from './Icons';
import { formatNumber } from '../lib/format';

const REASON_LABEL: Record<string, string> = {
  ready: '已就绪',
  'no-plan': '尚未制版',
  'stale-plan': '计划已过期',
  'not-verified': '尚未验证',
  'blocking-checks': '存在阻断项',
};

export function ExportModal({ onClose }: { onClose: () => void }): JSX.Element {
  const state = useWorkspace();
  const { project, planStatus, exportReadiness, activeJob } = state;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const [exporting, setExporting] = useState(false);
  const [savingReport, setSavingReport] = useState(false);
  const [result, setResult] = useState(state.lastExport);
  const [showAllBlockers, setShowAllBlockers] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showVerification, setShowVerification] = useState(false);
  const metrics = useMemo(
    () => computeStitchMetrics(project.stitches, project.colorBlocks),
    [project.stitches, project.colorBlocks],
  );
  const plan = exportReadiness.currentPlan;
  const exports = project.runtime?.exports ?? [];
  const currentRecord = exportReadiness.currentExport;
  const historyRecords = exports.filter((record) => !currentRecord || record.id !== currentRecord.id);
  const blockers = exportReadiness.blockers;
  const visibleBlockers = showAllBlockers ? blockers : blockers.slice(0, 4);
  const exportingBlocked = exporting || savingReport || activeJob?.kind === 'digitize';
  const estimatedBytes = project.stitches.length > 0 ? 512 + project.stitches.length * 3 : 0;

  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
    const first = dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]');
    (first ?? dialogRef.current)?.focus();
    return () => {
      const element = restoreFocusRef.current;
      if (element instanceof HTMLElement && document.contains(element)) element.focus();
    };
  }, []);

  const focusables = (): HTMLElement[] => {
    const root = dialogRef.current;
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((element) => element.offsetParent !== null);
  };

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!exportingBlocked) onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = focusables();
    if (items.length === 0) {
      event.preventDefault();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const viewAndFix = (): void => {
    if (exportingBlocked) return;
    const panel = exportReadiness.reason === 'no-plan' || exportReadiness.reason === 'stale-plan' ? 'craft' : 'issues';
    state.actions.focusEmbroidery(panel);
  };

  const handleExport = async (): Promise<void> => {
    if (!exportReadiness.ready || exportingBlocked) return;
    setExporting(true);
    try {
      const outcome = await state.actions.exportDst();
      if (outcome) setResult(outcome);
    } finally {
      setExporting(false);
    }
  };

  const handleSaveReport = async (): Promise<void> => {
    if (!plan || exportingBlocked) return;
    setSavingReport(true);
    try {
      await state.actions.saveAuditReport();
    } finally {
      setSavingReport(false);
    }
  };

  return (
    <div
      className="modal-backdrop export-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !exportingBlocked) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <header className="modal-head export-modal-head">
          <div>
            <h3 id="export-modal-title">
              导出 DST {plan ? `· 计划 ${plan.id.slice(0, 12)} · 设计 r${plan.revision}` : ''}
            </h3>
            <p>模态弹窗锁定背景编辑；关闭后回到原工作区、原选区和缩放上下文；“查看并修复”会在制版工作区打开对应面板。</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={exportingBlocked}
            aria-label="关闭导出弹窗"
          >
            <Icon name="cross" />
          </button>
        </header>

        <div className="export-modal-status">
          <div className="button-row">
            <span className="muted small">就绪状态</span>
            <Badge tone={exportReadiness.ready ? 'ok' : exportReadiness.reason === 'not-verified' ? 'neutral' : exportReadiness.reason === 'blocking-checks' ? 'fail' : 'warn'}>
              {REASON_LABEL[exportReadiness.reason] ?? exportReadiness.reason}
            </Badge>
            {plan ? <span className="muted small">指纹 {plan.fingerprint.slice(0, 10)} · inputDigest {plan.inputDigest.slice(0, 10)}</span> : null}
            {activeJob?.kind === 'digitize' ? <Badge tone="warn">制版中</Badge> : null}
          </div>
          {blockers.length > 0 ? (
            <div className="export-blockers">
              <div className="export-blockers-head">
                <strong>阻断项：{blockers.length}</strong>
                <Button size="sm" variant="secondary" onClick={viewAndFix} disabled={exportingBlocked}>
                  查看并修复
                </Button>
              </div>
              <ul>
                {visibleBlockers.map((blocker, index) => (
                  <li key={`${blocker.checkId}-${index}`}>
                    <code>{blocker.checkId}</code>
                    <span>{blocker.detail}</span>
                  </li>
                ))}
              </ul>
              {blockers.length > 4 ? (
                <button type="button" className="link-btn" onClick={() => setShowAllBlockers((value) => !value)}>
                  {showAllBlockers ? '收起阻断项' : `查看全部 ${blockers.length} 条阻断项`}
                </button>
              ) : null}
            </div>
          ) : null}
          {exportReadiness.warnings.length > 0 ? (
            <div className="export-warnings">
              <button type="button" className="link-btn" onClick={() => setShowWarnings((value) => !value)}>
                警告 {exportReadiness.warnings.length} 条（不阻断导出）{showWarnings ? '▾' : '▸'}
              </button>
              {showWarnings ? (
                <ul>
                  {exportReadiness.warnings.map((warning, index) => (
                    <li key={`${warning.checkId}-${index}`}>{warning.detail}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="export-modal-body">
          <section className="export-summary-card">
            <h4>导出摘要</h4>
            <div className="stat-grid">
              <div className="stat"><span className="stat-label">格式</span><strong className="stat-value">Tajima DST</strong></div>
              <div className="stat"><span className="stat-label">总针迹记录</span><strong className="stat-value">{formatNumber(project.stitches.length)}</strong></div>
              <div className="stat"><span className="stat-label">普通针</span><strong className="stat-value">{formatNumber(metrics.normal)}</strong></div>
              <div className="stat"><span className="stat-label">同色连续段</span><strong className="stat-value">{formatNumber(metrics.colorBlocks)}</strong><span className="stat-hint">换色 {formatNumber(metrics.colorChanges)} 次</span></div>
              <div className="stat"><span className="stat-label">估计文件大小</span><strong className="stat-value">{estimatedBytes > 0 ? `${formatNumber(estimatedBytes)} B` : '—'}</strong></div>
              <div className="stat"><span className="stat-label">估计线长</span><strong className="stat-value">{metrics.estimatedThreadMm > 0 ? `${(metrics.estimatedThreadMm / 1000).toFixed(2)} m` : '—'}</strong></div>
            </div>
            <div className="button-row export-primary-actions">
              <Button
                variant="gold"
                size="lg"
                onClick={() => void handleExport()}
                disabled={!exportReadiness.ready || exportingBlocked}
                data-autofocus={exportReadiness.ready ? true : undefined}
              >
                <Icon name="download" /> {exporting ? '编码 / 回读校验 / 替换中…' : activeJob?.kind === 'digitize' ? '制版中，暂不可导出' : '导出 DST'}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void handleSaveReport()}
                disabled={!plan || exportingBlocked}
              >
                <Icon name="file" /> {savingReport ? '保存报告中…' : '保存报告 JSON'}
              </Button>
            </div>
            {planStatus.stale ? (
              <div className="inline-warning">
                <Icon name="alert" />
                <span>{planStatus.legacy ? '旧版计划需重新制版后导出。' : '当前计划已过期，请先重新制版。'}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => state.actions.focusEmbroidery('craft')}
                  disabled={exportingBlocked}
                >
                  去更新针迹
                </Button>
              </div>
            ) : null}
            <p className="muted small">
              导出顺序：门禁判定 → DST 编码 → 目标目录临时文件 → 完整回读 → verifyDstRoundTrip → 通过后保留 .bak 并原子替换；任何校验失败都清理临时文件并保留原目标。
            </p>
          </section>

          {result ? (
            <section className={`export-result-card ${result.verified ? 'is-ok' : result.saved ? 'is-warn' : 'is-neutral'}`}>
              <header>
                <h4>本次导出结果</h4>
                <Badge tone={result.saved ? (result.verified ? 'ok' : 'warn') : 'neutral'}>
                  {result.saved ? (result.verified ? '回读一致' : '回读待确认') : '已取消'}
                </Badge>
              </header>
              {result.saved ? (
                <>
                  <div className="kv"><span>文件路径</span><strong className="ellipsis">{result.filePath}</strong></div>
                  <div className="kv"><span>字节 / 针数</span><strong>{formatNumber(result.bytes)} B · {formatNumber(result.stitchCount)} 针</strong></div>
                  <button type="button" className="link-btn" onClick={() => setShowVerification((value) => !value)}>
                    {showVerification ? '收起完整回读' : '查看完整回读'}
                  </button>
                  {showVerification ? (
                    <ul className="export-verification-list">
                      {result.verification.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                  ) : null}
                  <div className="button-row">
                    <Button size="sm" variant="secondary" onClick={onClose} disabled={exporting}>完成</Button>
                  </div>
                </>
              ) : (
                <p className="muted small">系统保存对话框已取消；导出弹窗保持打开，可调整后重试。</p>
              )}
              {result.warnings.length > 0 ? (
                <ul className="note-list note-list--warn">
                  {result.warnings.slice(0, 4).map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              ) : null}
            </section>
          ) : null}

          {currentRecord ? (
            <section className="export-record-card">
              <h4>当前计划导出记录</h4>
              <div className="kv"><span>时间 / 计划</span><strong>{new Date(currentRecord.exportedAt).toLocaleString('zh-CN')} · {currentRecord.planId.slice(0, 12)}</strong></div>
              <div className="kv"><span>路径 / 校验</span><strong className="ellipsis">{currentRecord.filePath} · {currentRecord.verified ? 'verified' : 'unverified'}</strong></div>
              <p className="muted small">当前记录属于当前计划；再次导出会生成一条新记录。</p>
            </section>
          ) : (
            <section className="export-record-card is-empty">
              <h4>当前计划导出记录</h4>
              <p className="muted small">当前计划还没有导出记录。历史计划的记录只作历史展示。</p>
            </section>
          )}

          <section className="export-history">
            <button type="button" className="link-btn" onClick={() => setShowHistory((value) => !value)}>
              历史导出 {historyRecords.length} 条 {showHistory ? '▾' : '▸'}
            </button>
            {showHistory ? (
              historyRecords.length === 0 ? (
                <p className="muted small">还没有历史导出记录。</p>
              ) : (
                <ul className="export-history-list">
                  {historyRecords.map((record) => (
                    <li key={record.id}>
                      <div>
                        <strong>{new Date(record.exportedAt).toLocaleString('zh-CN')}</strong>
                        <span className="ellipsis">{record.filePath}</span>
                      </div>
                      <Badge tone={record.verified ? 'ok' : 'warn'}>{record.verified ? '已验证' : '未验证'}</Badge>
                      <code>{(record.planId ?? '').slice(0, 12)}</code>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
