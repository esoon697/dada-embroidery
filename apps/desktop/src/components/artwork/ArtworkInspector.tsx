import { useEffect, useState } from 'react';
import { objectBounds, type PathObject } from '@aemb/core';
import { useWorkspace } from '../../state/workspace';
import { Button, NumberField, SwatchRow } from '../Controls';
import { Icon } from '../Icons';
import { formatNumber, STITCH_LABELS } from '../../lib/format';

export function PatternInspector(): JSX.Element {
  const state = useWorkspace();
  const { project, selectedId, actions } = state;
  const selected = project.design.objects.find((object) => object.id === selectedId) ?? null;
  const [nameDraft, setNameDraft] = useState(selected?.name ?? '');
  useEffect(() => {
    setNameDraft(selected?.name ?? '');
  }, [selected?.id, selected?.name]);

  const pathObject = selected?.type === 'path' ? (selected as PathObject) : null;
  const selectedEmb = selected
    ? project.embroidery.objects.find((item) => item.designObjectId === selected.id) ?? null
    : null;
  const bounds = selected ? objectBounds(selected) : null;
  const swatches = project.embroidery.threadPalette;

  return (
    <div className="studio-inspector">
      <header className="studio-inspector-head">
        <div>
          <h3 className="ellipsis" title={selected?.name}>{selected?.name || '画布概览'}</h3>
        </div>
      </header>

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
          <section className="studio-inspector-section">
            <h4>对象属性</h4>
            <label className="field">
              <span className="field-label">名称</span>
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
            <div className="studio-kv"><span>类型</span><strong>{selected.type === 'path' ? `矢量路径 · ${pathObject?.rings.reduce((sum, ring) => sum + ring.length, 0) ?? 0} 节点` : '参考图（不制版）'}</strong></div>
            {selectedEmb ? <div className="studio-kv"><span>制版</span><strong>{STITCH_LABELS[selectedEmb.stitchType]} · 绣序 #{selectedEmb.sequence + 1}{selectedEmb.manuallyEdited ? ' · 手工设置' : ''}</strong></div> : null}
            {pathObject ? (
              <div className="studio-field-block">
                <span className="field-label">对象颜色</span>
                <SwatchRow colors={swatches} value={pathObject.fillColor} selectedColorId={selectedEmb?.threadColorId} paletteNames
                  onChange={(hex, id) => selectedEmb ? actions.setObjectsThreadColor([pathObject.id], id) : actions.setFillColor(pathObject.id, hex)} />
                <code>{pathObject.fillColor}</code>
              </div>
            ) : null}
            <div className="button-row studio-chip-actions">
              <Button size="sm" variant="ghost" onClick={() => actions.toggleVisible(selected.id)}>
                <Icon name={selected.visible ? 'eye' : 'eyeOff'} size={14} /> {selected.visible ? '显示中' : '已隐藏'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => actions.toggleLocked(selected.id)}>
                <Icon name={selected.locked ? 'lock' : 'unlock'} size={14} /> {selected.locked ? '已锁定' : '未锁定'}
              </Button>
            </div>
            {selected.type === 'image' ? (
              <div className="studio-range-row">
                <span className="field-label">参考图透明度</span>
                <input type="range" min={5} max={95} step={5} value={Math.round(selected.opacity * 100)} onChange={(event) => actions.setObjectOpacity(selected.id, Number(event.target.value) / 100)} />
                <span className="muted small">{Math.round(selected.opacity * 100)}%</span>
              </div>
            ) : null}
          </section>

          {bounds && <section className="studio-inspector-section">
            <h4>位置与尺寸 · mm</h4>
            <div className="studio-geometry" key={selected.id}>
              {([
                ['x', 'X', bounds.minX], ['y', 'Y', bounds.minY],
                ['width', '宽', bounds.maxX - bounds.minX], ['height', '高', bounds.maxY - bounds.minY]
              ] as const).map(([field, label, value]) => {
                const size = field === 'width' || field === 'height';
                return <NumberField key={field} label={label} value={+value.toFixed(3)}
                  disabled={selected.locked || (size && value < 0.1)} min={size ? 0.1 : -5000} max={5000}
                  onChange={next => actions.setObjectBounds(selected.id, { [field]: next })}/>;
              })}
            </div>
            <small className="muted">修改宽或高时保持原比例</small>
          </section>}
          {pathObject ? (
            <>
              <section className="studio-inspector-section">
                <h4>变换</h4>
                <div className="button-row studio-wrap-row">
                  <Button size="sm" variant="secondary" onClick={() => actions.rotateObject(pathObject.id, -90)}><Icon name="rotateCcw" size={14} /> -90°</Button>
                  <Button size="sm" variant="secondary" onClick={() => actions.rotateObject(pathObject.id, 90)}><Icon name="rotateCw" size={14} /> +90°</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.flipObject(pathObject.id, 'horizontal')}><Icon name="flipH" size={14} /> 水平翻转</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.flipObject(pathObject.id, 'vertical')}><Icon name="flipV" size={14} /> 垂直翻转</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.centerObject(pathObject.id, 'both')}>居中</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.fitObjectToCanvas(pathObject.id)}>适合画布</Button>
                </div>
              </section>
              <section className="studio-inspector-section">
                <h4>整理</h4>
                <div className="button-row studio-wrap-row">
                  <Button size="sm" variant="secondary" onClick={() => actions.duplicateObject(pathObject.id)}><Icon name="copy" size={14} /> 复制对象</Button>
                  <Button size="sm" variant="ghost" onClick={() => actions.openOverlay('simplify')}><Icon name="refresh" size={14} /> 简化设计…</Button>
                  <Button size="sm" variant="danger" onClick={() => actions.deleteObject(pathObject.id)}><Icon name="trash" size={14} /> 删除</Button>
                </div>
              </section>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
