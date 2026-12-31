import { useEffect, useState } from 'react';
import { objectBounds, type PathObject } from '@aemb/core';
import { useWorkspace } from '../../state/workspace';
import { Button, NumberField, SwatchRow } from '../Controls';
import { Icon } from '../Icons';
import { IconAction } from '../IconAction';
import { GeometrySection, PanelSection, TransformActions } from './PanelSection';
import { Select } from '../Select';
import { formatNumber, STITCH_LABELS, threadLabel } from '../../lib/format';

export function PatternInspector({ onEditLettering, onBatch, parentName, selectParent }: {
  parentName?: string;
  selectParent?: () => void;
  onEditLettering: (target: PathObject) => void;
  onBatch: (target: PathObject) => void;
}): JSX.Element {
  const state = useWorkspace();
  const { project, selectedId, actions } = state;
  const selected = project.design.objects.find((object) => object.id === selectedId) ?? null;
  const [nameDraft, setNameDraft] = useState(selected?.name ?? '');
  const [confirmOutline, setConfirmOutline] = useState<string | null>(null);
  useEffect(() => { setConfirmOutline(null); }, [selectedId, selected?.updatedAt]);
  useEffect(() => {
    setNameDraft(selected?.name ?? '');
  }, [selected?.id, selected?.name]);

  const pathObject = selected?.type === 'path' ? (selected as PathObject) : null;
  const selectedEmb = selected
    ? project.embroidery.objects.find((item) => item.designObjectId === selected.id) ?? null
    : null;
  const bounds = selected ? objectBounds(selected) : null;
  const swatches = project.embroidery.threadPalette;

  const current = swatches.find(color => selectedEmb ? color.id === selectedEmb.threadColorId
    : color.hex.toLowerCase() === pathObject?.fillColor.toLowerCase());
  const quickColors = swatches.slice(0,8);
  if (current && !quickColors.includes(current)) quickColors[7] = current;
  const setColor = (hex: string, id: string) => {
    if (!pathObject) return;
    if (selectedEmb) actions.setObjectsThreadColor([pathObject.id], id);
    else actions.setFillColor(pathObject.id, hex);
  };

  return (
    <div className={selected ? 'pattern-inspector' : 'studio-inspector'}>
      {selected ? <header className="panel-subject">
        <span className="subject-icon" style={{ backgroundColor: pathObject?.fillColor }}>
          {!pathObject && <Icon name="image"/>}
        </span>
        <div>
          <strong className="ellipsis" title={selected.name}>{selected.name}</strong>
          {selectParent ? <button className="panel-parent ellipsis" type="button" aria-label="选中整个图案"
            title="选中整个图案" onClick={selectParent}>← {parentName || '整个图案'}</button>
            : <small>{pathObject?.lettering ? '绣字' : pathObject ? '矢量路径' : '参考图'}</small>}
        </div>
        <IconAction icon={selected.visible ? 'eye' : 'eyeOff'} label={selected.visible ? '隐藏对象' : '显示对象'}
          onClick={() => actions.toggleVisible(selected.id)}/>
        <IconAction icon={selected.locked ? 'lock' : 'unlock'} label={selected.locked ? '解锁对象' : '锁定对象'}
          onClick={() => actions.toggleLocked(selected.id)}/>
      </header> : <header className="studio-inspector-head"><h3>画布概览</h3></header>}

      {!selected ? (
        <section className="studio-inspector-section">
          <h4>图案</h4>
          <div className="studio-kv"><span>图案对象</span><strong>{formatNumber(project.design.objects.length)} 个</strong></div>
          <div className="studio-kv"><span>刺绣对象</span><strong>{formatNumber(project.embroidery.objects.length)} 个</strong></div>
          <div className="studio-kv"><span>针迹计划</span><strong>{state.planStatus.fresh ? '已同步' : state.planStatus.plan ? '待更新' : '尚未制版'}</strong></div>
          <div className="button-row">
            <Button size="sm" variant="secondary" onClick={() => actions.openOverlay('simplify')} disabled={project.embroidery.objects.length === 0}>
              <Icon name="refresh" size={13} /> 简化设计…
            </Button>
            <Button size="sm" variant="ghost" onClick={() => actions.focusEmbroidery('craft')} disabled={project.embroidery.objects.length === 0}>
              <Icon name="needle" size={13} /> 工艺
            </Button>
          </div>
        </section>
      ) : (
        <>
          {pathObject?.lettering && <section className="studio-inspector-section" data-testid="lettering-properties">
            <h4>单行绣字</h4>
            <div className="ellipsis" title={pathObject.lettering.text} data-testid="lettering-content">{pathObject.lettering.text}</div>
            <p className="small muted">{pathObject.lettering.font} · 字高 {pathObject.lettering.heightMm} mm · 字距 {pathObject.lettering.spacingMm} mm</p>
            {state.planStatus.plan?.source?.kind === 'machine-document'
              ? <p className="small muted">请先将机器针迹转换为图形。</p>
              : confirmOutline === selectedId && !selected.locked ? <>
                <p className="small">将拆为 {pathObject.lettering.ringCounts.length} 个普通图形，之后可编辑节点。若要再改字，请撤销转换。</p>
                <div className="button-row">
                  <Button size="sm" onClick={() => setConfirmOutline(null)}>取消</Button>
                  <Button size="sm" data-testid="lettering-confirm-outline" onClick={() => {
                    setConfirmOutline(null);
                    actions.convertLettering(pathObject);
                  }}>确认转换</Button>
                </div>
              </> : <div className="button-row studio-wrap-row">
                <Button size="sm" variant="gold" disabled={selected.locked} data-testid="lettering-edit"
                  onClick={() => onEditLettering(pathObject)}>编辑绣字</Button>
                <Button size="sm" disabled={selected.locked} data-testid="lettering-batch"
                  onClick={() => onBatch(pathObject)}>批量姓名贴</Button>
                <Button size="sm" disabled={selected.locked} data-testid="lettering-outline"
                  onClick={() => setConfirmOutline(selected.id)}>转为普通图形</Button>
              </div>}
          </section>}
          {bounds && <GeometrySection>
            <div className="studio-geometry" key={selected.id}>
              {([
                ['width', '宽', bounds.maxX - bounds.minX], ['height', '高', bounds.maxY - bounds.minY],
                ['x', 'X', bounds.minX], ['y', 'Y', bounds.minY]
              ] as const).map(([field, label, value]) => {
                const size = field === 'width' || field === 'height';
                return <NumberField key={field} label={label} displayDecimals={2} value={+value.toFixed(3)}
                  disabled={selected.locked || (size && value < 0.1)} min={size ? 0.1 : -5000} max={5000}
                  onChange={next => actions.setObjectBounds(selected.id, { [field]: next })}/>;
              })}
            </div>
            {pathObject && <TransformActions disabled={selected.locked}
              onCenter={() => actions.centerObject(pathObject.id, 'both')}
              onRotate={angle => actions.rotateObject(pathObject.id, angle)}
              path={{
                flip: axis => actions.flipObject(pathObject.id, axis),
                fit: () => actions.fitObjectToCanvas(pathObject.id)
              }}/>}
          </GeometrySection>}
          {pathObject && <PanelSection title={selectedEmb ? '绣线' : '对象颜色'} icon="spool" expanded
            summary={selectedEmb && '绣序 '+(selectedEmb.sequence+1)}>
            <label className="panel-thread">
              <span>当前线色</span>
              <i style={{ backgroundColor: current?.hex ?? pathObject.fillColor }}/>
              <Select className="input" aria-label="当前线色" value={current?.id ?? ''} disabled={selected.locked}
                onChange={event => {
                  const color = swatches.find(item => item.id === event.target.value);
                  if (color) setColor(color.hex, color.id);
                }}>
                {!current && <option value="" disabled>{pathObject.fillColor}</option>}
                {swatches.map(color => <option value={color.id} key={color.id}>{threadLabel(color)}</option>)}
              </Select>
            </label>
            <SwatchRow colors={quickColors} value={pathObject.fillColor} selectedColorId={selectedEmb?.threadColorId}
              paletteNames disabled={selected.locked} onChange={setColor}/>
          </PanelSection>}
          {selected.type === 'image' && <div className="studio-range-row">
            <span className="field-label">参考图透明度</span>
            <input type="range" min={5} max={95} step={5} value={Math.round(selected.opacity * 100)} onChange={(event) => actions.setObjectOpacity(selected.id, Number(event.target.value) / 100)} />
            <span className="muted small">{Math.round(selected.opacity * 100)}%</span>
          </div>}
          <PanelSection title="对象信息" icon="nodes"
            summary={pathObject ? '矢量路径 · '+pathObject.rings.reduce((sum, ring) => sum + ring.length, 0)+' 个节点' : '参考图（不制版）'}>
            <label className="field">
              <span className="field-label">{pathObject?.lettering ? '图层名称' : '名称'}</span>
              <input
                className="input"
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                onBlur={() => {
                  const next = nameDraft.trim();
                  if (next && next !== selected.name) actions.renameObject(selected.id, next);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') (event.currentTarget as HTMLInputElement).blur();
                }}
              />
            </label>
            {selectedEmb && <div className="studio-kv"><span>制版</span><strong>{STITCH_LABELS[selectedEmb.stitchType]} · 绣序 #{selectedEmb.sequence + 1}{selectedEmb.manuallyEdited ? ' · 手工设置' : ''}</strong></div>}
            {pathObject && (
                <div className="button-row studio-wrap-row">
                  <Button size="sm" variant="secondary" onClick={() => actions.duplicateObject(pathObject.id)}><Icon name="copy" size={14} /> 复制对象</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.openOverlay('simplify')}><Icon name="refresh" size={14} /> 简化设计…</Button>
                  <Button size="sm" variant="danger" onClick={() => actions.deleteObject(pathObject.id)}><Icon name="trash" size={14} /> 删除</Button>
                </div>
            )}
          </PanelSection>
        </>
      )}
    </div>
  );
}
