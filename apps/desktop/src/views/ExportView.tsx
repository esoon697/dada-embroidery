import { useMemo, useState } from 'react';
import { useProjectStats, useWorkspace } from '../state/workspace';
import { Badge, Button, EmptyState, Panel, Stat } from '../components/Controls';
import { Icon } from '../components/Icons';
import { estimateSewSeconds, estimateThreadMm, formatDuration, formatMm, formatNumber } from '../lib/format';

export function ExportView(): JSX.Element {
  const state = useWorkspace();
  const { project, quality, run, lastExport, filePath, busy, validation, warnings, appInfo, stitchStale } = state;
  const stats = useProjectStats();
  const [exporting, setExporting] = useState(false);
  const [savingReport, setSavingReport] = useState(false);

  const stitches = project.stitches;
  const hasStitches = stitches.length > 0;
  const passCount = quality ? quality.checks.filter((check) => check.status === 'pass').length : 0;
  const failCount = quality ? quality.checks.filter((check) => check.status === 'fail').length : 0;

  const reportJson = useMemo(() => {
    const payload = {
      schemaVersion: 1,
      kind: 'aemb-quality-export-report',
      generatedAt: new Date().toISOString(),
      app: {
        name: 'AI Embroidery Studio',
        version: appInfo?.version ?? '0.1.0',
        electron: appInfo?.electron ?? null,
        node: appInfo?.node ?? null,
      },
      project: {
        name: project.design.metadata.name,
        filePath,
        canvasMm: project.design.canvas,
        objectCount: project.design.objects.length,
        schemaVersions: {
          design: project.design.schemaVersion,
          embroidery: project.embroidery.schemaVersion,
          project: project.manifest.schemaVersion,
        },
      },
      engine: run,
      quality,
      export: lastExport,
      statistics: stats.stats,
      validation,
      warnings,
    };
    return JSON.stringify(payload, null, 2);
  }, [appInfo, filePath, lastExport, project, quality, run, stats.stats, validation, warnings]);

  const handleExport = async () => {
    setExporting(true);
    try {
      await state.actions.exportDst();
    } finally {
      setExporting(false);
    }
  };

  const handleSaveReport = async () => {
    setSavingReport(true);
    try {
      const base = project.design.metadata.name.replace(/\.[^.]+$/, '');
      await state.actions.saveReport(reportJson, `${base}-report`);
    } finally {
      setSavingReport(false);
    }
  };

  return (
    <div className="view-grid view-grid--export">
      <aside className="view-column view-column--left">
        <Panel title="导出 Tajima DST" subtitle="机器文件由确定性编码器生成，写入后立即回读校验">
          <div className="stack">
            {hasStitches ? (
              <>
                <div className="export-summary">
                  <div className="kv"><span>总针迹记录</span><strong>{formatNumber(stitches.length)}</strong></div>
                  <div className="kv"><span>颜色块</span><strong>{project.colorBlocks.length}</strong></div>
                  <div className="kv"><span>绣线长度</span><strong>{formatMm(estimateThreadMm(stats.stats))}</strong></div>
                  <div className="kv"><span>预计耗时</span><strong>{formatDuration(estimateSewSeconds(stats.stats))}</strong></div>
                  <div className="kv"><span>质量检查</span><Badge tone={quality && !quality.passed ? 'fail' : 'ok'}>{quality ? `${passCount}/${quality.checks.length} 通过` : '未检查'}</Badge></div>
                  <div className="kv"><span>阻断问题</span><strong>{failCount}</strong></div>
                </div>
                {stitchStale ? (
                  <div className="inline-warning">
                    <Icon name="alert" />
                    <span>设计或参数已修改，当前针迹已过期。请先回到制版页重新生成，再导出机器文件。</span>
                  </div>
                ) : null}
                {quality && !quality.passed ? (
                  <div className="inline-warning">
                    <Icon name="alert" />
                    <span>质量检查存在未通过项，导出前建议逐项处理。</span>
                  </div>
                ) : null}
                <Button variant="gold" size="lg" onClick={() => void handleExport()} disabled={busy !== null || exporting || stitchStale}>
                  <Icon name="download" /> {exporting ? '生成并校验中…' : stitchStale ? '针迹已过期，请先重新制版' : '导出 .DST 文件'}
                </Button>
                {stitchStale ? (
                  <Button variant="secondary" onClick={() => void state.actions.digitize()} disabled={busy !== null}>
                    <Icon name="needle" /> 立即重新制版
                  </Button>
                ) : null}
                <Button variant="secondary" onClick={() => void handleSaveReport()} disabled={busy !== null || savingReport}>
                  <Icon name="file" /> {savingReport ? '保存中…' : '保存质检 / 导出报告 JSON'}
                </Button>
                <p className="muted small">
                  DST 导出后会用严格回读校验文件头、普通针数、剪线、换色/停止事件；任一项不一致都会标记为未验证并写入报告。
                </p>
              </>
            ) : (
              <EmptyState
                title="没有可导出的针迹"
                description="先完成设计并制版，导出页才可用。"
                action={<Button variant="secondary" onClick={() => state.actions.setView('design')}>去设计</Button>}
              />
            )}
          </div>
        </Panel>

        <Panel title="导出前检查清单" subtitle="来自制版与质量引擎的原始判定">
          <ul className="check-list check-list--compact">
            <li className={`check check--${hasStitches && !stitchStale ? 'pass' : 'fail'}`}>
              <span className="check-icon"><Icon name={hasStitches && !stitchStale ? 'check' : 'cross'} /></span>
              <div>
                <strong>针迹已生成且与当前设计同步</strong>
                <p>{!hasStitches ? '尚未制版' : stitchStale ? '针迹已过期，需重新制版' : `${formatNumber(stitches.length)} 针已就绪`}</p>
              </div>
            </li>
            <li className={`check check--${validation.length === 0 ? 'pass' : 'warn'}`}>
              <span className="check-icon"><Icon name={validation.length === 0 ? 'check' : 'alert'} /></span>
              <div><strong>引擎输入校验</strong><p>{validation.length === 0 ? '无校验错误' : `${validation.length} 条待确认`}</p></div>
            </li>
            <li className={`check check--${quality && quality.passed ? 'pass' : 'warn'}`}>
              <span className="check-icon"><Icon name={quality && quality.passed ? 'check' : 'alert'} /></span>
              <div><strong>质量检查</strong><p>{quality ? `${quality.checks.length} 项 · 分数 ${quality.score}` : '尚未运行'}</p></div>
            </li>
            <li className={`check check--${lastExport?.verified ? 'pass' : 'info'}`}>
              <span className="check-icon"><Icon name={lastExport?.verified ? 'check' : 'info'} /></span>
              <div><strong>DST 回读校验</strong><p>{lastExport ? (lastExport.verified ? '已回读一致' : '已导出，回读待确认') : '尚未导出'}</p></div>
            </li>
          </ul>
        </Panel>
      </aside>

      <section className="view-column view-column--center">
        <Panel title="导出结果" subtitle={lastExport?.filePath ?? '尚未导出'} actions={lastExport ? <Badge tone={lastExport.verified ? 'ok' : 'warn'}>{lastExport.verified ? '已验证' : '未验证'}</Badge> : undefined}>
          {lastExport ? (
            <div className="stack">
              <div className="stat-grid">
                <Stat label="文件字节" value={formatNumber(lastExport.bytes)} />
                <Stat label="导出针数" value={formatNumber(lastExport.stitchCount)} />
                <Stat
                  label="回读校验"
                  value={lastExport.verified ? '通过' : '待确认'}
                  hint={
                    lastExport.filePath
                      ? lastExport.filePath.startsWith('浏览器下载/')
                        ? '已通过浏览器下载'
                        : '已写入磁盘'
                      : '用户取消保存'
                  }
                />
              </div>
              {lastExport.filePath ? <code className="path-chip">{lastExport.filePath}</code> : null}
              <div className="verification-block">
                <h4>回读记录</h4>
                <ul>
                  {lastExport.verification.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
              {lastExport.warnings.length > 0 ? (
                <div className="note-list note-list--warn">
                  {lastExport.warnings.map((warning) => (
                    <div key={warning}>{warning}</div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="export-placeholder">
              <Icon name="file" size={40} />
              <h3>导出后会在这里显示实际回读结果</h3>
              <p>包括文件路径、字节数、针数一致性、换色次数与文件头信息。报告 JSON 同样基于这些原始数据生成。</p>
            </div>
          )}
        </Panel>

        <Panel title="质量报告" subtitle={quality ? `${quality.id} · ${quality.createdAt}` : '尚未运行'}>
          {quality ? (
            <div className="stack">
              <div className="report-metrics">
                {Object.entries(quality.metrics).map(([key, value]) => (
                  <div key={key} className="report-metric">
                    <span>{key}</span>
                    <strong>{typeof value === 'number' ? formatNumber(value) : String(value)}</strong>
                  </div>
                ))}
              </div>
              <div className="report-checks">
                {quality.checks.map((check) => (
                  <div key={check.id} className={`report-check report-check--${check.status}`}>
                    <div className="report-check-head">
                      <strong>{check.label}</strong>
                      <Badge tone={check.status === 'pass' ? 'ok' : check.status === 'warn' ? 'warn' : check.status === 'fail' ? 'fail' : 'info'}>
                        {check.status}
                      </Badge>
                    </div>
                    <p>{check.detail}</p>
                  </div>
                ))}
              </div>
              {quality.notes.length > 0 ? (
                <ul className="note-list">
                  {quality.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : (
            <EmptyState title="暂无质量报告" description="制版后自动执行检查，可随时重新运行。" />
          )}
        </Panel>
      </section>

      <aside className="view-column view-column--right">
        <Panel title="溯源信息" subtitle="用于复现与审计，不包含隐私内容">
          <div className="stack">
            <div className="kv"><span>项目文件</span><strong className="ellipsis">{filePath ?? '未保存'}</strong></div>
            <div className="kv"><span>设计对象</span><strong>{formatNumber(project.design.objects.length)}</strong></div>
            <div className="kv"><span>绣色</span><strong>{project.embroidery.threadPalette.length}</strong></div>
            <div className="kv"><span>面料</span><strong>{project.embroidery.fabric?.id ?? 'default'}</strong></div>
            <div className="kv"><span>引擎</span><strong>{run ? `${run.engineId} ${run.engineVersion}` : '—'}</strong></div>
            <div className="kv"><span>指纹</span><code>{run?.fingerprint?.slice(0, 16) ?? '—'}</code></div>
            <div className="kv"><span>耗时</span><strong>{run ? `${formatNumber(run.durationMs)} ms` : '—'}</strong></div>
            <div className="kv"><span>AI</span><Badge tone={appInfo?.aiConfigured ? 'ok' : 'neutral'}>{appInfo?.aiConfigured ? appInfo?.aiModel ?? '已配置' : '内置合成演示'}</Badge></div>
          </div>
        </Panel>

        <Panel title="报告保存" subtitle="导出与质检合并为一份可审计 JSON">
          <p className="muted small">
            报告包含项目快照摘要、引擎运行信息、全部质量检查、DST 回读记录与统计指标。报告不写入原始图片内容。
          </p>
          <Button variant="secondary" onClick={() => void handleSaveReport()} disabled={!hasStitches || savingReport}>
            <Icon name="download" /> 保存报告
          </Button>
        </Panel>

        <Panel title="下一步" subtitle="保持可编辑与可追溯">
          <div className="stack">
            <Button variant="ghost" onClick={() => state.actions.setView('simulate')}>
              <Icon name="play" /> 回到针迹模拟
            </Button>
            <Button variant="ghost" onClick={() => state.actions.setView('editor')}>
              <Icon name="editor" /> 回到精细编辑
            </Button>
          </div>
        </Panel>
      </aside>
    </div>
  );
}
