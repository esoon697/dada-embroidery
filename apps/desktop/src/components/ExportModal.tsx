import { useMemo, useState } from 'react';
import { computeStitchMetrics, trimsOutlastSewing } from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { Badge, Button } from './Controls';
import { Disclosure } from './Disclosure';
import { Icon } from './Icons';
import { formatNumber } from '../lib/format';
import { DST_STATUS, type WorkbenchWorkflow } from '../application/WorkbenchWorkflow';
import { StitchPlanService } from '../application/StitchPlanService';
import { buildThreadSheet } from '../application/ThreadSheet';
import { canvasContents, pendingImports } from '../state/pendingImports';
import { ThreadSheetPanel } from './ThreadSheetPanel';
import { ThreadMatching, readInventory } from './ThreadMatching';
import { SewOutDialog } from './SewOutDialog';
import { latestSample, sewOutTarget } from '../application/SewOutService';
import { ProductionOrder } from './ProductionOrder';
import { CustomerProof, type ProofDraft } from './CustomerProof';

export function ExportModal({ onClose, workflow, onFix }: {
  onClose: () => void;
  workflow: WorkbenchWorkflow;
  onFix: () => void;
}): JSX.Element {
  const state = useWorkspace();
  const { project, planStatus, exportReadiness, activeJob } = state;
  const [exporting, setExporting] = useState<'dst' | 'raw' | null>(null);
  const [savingReport, setSavingReport] = useState(false);
  const [result, setResult] = useState<typeof state.lastExport>(null);
  const [showAllBlockers, setShowAllBlockers] = useState(false);
  const [showVerification, setShowVerification] = useState(false);
  const [detail, setDetail] = useState<'matching' | 'order' | 'proof' | 'sewOut' | null>(null);
  const [notes, setNotes] = useState('');
  const [proof, setProof] = useState<ProofDraft>({ title: '', placement: '', quantity: '', notes: '' });
  const [inventory, setInventory] = useState(readInventory);
  const stitches = StitchPlanService.effectiveStitches(project);
  const blocks = StitchPlanService.effectiveColorBlocks(project);
  const metrics = useMemo(() => computeStitchMetrics(stitches, blocks), [stitches, blocks]);
  const sheet = useMemo(() => workflow.fresh && metrics.normal ? buildThreadSheet(project, inventory.error ? null : inventory.stock) : null,
    [workflow.fresh, metrics.normal, project, inventory]);
  const target = useMemo(() => sheet && sewOutTarget(project, sheet, metrics), [sheet, project, metrics]);
  const lastSample = target && latestSample(project, target);
  const name = project.design.metadata.name || project.manifest.name;
  const previews = pendingImports(state);
  const preview = previews.find(item => item.id === state.importDraft.activeId) ?? previews.at(-1);
  const resumeImport = () => {
    if (preview) state.actions.selectImportItem(preview.id);
    state.actions.openCreation('import');
  };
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
    : stitches.length > 0
      ? 512 + stitches.length * 3
      : 0;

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

  if (detail === 'sewOut' && target) return <SewOutDialog target={target} key={target.reference + target.setup} onBack={() => setDetail(null)}/>;
  if (detail === 'matching') return <ThreadMatching fromExport onBack={() => {
    setInventory(readInventory());
    setDetail(null);
  }} />;
  if (detail === 'order' && sheet) return <ProductionOrder sheet={sheet} notes={notes}
    onNotes={setNotes} onBack={() => setDetail(null)} />;
  if (detail === 'proof' && sheet) return <CustomerProof draft={proof} reference={sheet.reference} onChange={setProof} onBack={() => setDetail(null)} />;

  return (
    <div
      className="modal-backdrop export-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        className="modal export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        tabIndex={-1}
        onKeyDown={event => {
          if (event.key === 'Escape' && !saving) onClose();
        }}
      >
        <header className="modal-head export-modal-head">
          <div>
            <h3 id="export-modal-title">
              {rawMachinePlan ? '导出刺绣文件' : '导出 DST'}
            </h3>
            <p>{name}{sheet ? ` · 实际绣幅 ${sheet.footprint} · ${sheet.target}` :
              ` · 画布 ${project.design.canvas.widthMm} × ${project.design.canvas.heightMm} mm`}</p>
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
          {!rawMachinePlan && <div className="export-motifs">本次图案 · {canvasContents(project,true).join('、') || '暂无可绣图案'}</div>}
          {preview && <div className="inline-warning">
            <span>导出仅包含当前画布的针迹。未包含 {previews.length} 份预览 · {previews.map(item=>item.fileName).join("、")}</span>
            {workflow.fixStage !== 'import' && <Button size="sm" variant="secondary" disabled={exportingBlocked} onClick={resumeImport}>继续处理</Button>}
          </div>}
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
                <Button size="sm" variant="secondary" onClick={preview && workflow.fixStage === 'import' ? resumeImport : onFix} data-testid="export-fix" disabled={exportingBlocked}>
                  {preview && workflow.fixStage === 'import' ? '继续处理预览' : workflow.fixLabel}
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
          {sheet && trimsOutlastSewing(metrics) && <div className="inline-warning" role="status">
            剪线 {formatNumber(metrics.trimCount)} 次，预计剪线比缝制更耗时。请先减少颜色或细节，再对比试算结果。
          </div>}
          {lastSample?.actual.verdict === 'rework' && <div className="inline-warning" role="status">
            最近一次试绣标记为需返工，请核对缺陷后再安排生产。
          </div>}
          {exportReadiness.warnings.length > 0 ? (
            <Disclosure className="export-warnings">
              <summary className="link-btn">{exportReadiness.warnings.length} 类警告（可继续导出）</summary>
              <ul>
                {exportReadiness.warnings.map((warning, index) => (
                  <li key={`${warning.checkId}-${index}`}>{warning.detail}</li>
                ))}
              </ul>
            </Disclosure>
          ) : null}
        </div>

        <div className="export-modal-body">
          <section className="export-summary-card">
            <h4>导出摘要{sheet && <span className="export-reference" data-testid="export-reference"
              title="与签样单和生产工单核对最终针迹及设计色。DST 不含此编号。">绣版号 {sheet.reference}</span>}</h4>
            <div className="stat-grid">
              <div className="stat"><span className="stat-label">格式</span><strong className="stat-value">{rawExportAvailable && rawMachinePlan ? `${rawMachinePlan.format.toUpperCase()} 原文件 / DST` : 'Tajima DST'}</strong></div>
              <div className="stat"><span className="stat-label">绣线颜色</span><strong className="stat-value">{new Set(blocks.map(b => b.threadColorId)).size} 色</strong></div>
              <div className="stat"><span className="stat-label">普通针</span><strong className="stat-value">{formatNumber(metrics.normal)}</strong></div>
              <div className="stat"><span className="stat-label">换色次数</span><strong className="stat-value">{formatNumber(metrics.colorChanges)} 次</strong><span className="stat-hint">剪线 {formatNumber(metrics.trimCount)} · 停机 {formatNumber(metrics.stopCount)} 次</span></div>
              <div className="stat"><span className="stat-label">{result?.saved ? '本次导出大小' : rawExportAvailable ? '原文件大小' : '预计 DST 大小'}</span><strong className="stat-value">{result?.saved ? `${formatNumber(result.bytes)} B` : estimatedBytes > 0 ? `${formatNumber(estimatedBytes)} B` : '—'}</strong></div>
              <div className="stat"><span className="stat-label">估计线长</span><strong className="stat-value">{metrics.estimatedThreadMm > 0 ? `${(metrics.estimatedThreadMm / 1000).toFixed(2)} m` : '—'}</strong></div>
            </div>
            {sheet && <ThreadSheetPanel sheet={sheet} name={name}
              key={plan?.id + ':' + state.currentQuality?.id}
              status={`DST · ${DST_STATUS[exportReadiness.reason]} · ${exportReadiness.warnings.length} 类警告`}/>}
            {sheet && <div className="sheet-tools">
              <span className="muted small" data-testid="stock-summary">
                {inventory.error || (sheet.supplies.some(item => item.stockNote)
                  ? '待配线或需核对 ' + sheet.supplies.filter(item => item.stockNote).length + ' 项'
                  : '已配线 ' + sheet.supplies.length + ' 种 · 本机有货')}
              </span>
              <Button size="sm" data-testid="export-match" disabled={exportingBlocked}
                onClick={() => setDetail('matching')}>线卡与配线</Button>
              <Button size="sm" data-testid="sew-open" disabled={exportingBlocked} onClick={() => setDetail('sewOut')}>
                实物试绣 · {lastSample ? lastSample.actual.verdict === 'accept' ? '已记录' : '需返工' : '待记录'}
              </Button>
              <Button size="sm" data-testid="preview-order" disabled={exportingBlocked}
                onClick={() => setDetail('order')}>预览生产工单</Button>
              <Button size="sm" data-testid="preview-proof" disabled={exportingBlocked}
                onClick={() => setDetail('proof')}>客户签样单</Button>
            </div>}
            {rawMachinePlan && project.design.objects.length > 0 && (
              <div className="inline-warning" role="status">
                <Icon name="alert" />
                <span>当前导出只包含机器针迹。要加入画布上的图形，请先将原始针迹转换为对象，再制版并质检。</span>
              </div>
            )}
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
            </div>
            <p className="muted small">DST 不保存实际线色，请保留换线单。导出时逐针回读位置，核对剪线、换色和停机顺序。</p>
            {plan && (
              <Disclosure className="export-technical">
                <summary>高级选项 · 制版信息与报告</summary>
                <Button size="sm" variant="secondary" onClick={() => void handleSaveReport()} disabled={exportingBlocked}>
                  <Icon name="file" /> {savingReport ? '保存报告中…' : '保存报告 JSON'}
                </Button>
                <div className="kv"><span>计划</span><code>{plan.id}</code></div>
                <div className="kv"><span>指纹</span><code>{plan.fingerprint}</code></div>
                <div className="kv"><span>输入摘要</span><code>{plan.inputDigest}</code></div>
              </Disclosure>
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
                  <Disclosure onToggle={event => setShowVerification(event.currentTarget.open)}>
                    <summary className="link-btn">{showVerification ? '收起完整回读' : '查看完整回读'}</summary>
                    <ul className="export-verification-list">
                      {result.verification.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                  </Disclosure>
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
          ) : null}

          {historyRecords.length > 0 && <Disclosure className="export-history">
            <summary className="link-btn">历史导出 {historyRecords.length} 条</summary>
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
          </Disclosure>}
        </div>
      </div>
    </div>
  );
}
