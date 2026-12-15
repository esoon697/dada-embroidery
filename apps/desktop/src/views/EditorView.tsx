import { useMemo, useState } from 'react';
import type { PathObject, StitchType, UnderlayType } from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { DesignCanvas } from '../components/DesignCanvas';
import {
  Badge,
  Button,
  EmptyState,
  NumberField,
  Panel,
  SelectField,
  Toggle,
} from '../components/Controls';
import { Icon } from '../components/Icons';
import { formatMm, formatNumber, threadHex } from '../lib/format';

const STITCH_LABELS: Record<StitchType, string> = {
  tatami: '榻榻米填充',
  satin: '缎面（Satin）',
  running: '平针走线',
  fill: '轮廓填充',
};

const UNDERLAY_LABELS: Record<UnderlayType, string> = {
  none: '不打底',
  center: '中心线打底',
  edge: '轮廓边打底',
};

export function EditorView(): JSX.Element {
  const state = useWorkspace();
  const { project, selectedId, busy, quality } = state;
  const [zoom, setZoom] = useState(1);
  const [nodeEdit, setNodeEdit] = useState(false);
  const [nameDraft, setNameDraft] = useState<string | null>(null);

  const objects = useMemo(() => [...project.design.objects].sort((a, b) => b.zOrder - a.zOrder), [project.design.objects]);
  const selected = useMemo(
    () => project.design.objects.find((object) => object.id === selectedId) ?? null,
    [project.design.objects, selectedId],
  );
  const embroidery = useMemo(
    () => project.embroidery.objects.find((object) => object.designObjectId === selected?.id) ?? null,
    [project.embroidery.objects, selected?.id],
  );
  const threadName = (id: string): string =>
    project.embroidery.threadPalette.find((thread) => thread.id === id)?.name ?? id;

  const pathSelected = selected && selected.type === 'path' ? (selected as PathObject) : null;

  return (
    <div className="view-grid view-grid--editor">
      <aside className="view-column view-column--left">
        <Panel
          title="图层与对象"
          subtitle="图层顺序与针迹顺序相互独立"
          actions={
            <Button size="sm" variant="ghost" onClick={() => state.actions.applySuggestedTypes()}>
              <Icon name="needle" /> 匹配针法
            </Button>
          }
        >
          {objects.length === 0 ? (
            <EmptyState
              title="没有可编辑对象"
              description="先去设计页生成或导入图案。"
              action={<Button variant="secondary" onClick={() => state.actions.setView('design')}>去设计</Button>}
            />
          ) : (
            <ul className="layer-list">
              {objects.map((object) => {
                const emb = project.embroidery.objects.find((item) => item.designObjectId === object.id);
                return (
                  <li key={object.id} className={selectedId === object.id ? 'layer-row is-active' : 'layer-row'}>
                    <button type="button" className="layer-main" onClick={() => state.actions.setSelected(object.id)}>
                      <span
                        className="object-dot"
                        style={{ background: object.type === 'path' ? object.fillColor : '#7cc4ff' }}
                      />
                      <span className="layer-name">
                        {object.name}
                        <small>
                          {emb ? STITCH_LABELS[emb.stitchType] : '未映射针法'} · {emb ? threadName(emb.threadColorId) : '—'}
                        </small>
                      </span>
                    </button>
                    <div className="layer-tools">
                      <button
                        type="button"
                        className="icon-btn"
                        title={object.visible ? '隐藏' : '显示'}
                        onClick={() => state.actions.toggleVisible(object.id)}
                      >
                        <Icon name={object.visible ? 'eye' : 'eyeOff'} size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title={object.locked ? '解锁' : '锁定'}
                        onClick={() => state.actions.toggleLocked(object.id)}
                      >
                        <Icon name={object.locked ? 'lock' : 'unlock'} size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="上移"
                        onClick={() => state.actions.reorderObject(object.id, 1)}
                      >
                        <Icon name="chevronUp" size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="下移"
                        onClick={() => state.actions.reorderObject(object.id, -1)}
                      >
                        <Icon name="chevronDown" size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="button-row">
            <Button variant="ghost" size="sm" onClick={() => state.actions.undo()} disabled={state.past.length === 0}>
              <Icon name="undo" /> 撤销
            </Button>
            <Button variant="ghost" size="sm" onClick={() => state.actions.redo()} disabled={state.future.length === 0}>
              <Icon name="redo" /> 重做
            </Button>
            <span className="muted small">历史 {state.past.length} 步</span>
          </div>
        </Panel>
      </aside>

      <section className="view-column view-column--center">
        <div className="canvas-toolbar">
          <div className="button-row">
            <Button size="sm" variant="ghost" onClick={() => setZoom((value) => Math.max(0.25, value - 0.1))}>
              <Icon name="zoomOut" />
            </Button>
            <span className="zoom-label">{Math.round(zoom * 100)}%</span>
            <Button size="sm" variant="ghost" onClick={() => setZoom((value) => Math.min(3, value + 0.1))}>
              <Icon name="zoomIn" />
            </Button>
            <Button size="sm" variant={nodeEdit ? 'primary' : 'ghost'} onClick={() => setNodeEdit((value) => !value)}>
              <Icon name="nodes" /> 节点编辑
            </Button>
          </div>
          <div className="button-row">
            <Badge tone={state.stitchStale || project.stitches.length === 0 ? 'warn' : 'ok'}>
              {project.stitches.length === 0 ? '未制版' : state.stitchStale ? '针迹待更新' : '针迹已同步'}
            </Badge>
            <Button
              variant="primary"
              onClick={() => void state.actions.digitize()}
              disabled={busy !== null || objects.length === 0}
            >
              <Icon name="needle" /> {busy === 'digitize' ? '制版中…' : '重新制版'}
            </Button>
          </div>
        </div>
        <div className="canvas-stage">
          <DesignCanvas
            project={project}
            selectedId={selectedId}
            zoom={zoom}
            nodeEdit={nodeEdit}
            onSelect={(id) => state.actions.setSelected(id)}
          />
        </div>
        <div className="canvas-footer">
          <span>{selected ? `选中：${selected.name}` : '未选中对象'}</span>
          {pathSelected ? (
            <span>
              {pathSelected.rings.length} 条轮廓 · {pathSelected.rings.reduce((sum, ring) => sum + ring.length, 0)} 个节点
            </span>
          ) : selected ? (
            <span>图像对象（可作为参考底图）</span>
          ) : null}
          <span className="muted">拖动对象移动，开启节点编辑后可拖动顶点</span>
        </div>
      </section>

      <aside className="view-column view-column--right">
        {selected ? (
          <>
            <Panel title="对象属性" subtitle={`${selected.type === 'path' ? '矢量路径' : '位图参考'} · z=${selected.zOrder}`}>
              <div className="stack">
                <div className="field">
                  <span className="field-label">名称</span>
                  <div className="inline-flex">
                    <input
                      className="input"
                      value={nameDraft ?? selected.name}
                      onChange={(event) => setNameDraft(event.target.value)}
                      onBlur={() => {
                        if (nameDraft !== null) {
                          state.actions.renameObject(selected.id, nameDraft);
                          setNameDraft(null);
                        }
                      }}
                    />
                  </div>
                </div>
                {selected.type === 'path' ? (
                  <>
                    <div className="field">
                      <span className="field-label">填充色</span>
                      <div className="inline-flex">
                        <input
                          className="color-input"
                          type="color"
                          value={pathSelected?.fillColor ?? '#cccccc'}
                          onChange={(event) => state.actions.setFillColor(selected.id, event.target.value)}
                        />
                        <code>{pathSelected?.fillColor}</code>
                      </div>
                    </div>
                    <div className="palette-grid">
                      {project.embroidery.threadPalette.map((thread) => (
                        <button
                          key={thread.id}
                          type="button"
                          className="palette-cell"
                          title={thread.name}
                          style={{ background: thread.hex }}
                          onClick={() => state.actions.setFillColor(selected.id, thread.hex)}
                        />
                      ))}
                    </div>
                    <div className="button-row">
                      <Button variant="ghost" size="sm" onClick={() => state.actions.duplicateObject(selected.id)}>
                        <Icon name="copy" /> 复制
                      </Button>
                      <Button variant="danger" size="sm" onClick={() => state.actions.deleteObject(selected.id)}>
                        <Icon name="trash" /> 删除
                      </Button>
                    </div>
                  </>
                ) : (
                  <p className="muted small">图像对象仅用于参考，不会被制版；追踪后的路径对象可正常编辑。</p>
                )}
              </div>
            </Panel>

            {embroidery ? (
              <Panel
                title="针法与参数"
                subtitle={`刺绣顺序 #${embroidery.sequence} · ${embroidery.status === 'stale' ? '参数已修改，需重新制版' : '已同步'}`}
                actions={<Badge tone={embroidery.status === 'stale' ? 'warn' : 'ok'}>{embroidery.status}</Badge>}
              >
                <div className="stack">
                  <SelectField<StitchType>
                    label="针法"
                    value={embroidery.stitchType}
                    options={(Object.keys(STITCH_LABELS) as StitchType[]).map((value) => ({
                      value,
                      label: STITCH_LABELS[value],
                    }))}
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { stitchType: value })}
                  />
                  <SelectField<string>
                    label="绣线颜色"
                    value={embroidery.threadColorId}
                    options={project.embroidery.threadPalette.map((thread) => ({
                      value: thread.id,
                      label: `${thread.name} · ${thread.hex}`,
                    }))}
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { threadColorId: value })}
                  />
                  <div className="thread-preview">
                    <span className="swatch-dot" style={{ background: threadHex(project.embroidery.threadPalette, embroidery.threadColorId) }} />
                    <span>{threadName(embroidery.threadColorId)}</span>
                    <span className="muted">跳针距离 {formatMm(embroidery.parameters.maxStitchLengthMm)}</span>
                  </div>
                  <SelectField<UnderlayType>
                    label="打底"
                    value={embroidery.parameters.underlay}
                    options={(Object.keys(UNDERLAY_LABELS) as UnderlayType[]).map((value) => ({
                      value,
                      label: UNDERLAY_LABELS[value],
                    }))}
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { underlay: value })}
                  />
                  <NumberField
                    label="针距（密度）"
                    value={embroidery.parameters.densityMm}
                    min={0.2}
                    max={1.2}
                    step={0.05}
                    unit="mm"
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { densityMm: value })}
                  />
                  <NumberField
                    label="填充角度"
                    value={embroidery.parameters.angleDeg}
                    min={0}
                    max={180}
                    step={5}
                    unit="°"
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { angleDeg: value })}
                  />
                  <NumberField
                    label="收缩补偿"
                    value={embroidery.parameters.pullCompensationMm}
                    min={0}
                    max={0.8}
                    step={0.05}
                    unit="mm"
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { pullCompensationMm: value })}
                  />
                  <NumberField
                    label="最大针长"
                    value={embroidery.parameters.maxStitchLengthMm}
                    min={3}
                    max={12}
                    step={0.5}
                    unit="mm"
                    onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { maxStitchLengthMm: value })}
                  />
                  <div className="hint-block">
                    <Icon name="info" />
                    <p>以上参数都会写入制版快照；修改不会立即覆盖针迹，重新制版后生效，可撤销。</p>
                  </div>
                </div>
              </Panel>
            ) : (
              <Panel title="针法与参数">
                <EmptyState title="该对象尚未映射针法" description="点击左侧「匹配针法」或重新导入后可编辑参数。" />
              </Panel>
            )}
          </>
        ) : (
          <Panel title="对象属性">
            <EmptyState title="没有选中对象" description="在画布或图层列表中点击一个对象。" />
          </Panel>
        )}

        {quality ? (
          <Panel title="最近检查" subtitle={`质量分 ${quality.score}`}>
            <div className="stack">
              {quality.checks.slice(0, 4).map((check) => (
                <div key={check.id} className="mini-check">
                  <Icon name={check.status === 'pass' ? 'check' : check.status === 'fail' ? 'cross' : 'alert'} />
                  <div>
                    <strong>{check.label}</strong>
                    <p>{check.detail}</p>
                  </div>
                </div>
              ))}
              <div className="kv">
                <span>估算针数</span>
                <strong>{formatNumber(quality.metrics.stitchCount)}</strong>
              </div>
            </div>
          </Panel>
        ) : null}
      </aside>
    </div>
  );
}
