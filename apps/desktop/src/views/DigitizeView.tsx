import { useMemo } from 'react';
import type { StitchType } from '@aemb/core';
import { useProjectStats, useWorkspace } from '../state/workspace';
import { DesignCanvas } from '../components/DesignCanvas';
import { StitchCanvas } from '../components/StitchCanvas';
import { Badge, Button, EmptyState, Panel, ProgressBar, Stat } from '../components/Controls';
import { Icon } from '../components/Icons';
import { formatDuration, formatNumber, threadHex } from '../lib/format';

const STITCH_LABELS: Record<StitchType, string> = {
  tatami: '榻榻米',
  satin: '缎面',
  running: '平针',
  fill: '轮廓填充',
};

export function DigitizeView(): JSX.Element {
  const state = useWorkspace();
  const { project, busy, progress, run, quality, warnings, validation, selectedId, stitchStale } = state;
  const stats = useProjectStats();

  const mapping = useMemo(
    () =>
      [...project.embroidery.objects]
        .sort((a, b) => a.sequence - b.sequence)
        .map((embroidery) => {
          const design = project.design.objects.find((object) => object.id === embroidery.designObjectId) ?? null;
          return { embroidery, design };
        }),
    [project.design.objects, project.embroidery.objects],
  );

  const errors = validation.filter((issue) => issue.severity === 'error');
  const warningsOnly = validation.filter((issue) => issue.severity !== 'error');
  const nameOfObject = (id?: string): string => {
    if (!id) return '';
    return project.design.objects.find((object) => object.id === id)?.name ?? id;
  };

  return (
    <div className="view-grid view-grid--digitize">
      <aside className="view-column view-column--left">
        <Panel title="制版任务" subtitle="几何校验 → 顺序规划 → 打底 → 填充 → 走线 → 质检">
          <div className="stack">
            <div className="kv"><span>刺绣对象</span><strong>{formatNumber(project.embroidery.objects.length)}</strong></div>
            <div className="kv"><span>设计图层</span><strong>{formatNumber(project.design.objects.length)}</strong></div>
            <div className="kv"><span>画布</span><strong>{project.design.canvas.widthMm} × {project.design.canvas.heightMm} mm</strong></div>
            <div className="kv"><span>当前针迹</span><strong>{formatNumber(project.stitches.length)}</strong></div>
            <div className="kv">
              <span>同步状态</span>
              <Badge tone={stitchStale || project.stitches.length === 0 ? 'warn' : 'ok'}>
                {project.stitches.length === 0 ? '未生成' : stitchStale ? '设计已修改，需重制' : '已同步'}
              </Badge>
            </div>
            <div className="button-row">
              <Button variant="gold" onClick={() => void state.actions.digitize()} disabled={busy !== null || project.embroidery.objects.length === 0}>
                <Icon name="needle" /> {busy === 'digitize' ? '正在制版…' : project.stitches.length > 0 ? '重新制版' : '开始制版'}
              </Button>
              <Button variant="ghost" onClick={() => void state.actions.cancelDigitize()} disabled={busy !== 'digitize'}>
                取消
              </Button>
            </div>
            {busy === 'digitize' ? <ProgressBar value={progress} label="引擎执行中" /> : null}
            <div className="button-row">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void state.actions.runQuality(true)}
                disabled={busy !== null || project.stitches.length === 0 || state.qualityBusy}
              >
                <Icon name="refresh" /> {state.qualityBusy ? '检查中…' : '确定性复检'}
              </Button>
              <span className="muted small">重新制版并比较指纹</span>
            </div>
            <p className="muted small">
              桌面端制版任务在独立 worker 中运行（超时、崩溃隔离、取消会终止 worker）；取消或失败都不会破坏已保存的项目。相同输入与参数应产生相同指纹。
            </p>
          </div>
        </Panel>

        <Panel title="对象 → 针法映射" subtitle="刺绣顺序由制版规划，不沿用图层顺序">
          {mapping.length === 0 ? (
            <EmptyState title="没有刺绣对象" description="导入或生成设计后自动映射。" />
          ) : (
            <table className="mini-table">
              <thead>
                <tr><th>#</th><th>对象</th><th>针法</th><th>线色</th><th>状态</th></tr>
              </thead>
              <tbody>
                {mapping.map(({ embroidery, design }) => (
                  <tr
                    key={embroidery.id}
                    className={selectedId && design?.id === selectedId ? 'is-active' : undefined}
                    onClick={() => design && state.actions.setSelected(design.id)}
                  >
                    <td>{embroidery.sequence}</td>
                    <td className="ellipsis">{design?.name ?? embroidery.designObjectId}</td>
                    <td>{STITCH_LABELS[embroidery.stitchType]}</td>
                    <td>
                      <span className="inline-swatch" style={{ background: threadHex(project.embroidery.threadPalette, embroidery.threadColorId) }} />
                      {project.embroidery.threadPalette.find((thread) => thread.id === embroidery.threadColorId)?.name ?? '—'}
                    </td>
                    <td>{embroidery.status === 'ready' ? '就绪' : '待更新'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </aside>

      <section className="view-column view-column--center">
        <div className="canvas-toolbar">
          <div className="button-row">
            <span className={`dot ${run ? 'dot--ok' : 'dot--idle'}`} />
            <span className="canvas-hint">
              {run ? `${run.engineId} ${run.engineVersion} · ${formatDuration(run.durationMs / 1000)} · 指纹 ${run.fingerprint.slice(0, 10)}` : '尚未执行引擎'}
            </span>
          </div>
          <div className="button-row">
            <Badge tone={errors.length > 0 ? 'fail' : warningsOnly.length > 0 ? 'warn' : validation.length === 0 ? 'ok' : 'info'}>
              校验 {validation.length === 0 ? '通过' : `${validation.length} 条`}
            </Badge>
            <Badge tone={quality?.passed ? 'ok' : quality ? 'warn' : 'neutral'}>
              {quality ? `质量分 ${quality.score}` : '未质检'}
            </Badge>
          </div>
        </div>
        <div className="stitch-stage">
          {project.stitches.length > 0 ? (
            <StitchCanvas project={project} progress={1} />
          ) : (
            <DesignCanvas
              project={project}
              selectedId={selectedId}
              zoom={1}
              onSelect={(id) => state.actions.setSelected(id)}
            />
          )}
        </div>
        <div className="stat-strip">
          <Stat label="普通针" value={formatNumber(stats.stats.normal)} />
          <Stat label="跳针" value={formatNumber(stats.stats.jump)} />
          <Stat label="剪线 / 换色" value={`${formatNumber(stats.stats.trim)} / ${formatNumber(stats.stats.colorChanges)}`} />
          <Stat label="走线距离" value={`${Math.round(stats.stats.travelMm)} mm`} />
        </div>
      </section>

      <aside className="view-column view-column--right">
        <Panel title="输入校验" subtitle="引擎返回的结构化问题；错误定位到对象 ID">
          {validation.length === 0 ? (
            <EmptyState title="没有校验问题" description="输入几何、参数与面料约束均通过。" />
          ) : (
            <ul className="issue-list">
              {validation.map((issue, index) => (
                <li key={`${issue.code}-${index}`} className={`issue issue--${issue.severity}`}>
                  <div className="issue-head">
                    <Badge tone={issue.severity === 'error' ? 'fail' : 'warn'}>{issue.severity}</Badge>
                    <code>{issue.code}</code>
                    {issue.objectId ? <span className="muted ellipsis">{nameOfObject(issue.objectId)}</span> : null}
                  </div>
                  <p>{issue.message}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="质量检查" subtitle={quality ? `${quality.checks.length} 项 · 复检 ${quality.id}` : '制版成功后自动执行'}>
          {quality ? (
            <ul className="check-list">
              {quality.checks.map((check) => (
                <li key={check.id} className={`check check--${check.status}`}>
                  <span className="check-icon">
                    <Icon name={check.status === 'pass' ? 'check' : check.status === 'warn' ? 'alert' : check.status === 'fail' ? 'cross' : 'info'} />
                  </span>
                  <div>
                    <strong>{check.label}</strong>
                    <p>{check.detail}</p>
                    {check.locations && check.locations.length > 0 ? (
                      <ul className="location-list">
                        {check.locations.slice(0, 4).map((location, index) => (
                          <li key={`${check.id}-loc-${index}`}>
                            {location.objectId ? `${nameOfObject(location.objectId)}${location.stitchIndex !== undefined ? ' · ' : ''}` : ''}
                            {location.stitchIndex !== undefined ? `针迹 #${location.stitchIndex}` : ''}
                            {location.note ? `${location.objectId || location.stitchIndex !== undefined ? ' · ' : ''}${location.note}` : ''}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="尚未质检" description="点击「确定性复检」或重新制版触发检查。" />
          )}
        </Panel>

        <Panel title="引擎提示" subtitle={run ? `参数哈希 ${run.paramsHash.slice(0, 10)}` : '无'}>
          {warnings.length > 0 ? (
            <ul className="note-list note-list--warn">
              {warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          ) : (
            <p className="muted small">本次运行没有额外警告。</p>
          )}
          <Button variant="ghost" size="sm" onClick={() => state.actions.setView('simulate')} disabled={project.stitches.length === 0}>
            <Icon name="play" /> 查看针迹模拟
          </Button>
        </Panel>
      </aside>
    </div>
  );
}
