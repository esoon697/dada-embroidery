import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_HOOPS,
  FABRIC_PROFILES,
  PLAYBACK_BASE_DURATION_MS,
  advancePlaybackCursor,
  computeStitchMetrics,
  findHoop,
  objectBounds,
  type EmbroideryParameters,
  type PathObject,
  type StitchType,
  type UnderlayType,
  type Vec2,
} from '@aemb/core';
import { DST_STATUS } from '../../application/WorkbenchWorkflow';
import { StitchPlanService } from '../../application/StitchPlanService';
import { StitchSwatch } from './StitchSwatch';
import { useWorkspace } from '../../state/workspace';
import { Badge, Button, EmptyState, NumberField, SelectField, SwatchRow, Toggle } from '../Controls';
import { Disclosure } from '../Disclosure';
import { Select } from '../Select';
import { Icon } from '../Icons';
import { switchTab } from '../Motion';
import { formatDuration, formatMm, formatNumber, STITCH_LABELS, threadHex, threadLabel } from '../../lib/format';
import {
  availableEngineChoices,
  parameterSpecsFor,
  supportedStitchTypes,
  type ParameterKey,
  type ParameterSpec,
} from '../../application/EngineCapabilityService';
import { issueCounts, presentIssues, type IssueCategory, type PresentedIssue } from '../../application/ValidationPresentation';
import type { EmbroideryPanel } from '../../state/shellSlice';

const STITCH_DESCRIPTIONS: Record<StitchType, string> = {
  tatami: '平行针行填满区域',
  fill: '按角度扫描填充',
  satin: '窄长区域来回缎纹',
  running: '轮廓与细线走线',
  bean: '三过针豆针立体线',
};

const UNDERLAY_LABELS: Record<UnderlayType, string> = {
  none: '不打底',
  center: '中心线打底',
  edge: '轮廓边打底',
  zigzag: '之字形打底',
};

const ISSUE_CATEGORY_LABEL: Record<IssueCategory, string> = {
  stitch: '针迹质量',
  design: '设计完整性',
  machine: '机器兼容性',
};

const SPEED_OPTIONS = ['0.5', '1', '2', '4', '8'] as const;

function specFor(specs: ParameterSpec[], key: ParameterKey): ParameterSpec | undefined {
  return specs.find((spec) => spec.key === key);
}

function specDisabled(spec: ParameterSpec | undefined): boolean {
  return !spec || spec.engineSupport === 'unavailable';
}

const STITCH_SAMPLE: Record<StitchType, string> = {
  tatami: 'M3 9l5-5m-5 10 5-5m2-2 3-3M3 19l10-10m2-2 3-3M7 20l5-5m2-2 9-9M12 20l10-10m2-2 4-4M17 20l6-6m2-2 8-8M22 20l11-11m-6 11 6-6m-1 6 1-1',
  fill: 'M2 19 10 5M7 19 15 5M12 19 20 5M17 19 25 5M22 19 30 5M27 19 35 5',
  satin: 'M2 19l2-10m1 8L7 7m1 9 2-10m1 10 2-10m1 11 2-10m1 12 2-10m1 12 2-10m1 10 2-10m1 9 2-10m1 8 2-10m1 7 2-10',
  running: 'M2 16q4-6 7-6m4 0 7 4m5 1q5-1 9-7',
  bean: 'M2 14l4-4 4 1m3 1 4 3 4 1m4-1 4-3 4-5',
};

function StitchTypeGrid({
  value,
  onChange,
  engineTypes,
}: {
  value: StitchType;
  onChange: (type: StitchType) => void;
  engineTypes: StitchType[];
}): JSX.Element {
  const all: StitchType[] = ['tatami', 'fill', 'satin', 'running', 'bean'];
  return (
    <div className="stitch-type-grid studio-stitch-grid" role="radiogroup" aria-label="针法类型">
      {all.map((type) => {
        const available = engineTypes.includes(type);
        return (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={value === type}
            disabled={!available}
            title={available ? STITCH_DESCRIPTIONS[type] : '当前引擎能力清单未开放此针法'}
            className={value === type ? 'stitch-type-card is-active' : 'stitch-type-card'}
            onClick={() => onChange(type)}
          >
            <svg width="35" height="24" viewBox="0 0 36 24" fill="none" stroke="currentColor"
              strokeWidth={type === 'bean' ? 4 : 2.4} strokeLinecap="round" aria-hidden="true">
              <path d={STITCH_SAMPLE[type]}/>
            </svg>
            <strong>{STITCH_LABELS[type]}</strong>
          </button>
        );
      })}
    </div>
  );
}

export function StitchParamsPanel({
  onUseDirectionTool,
  directionActive,
}: {
  onUseDirectionTool: () => void;
  directionActive: boolean;
}): JSX.Element {
  const state = useWorkspace();
  const { project, selectedId, appInfo, actions } = state;
  const designObject = project.design.objects.find((object) => object.id === selectedId) ?? null;
  const pathObject = designObject?.type === 'path' ? (designObject as PathObject) : null;
  const embroidery = designObject
    ? project.embroidery.objects.find((item) => item.designObjectId === designObject.id) ?? null
    : null;
  const specs = useMemo(
    () => (embroidery ? parameterSpecsFor(appInfo?.engine ?? null, embroidery.stitchType) : []),
    [appInfo?.engine, embroidery],
  );
  const engineTypes = useMemo(() => supportedStitchTypes(appInfo?.engine ?? null), [appInfo?.engine]);
  const [startDraft, setStartDraft] = useState<Vec2>({ x: 0, y: 0 });
  const [endDraft, setEndDraft] = useState<Vec2>({ x: 0, y: 0 });

  useEffect(() => {
    setStartDraft(embroidery?.startPoint ? { ...embroidery.startPoint } : { x: 0, y: 0 });
    setEndDraft(embroidery?.endPoint ? { ...embroidery.endPoint } : { x: 0, y: 0 });
  }, [selectedId, embroidery?.id, embroidery?.startPoint?.x, embroidery?.startPoint?.y, embroidery?.endPoint?.x, embroidery?.endPoint?.y]);

  if (!designObject) {
    return (
      <div className="studio-rail-empty studio-rail-empty--panel">
        <Icon name="needle" size={24} />
        <h4>选择一个刺绣对象</h4>
        <p>在画布或左侧“绣序”中选择对象，修改针法、密度、角度、打底、补偿与起终点。所有修改会在整份计划摘要核对后标为待更新。</p>
      </div>
    );
  }
  if (!embroidery) {
    return (
      <div className="studio-rail-empty studio-rail-empty--panel">
        <Icon name="info" size={24} />
        <h4>{designObject.name}</h4>
        <p>这是参考图对象，不参与刺绣与制版。请选择左侧“绣序”里的刺绣对象。</p>
      </div>
    );
  }

  const setParam = <K extends keyof EmbroideryParameters>(key: K, value: EmbroideryParameters[K]): void => {
    actions.updateEmbroidery(embroidery.id, { [key]: value } as Partial<EmbroideryParameters>);
  };
  const numberField = (key: ParameterKey, labelOverride?: string): JSX.Element | null => {
    const spec = specFor(specs, key);
    if (!spec) return null;
    const value = embroidery.parameters[key as keyof EmbroideryParameters];
    if (typeof value !== 'number') return null;
    const disabled = specDisabled(spec);
    return (
      <div key={key} className="studio-param-row">
        <NumberField
          label={labelOverride ?? spec.label}
          value={value}
          min={spec.min ?? 0}
          max={spec.max ?? 100}
          step={spec.step ?? 0.1}
          unit={spec.unit}
          disabled={disabled}
          onChange={(next) => setParam(key as keyof EmbroideryParameters, next as never)}
        />
        {disabled && spec.reason ? <small className="studio-spec-reason">{spec.reason}</small> : null}
      </div>
    );
  };

  const unavailableSpecs = specs.filter((spec) => spec.engineSupport === 'unavailable' && spec.key !== 'angleDeg' && spec.key !== 'underlay');
  const angleSpec = specFor(specs, 'angleDeg');
  const underlaySpec = specFor(specs, 'underlay');
  const supportsDirection = embroidery.stitchType === 'fill' || embroidery.stitchType === 'tatami';
  const { threadPalette, objects } = project.embroidery;
  // Keep the quick choices in palette order and always include the selected spool.
  const used = new Set(objects.map(item => item.threadColorId));
  const swatches = threadPalette.filter(thread => used.has(thread.id)).slice(0, 6);
  const current = threadPalette.find(thread => thread.id === embroidery.threadColorId);
  if (current && !swatches.includes(current)) swatches[5] = current;

  return (
    <div className="studio-inspector studio-stitch-panel">
      <header className="studio-inspector-head">
        <div>
          <h3>{designObject.name}</h3>
          <p className="muted small">
            绣序 #{embroidery.sequence + 1} · {STITCH_LABELS[embroidery.stitchType]}
            {embroidery.manuallyEdited ? ' · 已手工设置' : ' · 建议值'}
          </p>
        </div>
        <Badge tone={embroidery.manuallyEdited ? 'warn' : 'info'}>{embroidery.manuallyEdited ? '手工' : '建议'}</Badge>
      </header>

      <section className="studio-inspector-section studio-thread-picker">
        <SelectField<string>
          label="绣线颜色"
          value={embroidery.threadColorId}
          options={threadPalette.map(thread => ({ value: thread.id, label: threadLabel(thread) }))}
          onChange={id => actions.setObjectsThreadColor([designObject.id], id)}
        />
        <SwatchRow colors={swatches} selectedColorId={embroidery.threadColorId}
          value={threadHex(threadPalette, embroidery.threadColorId)} paletteNames
          onChange={(_, id) => actions.setObjectsThreadColor([designObject.id], id)}/>
      </section>

      <section className="studio-inspector-section">
        <h4>针法类型</h4>
        <StitchTypeGrid
          value={embroidery.stitchType}
          engineTypes={pathObject?.openContours ? engineTypes.filter(type => type === 'running' || type === 'bean') : engineTypes}
          onChange={(stitchType) => actions.updateObjectStyles([designObject.id], { stitchType })}
        />
        {!engineTypes.includes(embroidery.stitchType) ? (
          <div className="studio-error-card">
            <Icon name="alert" size={15} />
            <div><strong>当前针法未被引擎声明</strong><p>请选择当前引擎能力清单中的针法后再生成针迹。</p></div>
          </div>
        ) : null}
      </section>

      <section className="studio-inspector-section">
        <h4>针法与参数</h4>
        <StitchSwatch object={embroidery} color={threadHex(project.embroidery.threadPalette, embroidery.threadColorId)} />
        <div className="studio-form-grid">
          {numberField('densityMm')}
          {numberField('maxStitchLengthMm')}
          {numberField('minStitchLengthMm')}
          {numberField('pullCompensationMm')}
          {embroidery.stitchType === 'satin' ? numberField('satinSpacingMm') : null}
          {embroidery.stitchType === 'satin' ? numberField('satinLeanDeg') : null}
          {embroidery.stitchType === 'running' || embroidery.stitchType === 'bean' ? numberField('runningStitchLengthMm') : null}
        </div>

        <div className="studio-field-block">
          <span className="field-label">打底 {underlaySpec && specDisabled(underlaySpec) && underlaySpec.reason ? <small className="studio-spec-reason"> · {underlaySpec.reason}</small> : null}</span>
          <Select
            className="input select"
            value={embroidery.parameters.underlay}
            disabled={specDisabled(underlaySpec)}
            onChange={(event) => setParam('underlay', event.target.value as UnderlayType)}
            aria-label="打底"
          >
            {(Object.keys(UNDERLAY_LABELS) as UnderlayType[]).map((type) => (
              <option key={type} value={type}>{UNDERLAY_LABELS[type]}</option>
            ))}
          </Select>
        </div>

        {angleSpec ? (
          <div className="studio-field-block">
            <span className="field-label">填充角度 {angleSpec.engineSupport === 'unavailable' && angleSpec.reason ? <small className="studio-spec-reason"> · {angleSpec.reason}</small> : null}</span>
            <div className="angle-quick-row">
              <div className="chip-row">
                {[0, 45, 90, 135].map((angle) => (
                  <button
                    key={angle}
                    type="button"
                    disabled={specDisabled(angleSpec)}
                    className={Math.round(embroidery.parameters.angleDeg) % 180 === angle ? 'chip is-active' : 'chip'}
                    onClick={() => setParam('angleDeg', angle)}
                  >
                    {angle}°
                  </button>
                ))}
              </div>
              {numberField('angleDeg', '自定义角度')}
            </div>
          </div>
        ) : null}

        {supportsDirection ? (
          <div className="studio-field-block">
            <div className="button-row">
              <Button size="sm" variant={directionActive ? 'secondary' : 'ghost'} onClick={onUseDirectionTool}>
                <Icon name="direction" size={14} /> {directionActive ? '方向线工具已启用' : '在画布编辑方向线'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!embroidery.parameters.directionCenterMm}
                onClick={() => actions.setFillDirection(embroidery.id, embroidery.parameters.angleDeg, null)}
              >
                重置方向线
              </Button>
            </div>
            <p className="muted small">方向线只对填充/榻榻米生效；拖动端点改角度、拖动中点改相位。</p>
          </div>
        ) : null}

        {unavailableSpecs.length > 0 ? (
          <div className="studio-inline-notes">
            <span className="studio-kicker">能力清单说明</span>
            <ul>
              {unavailableSpecs.map((spec) => <li key={spec.key}>{spec.label}：{spec.reason ?? '当前引擎未开放'}</li>)}
            </ul>
          </div>
        ) : null}
      </section>

      <Disclosure className="studio-details">
        <summary>起终点、剪线与停机（写入制版事件）</summary>
        <div className="studio-details-body">
          <div className="studio-form-grid">
            <NumberField label="起点 X" value={startDraft.x} min={-100} max={1000} step={0.5} unit="mm" onChange={(value) => setStartDraft((prev) => ({ ...prev, x: value }))} />
            <NumberField label="起点 Y" value={startDraft.y} min={-100} max={1000} step={0.5} unit="mm" onChange={(value) => setStartDraft((prev) => ({ ...prev, y: value }))} />
            <NumberField label="终点 X" value={endDraft.x} min={-100} max={1000} step={0.5} unit="mm" onChange={(value) => setEndDraft((prev) => ({ ...prev, x: value }))} />
            <NumberField label="终点 Y" value={endDraft.y} min={-100} max={1000} step={0.5} unit="mm" onChange={(value) => setEndDraft((prev) => ({ ...prev, y: value }))} />
          </div>
          <div className="button-row studio-wrap-row">
            <Button size="sm" variant="secondary" onClick={() => actions.setEmbroideryConnection(embroidery.id, { startPoint: startDraft })}>写入入针点</Button>
            <Button size="sm" variant="secondary" onClick={() => actions.setEmbroideryConnection(embroidery.id, { endPoint: endDraft })}>写入出针点</Button>
            <Button size="sm" variant="ghost" disabled={!embroidery.startPoint && !embroidery.endPoint} onClick={() => actions.setEmbroideryConnection(embroidery.id, { startPoint: null, endPoint: null })}>清除起终点</Button>
          </div>
          <Toggle checked={embroidery.trimBefore !== false} onChange={(value) => actions.setEmbroideryConnection(embroidery.id, { trimBefore: value })} label="同色入针前剪线" />
          <Toggle checked={Boolean(embroidery.trimAfter)} onChange={(value) => actions.setEmbroideryConnection(embroidery.id, { trimAfter: value })} label="出针后剪线" />
          <Toggle checked={Boolean(embroidery.stopAfter)} onChange={(value) => actions.setEmbroideryConnection(embroidery.id, { stopAfter: value })} label="出针后停机" />
          <p className="muted small">起终点作为对象间连接锚点写入跳针/剪线事件，不改变轮廓内部的填充排序；换线时始终剪线。</p>
        </div>
      </Disclosure>

      <div className="button-row studio-params-foot">
        <Button size="sm" variant="ghost" onClick={() => actions.resetEmbroideryParameters(embroidery.id)}>
          <Icon name="refresh" size={14} /> 恢复默认参数
        </Button>
        {pathObject ? <span className="muted small">编号 {pathObject.id.slice(-6)} · {computeObjectAreaLabel(pathObject)}</span> : null}
      </div>
    </div>
  );
}

function computeObjectAreaLabel(object: PathObject): string {
  const bounds = objectBounds(object);
  return `${formatMm(bounds.maxX - bounds.minX)} × ${formatMm(bounds.maxY - bounds.minY)}`;
}

export function CraftPanel(): JSX.Element {
  const state = useWorkspace();
  const { project, appInfo, actions, planStatus, currentQuality, exportReadiness } = state;
  const runtime = project.runtime;
  const hoopId = runtime?.selectedHoopId ?? '__canvas__';
  const hoop = findHoop(hoopId === '__canvas__' ? null : hoopId);
  const choices = availableEngineChoices(appInfo?.engine ?? null);
  const engine = appInfo?.engine;
  const failCount = exportReadiness.blockers.length;

  return (
    <div className="studio-inspector">
      <header className="studio-inspector-head">
        <div>
          <span className="studio-kicker">工艺 · 项目与引擎</span>
          <h3>绣框、面料与计划</h3>
          <p className="muted small">这些设置只属于制版工作区；改动后当前针迹计划按摘要进入待更新。</p>
        </div>
      </header>

      <section className="studio-inspector-section">
        <h4>项目与绣框</h4>
        <div className="studio-form-grid">
          <NumberField label="画布宽" value={project.design.canvas.widthMm} min={20} max={600} step={5} unit="mm" onChange={(value) => actions.setCanvasSize(value, project.design.canvas.heightMm)} />
          <NumberField label="画布高" value={project.design.canvas.heightMm} min={20} max={600} step={5} unit="mm" onChange={(value) => actions.setCanvasSize(project.design.canvas.widthMm, value)} />
        </div>
        <SelectField<string>
          label="绣框 / 机型"
          value={hoopId}
          options={[
            { value: '__canvas__', label: `未绑定机型（按画布 ${project.design.canvas.widthMm}×${project.design.canvas.heightMm} mm）` },
            ...DEFAULT_HOOPS.map((item) => ({ value: item.id, label: `${item.name} · ${item.widthMm}×${item.heightMm} mm` })),
          ]}
          onChange={(value) => actions.setSelectedHoop(value === '__canvas__' ? null : value)}
          hint={hoop ? `当前绣框：${hoop.widthMm}×${hoop.heightMm} mm` : '未绑定机型：质量报告按画布判定并明确标注'}
        />
        <label className="field">
          <span className="field-label">机型名称（占位档案）</span>
          <input
            key={runtime?.machineName ?? ''}
            className="input"
            defaultValue={runtime?.machineName ?? ''}
            placeholder="通用单头绣花机（占位）"
            onBlur={(event) => actions.setMachineName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur();
            }}
          />
          <span className="field-hint">只保存机型名称与所选绣框；当前导出格式为 DST。</span>
        </label>
      </section>

      <section className="studio-inspector-section">
        <h4>面料与工艺建议</h4>
        <SelectField<string>
          label="面料预设"
          value={project.embroidery.fabric.id}
          options={FABRIC_PROFILES.map((profile) => ({ value: profile.id, label: profile.name }))}
          onChange={(fabricId) => actions.setFabricProfile(fabricId)}
          hint={`最大针长 ${formatMm(project.embroidery.fabric.maxStitchLengthMm)} · 建议补偿 ${formatMm(project.embroidery.fabric.defaultPullCompensationMm)}`}
        />
        <div className="button-row">
          <Button size="sm" variant="secondary" onClick={() => actions.applyFabricSuggestion()} disabled={project.embroidery.objects.length === 0 || state.busy === 'digitize'}>
            <Icon name="sparkles" size={14} /> 应用面料建议
          </Button>
          <span className="muted small">{project.embroidery.fabric.notes}</span>
        </div>
      </section>

      <section className="studio-inspector-section">
        <h4>制版引擎能力</h4>
        {choices.length > 0 ? (
          <div className="studio-engine-card">
            <div className="studio-engine-head">
              <strong>{choices[0]!.label}</strong>
              <Badge tone="ok">内置 · 默认与验收引擎</Badge>
            </div>
            <p className="muted small">{choices[0]!.detail}</p>
            <div className="studio-kv"><span>开放针法</span><strong>{engine?.stitchTypes.join(' / ')}</strong></div>
            <div className="studio-kv"><span>导出格式</span><strong>{engine?.exportFormats.join(' / ')}</strong></div>
            <p className="muted small">当前只呈现已安装并验收的引擎；ZigZag / Ink/Stitch 适配与引擎切换属于后续独立项目，不把未验收引擎伪装成可选能力。</p>
          </div>
        ) : (
          <p className="muted small">尚未读取引擎能力。</p>
        )}
      </section>

      <section className="studio-inspector-section">
        <h4>当前针迹计划</h4>
        <div className="studio-kv"><span>状态</span><strong>{planStatus.fresh ? '已同步' : planStatus.missing ? '尚未生成' : planStatus.legacy ? '旧版计划 · 待更新' : '有变更 · 待更新'}</strong></div>
        {planStatus.plan ? (
          <>
            <div className="studio-kv"><span>质检</span><strong>
              {exportReadiness.ready && currentQuality ? `通过 · ${currentQuality.score} 分` :
                exportReadiness.reason === 'blocking-checks' ? `阻断 ${failCount} 项` : '待检测'}
            </strong></div>
            <Disclosure className="export-technical">
              <summary>查看制版信息</summary>
              <div className="studio-kv"><span>计划</span><code>{planStatus.plan.id.slice(0, 16)}</code></div>
              <div className="studio-kv"><span>引擎 / 版本</span><strong>{planStatus.plan.engine.id} {planStatus.plan.engine.version}</strong></div>
              <div className="studio-kv"><span>指纹</span><code>{planStatus.plan.fingerprint.slice(0, 12)}</code></div>
              <div className="studio-kv"><span>输入摘要</span><code>{planStatus.plan.inputDigest.slice(0, 12)}</code></div>
            </Disclosure>
          </>
        ) : null}
        <div className="studio-kv"><span>DST 导出</span><strong>{DST_STATUS[exportReadiness.reason]}</strong></div>
        <div className="button-row studio-wrap-row">
          <Button size="sm" variant="ghost" onClick={() => actions.openOverlay('simplify')} disabled={project.embroidery.objects.length === 0}>
            <Icon name="refresh" size={13} /> 简化设计…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => actions.setEmbroideryPanel('properties')}>
            <Icon name="pen" size={13} /> 对象属性
          </Button>
          <Button size="sm" variant="ghost" onClick={() => actions.clearCanvas()} disabled={project.design.objects.length === 0}>
            <Icon name="trash" size={13} /> 清空图案…
          </Button>
        </div>
        <p className="muted small">清空图案会移除画布对象，素材与版本记录仍会保留。</p>
      </section>
    </div>
  );
}

export function IssuesPanel({
  issues,
  onLocate,
  onRerun,
}: {
  issues: PresentedIssue[];
  onLocate: (issue: PresentedIssue) => void;
  onRerun: (deterministic: boolean) => void;
}): JSX.Element {
  const state = useWorkspace();
  const { planStatus, currentQuality, qualityBusy, exportReadiness, activeJob } = state;
  const [filter, setFilter] = useState<'all' | IssueCategory>('all');
  const counts = useMemo(() => issueCounts(issues), [issues]);
  const visible = filter === 'all' ? issues : issues.filter((issue) => issue.category === filter);
  const markerById = useMemo(() => new Map(issues.filter(issue => issue.stitchIndex !== undefined)
    .slice(0, 16).map((issue, i) => [issue.id, i])), [issues]);
  const canCompare = !StitchPlanService.isRawMachinePlan(planStatus.plan) && !StitchPlanService.hasManualStitchEdits(state.project);
  const canCheck = Boolean(planStatus.fresh && planStatus.plan) && !qualityBusy && activeJob?.kind !== 'digitize';

  return (
    <div className="studio-inspector studio-issues-panel">
      <header className="studio-inspector-head">
        <div>
          <span className="studio-kicker">针迹 · 图案 · 机器兼容性</span>
          <h3>{qualityBusy ? '正在检测' : DST_STATUS[exportReadiness.reason]}</h3>
          <p className="muted small">
            {planStatus.fresh && currentQuality
              ? `${currentQuality.score} 分 · ${exportReadiness.blockers.length} 项阻断 · ${exportReadiness.warnings.length} 类警告 · ${issues.length} 条明细`
              : planStatus.fresh ? '请运行质检，确认是否可以导出。' : '生成或更新针迹后可质检。'}
          </p>
        </div>
        <div className="button-row">
          <Button size="sm" variant="secondary" onClick={() => onRerun(false)} disabled={!canCheck}>
            <Icon name="refresh" size={13} /> {qualityBusy ? '检测中…' : currentQuality ? '重新检测' : '运行质检'}
          </Button>
          {canCompare && <Button size="sm" variant="ghost" onClick={() => onRerun(true)} disabled={!canCheck} title="重新生成并比较指纹与针迹序列">
            确定性复检
          </Button>}
        </div>
      </header>

      <div className="studio-issue-filter" role="tablist" aria-label="问题类别">
        {(['all', 'stitch', 'design', 'machine'] as const).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={filter === key ? 'studio-filter-chip is-active' : 'studio-filter-chip'}
            onClick={() => filter !== key && switchTab('issues', () => setFilter(key))}
          >
            {key === 'all' ? '全部' : ISSUE_CATEGORY_LABEL[key]}
            <span>{key === 'all' ? issues.length : counts.byCategory[key]}</span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="studio-rail-empty studio-rail-empty--panel">
          <Icon name={issues.length === 0 ? 'check' : 'info'} size={24} />
          <h4>{issues.length === 0 ? '没有需要处理的已知问题' : '当前筛选下没有问题'}</h4>
          <p>
            {exportReadiness.ready
              ? '当前针迹已通过质检，可以导出 DST。'
              : '生成针迹后会自动质检。点击问题可定位对象或针位。'}
          </p>
        </div>
      ) : (
        <ul className="studio-issue-list">
          {visible.map((issue) => {
            const markerIndex = markerById.get(issue.id) ?? -1;
            return (
            <li key={issue.id} className={`studio-issue studio-issue--${issue.severity}`}>
              <button type="button" className="studio-issue-btn" data-stitch-index={issue.stitchIndex} aria-current={issue.stitchIndex === state.focusedStitchIndex} onClick={() => onLocate(issue)}>
                <span className="studio-issue-index">{markerIndex >= 0 ? markerIndex + 1 : '·'}</span>
                <span className="studio-issue-copy">
                  <span className="studio-issue-meta">
                    <Badge tone={issue.severity === 'fail' ? 'fail' : issue.severity === 'warn' ? 'warn' : 'info'}>{issue.severity === 'fail' ? '阻断' : issue.severity === 'warn' ? '警告' : '提示'}</Badge>
                    <small title={issue.checkId}>{ISSUE_CATEGORY_LABEL[issue.category]}</small>
                    {issue.stitchIndex !== undefined ? <small className="studio-issue-loc">针 #{issue.stitchIndex + 1}</small> : issue.objectId ? <small className="studio-issue-loc">对象 {issue.objectId.slice(-6)}</small> : null}
                  </span>
                  <strong>{issue.title}</strong>
                  <span>{issue.detail.replace(/^stitch \d+ · /, '')}</span>
                </span>
                <Icon name="chevronRight" size={14} />
              </button>
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

