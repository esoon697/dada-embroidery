import { useEffect, useMemo, useRef, useState } from 'react';
import { computeStitchMetrics } from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { Badge, Button } from './Controls';
import { Icon } from './Icons';
import { formatNumber } from '../lib/format';
import { DST_STATUS, type WorkbenchWorkflow } from '../application/WorkbenchWorkflow';

export function ExportModal({ onClose, workflow, onFix }: {
  onClose: () => void;
  workflow: WorkbenchWorkflow;
  onFix: () => void;
}): JSX.Element {
  const state = useWorkspace();
  const { project, planStatus, exportReadiness, activeJob } = state;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const [exporting, setExporting] = useState<'dst' | 'raw' | null>(null);
  const [savingReport, setSavingReport] = useState(false);
  const [result, setResult] = useState<typeof state.lastExport>(null);
  const [showAllBlockers, setShowAllBlockers] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showVerification, setShowVerification] = useState(false);
  const metrics = useMemo(
    () => computeStitchMetrics(project.stitches, project.colorBlocks),
    [project.stitches, project.colorBlocks],
  );
  const plan = exportReadiness.currentPlan;
  const { source: rawMachinePlan, original: rawDocument, canCopyOriginal: rawExportAvailable } = workflow;
  const exports = project.runtime?.exports ?? [];
  const currentRecord = exportReadiness.currentExport;
  const historyRecords = exports.filter((record) => !currentRecord || record.id !== currentRecord.id);
  const blockers = exportReadiness.blockers;
  const visibleBlockers = showAllBlockers ? blockers : blockers.slice(0, 4);
  const saving = !!exporting || savingReport;
  const exportingBlocked = saving || workflow.digitizing || workflow.verifying;
  const estimatedBytes = rawExportAvailable && rawDocument
    ? rawDocument.sourceByteLength
    : project.stitches.length > 0
      ? 512 + project.stitches.length * 3
      : 0;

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
      if (!saving) onClose();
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

  const handleExport = async (): Promise<void> => {
    if (!exportReadiness.ready || exportingBlocked) return;
    setExporting('dst');
    try {
      const outcome = await state.actions.exportDst();
      if (outcome) setResult(outcome);
    } finally {
      setExporting(null);
    }
  };

  const handleRawExport = async (): Promise<void> => {
    if (!rawExportAvailable || exportingBlocked) return;
    setExporting('raw');
    try {
      const outcome = await state.actions.exportRawMachine();
      if (outcome) setResult(outcome);
    } finally {
      setExporting(null);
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
        if (event.target === event.currentTarget && !saving) onClose();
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
              {rawMachinePlan ? '导出刺绣文件' : '导出 DST'}
            </h3>
            <p>{project.design.metadata.name || project.manifest.name} · {project.design.canvas.widthMm} × {project.design.canvas.heightMm} mm</p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭导出弹窗"
          >
            <Icon name="cross" />
          </button>
        </header>

        <div className="export-modal-status">
          <div className="button-row">
            <span className="muted small">{rawMachinePlan ? '重新编码 DST' : '生产检查'}</span>
            <Badge tone={exportReadiness.ready ? 'ok' : exportReadiness.reason === 'not-verified' ? 'neutral' : exportReadiness.reason === 'blocking-checks' ? 'fail' : 'warn'}>
              {DST_STATUS[exportReadiness.reason]}
            </Badge>
            {workflow.digitizing || workflow.verifying ? <Badge tone="warn">{workflow.status.label}</Badge> : null}
            {rawExportAvailable && <Badge tone="ok">可直出原文件</Badge>}
          </div>
          {blockers.length > 0 ? (
            <div className="export-blockers">
              <div className="export-blockers-head">
                <strong>{exportReadiness.reason === 'blocking-checks' ? `${blockers.length} 项问题需要修复` : '导出 DST 前还需完成'}</strong>
                <Button size="sm" variant="secondary" onClick={onFix} data-testid="export-fix" disabled={exportingBlocked}>
                  {workflow.fixLabel}
                </Button>
              </div>
              <ul>
                {visibleBlockers.map((blocker, index) => (
                  <li key={`${blocker.checkId}-${index}`}>
                    <span title={blocker.checkId}>
                      {blocker.stitchIndex !== undefined ? `第 ${blocker.stitchIndex + 1} 针 · ` : ''}
                      {exportReadiness.reason === 'no-plan' && !workflow.canDigitize ? '请先加入图案并生成针迹。'
                        : exportReadiness.reason === 'stale-plan' && rawMachinePlan ? workflow.status.detail
                        : blocker.detail.replace(/^stitch \d+ · /, '')}
                    </span>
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
                {exportReadiness.warnings.length} 类警告（可继续导出）{showWarnings ? '▾' : '▸'}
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
              <div className="stat"><span className="stat-label">格式</span><strong className="stat-value">{rawExportAvailable && rawMachinePlan ? `${rawMachinePlan.format.toUpperCase()} 原文件 / DST` : 'Tajima DST'}</strong></div>
              <div className="stat"><span className="stat-label">绣线颜色</span><strong className="stat-value">{new Set(project.colorBlocks.map(b => b.threadColorId)).size} 色</strong></div>
              <div className="stat"><span className="stat-label">普通针</span><strong className="stat-value">{formatNumber(metrics.normal)}</strong></div>
              <div className="stat"><span className="stat-label">换色次数</span><strong className="stat-value">{formatNumber(metrics.colorChanges)} 次</strong><span className="stat-hint">{formatNumber(metrics.colorBlocks)} 个同色连续段</span></div>
              <div className="stat"><span className="stat-label">{result?.saved ? '本次导出大小' : rawExportAvailable ? '原文件大小' : '预计 DST 大小'}</span><strong className="stat-value">{result?.saved ? `${formatNumber(result.bytes)} B` : estimatedBytes > 0 ? `${formatNumber(estimatedBytes)} B` : '—'}</strong></div>
              <div className="stat"><span className="stat-label">估计线长</span><strong className="stat-value">{metrics.estimatedThreadMm > 0 ? `${(metrics.estimatedThreadMm / 1000).toFixed(2)} m` : '—'}</strong></div>
            </div>
            {rawMachinePlan ? (
              <div className={rawExportAvailable ? 'inline-note' : 'inline-warning'}>
                <Icon name={rawExportAvailable ? 'check' : 'alert'} />
                <span>
                  {rawExportAvailable
                    ? '原文件将按导入时的内容直接复制。重新编码为 DST 需通过质检。'
                    : !planStatus.fresh
                      ? '原始机器文件已变化，请重新导入。'
                      : project.stitchEditing?.finalDocument.edited
                        ? '针迹已手修。请重新编码为 DST 以保留修改，或撤销编辑后直出原文件。'
                        : '无法匹配完整原文件，请重新导入或在质检通过后导出 DST。'}
                </span>
              </div>
            ) : null}
            <div className="button-row export-primary-actions">
              {rawMachinePlan ? (
                <Button
                  variant={rawExportAvailable ? 'gold' : 'secondary'}
                  size="lg"
                  onClick={() => void handleRawExport()}
                  disabled={!rawExportAvailable || exportingBlocked}
                  data-autofocus={rawExportAvailable ? true : undefined}
                  data-testid="export-raw-machine-button"
                >
                  <Icon name="download" /> {exporting === 'raw' ? '正在校验原文件…' : '导出原始文件（不重新编码）'}
                </Button>
              ) : null}
              <Button
                variant={rawExportAvailable ? 'secondary' : 'gold'}
                size={rawExportAvailable ? 'md' : 'lg'}
                data-testid="export-dst-button"
                onClick={() => void handleExport()}
                disabled={!exportReadiness.ready || exportingBlocked}
                data-autofocus={!rawExportAvailable && exportReadiness.ready ? true : undefined}
              >
                <Icon name="download" /> {exporting === 'dst' ? '正在编码与校验…' : activeJob?.kind === 'digitize' ? '制版中，暂不可导出' : rawMachinePlan ? '重新编码导出 DST' : '导出 DST'}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void handleSaveReport()}
                disabled={!plan || exportingBlocked}
              >
                <Icon name="file" /> {savingReport ? '保存报告中…' : '保存报告 JSON'}
              </Button>
            </div>
            <p className="muted small">导出 DST 时会回读文件，核对普通针数及剪线、换色、停机次数。</p>
            {plan && (
              <details className="export-technical">
                <summary>查看制版信息</summary>
                <div className="kv"><span>计划</span><code>{plan.id}</code></div>
                <div className="kv"><span>指纹</span><code>{plan.fingerprint}</code></div>
                <div className="kv"><span>输入摘要</span><code>{plan.inputDigest}</code></div>
              </details>
            )}
          </section>

          {result ? (
            <section className={`export-result-card ${result.verified ? 'is-ok' : result.saved ? 'is-warn' : 'is-neutral'}`}>
              <header>
                <h4>本次导出结果</h4>
                <Badge tone={result.saved ? (result.verified ? 'ok' : 'warn') : 'neutral'}>
                  {result.saved ? (result.verified ? '校验通过' : '校验待确认') : '已取消'}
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
                    <Button size="sm" variant="secondary" onClick={onClose} disabled={saving}>完成</Button>
                  </div>
                </>
              ) : (
                <p className="muted small">已取消保存，可以重新选择导出位置。</p>
              )}
              {result.warnings.length > 0 ? (
                <ul className="note-list note-list--warn">
                  {result.warnings.slice(0, 4).map((warning) => <li key={warning}>{warning}</li>)}
                </ul>
              ) : null}
            </section>
          ) : null}

          {result?.saved ? null : currentRecord ? (
            <section className="export-record-card">
              <h4>当前计划导出记录</h4>
              <div className="kv"><span>导出时间</span><strong>{new Date(currentRecord.exportedAt).toLocaleString('zh-CN')}</strong></div>
              <div className="kv"><span>路径 / 校验</span><strong className="ellipsis">{currentRecord.filePath} · {currentRecord.verified ? '已验证' : '未验证'}</strong></div>
              <p className="muted small">再次导出会新增一条记录。</p>
            </section>
          ) : (
            <section className="export-record-card is-empty">
              <h4>当前计划导出记录</h4>
              <p className="muted small">当前针迹还没有导出记录。</p>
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
