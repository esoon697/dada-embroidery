import type { CanvasSettings, DesignObject } from '@aemb/core';
import { boundsOf, layoutRisk, type Arrangement } from '../../application/Motif';
import { Button, NumberField } from '../Controls';
import type { ReactNode } from 'react';
import { Icon } from '../Icons';
import { GeometrySection, TransformActions } from './PanelSection';

type Props = {
  members: readonly DesignObject[];
  others: readonly DesignObject[];
  canvas: CanvasSettings;
  onChange: (patch:Arrangement)=>void;
  onDensity?: ()=>void;
  updating?: boolean;
  canvasFields?: ReactNode;
};

export function MotifPlacement({members, others, canvas, onChange, onDensity, updating, canvasFields}:Props) {
  if (!members.length) return null;
  const b = boundsOf(members);
  const {widthMm:w,heightMm:h} = canvas;
  const {outside, overlaps} = layoutRisk(members, others, w, h);
  const locked = members.some(o=>o.locked);
  const disabled = locked || !!updating;
  const fit = Math.min(1, w/b.width, h/b.height);
  const clamp = (n:number,max:number)=>Math.max(0,Math.min(n,max));
  return <section className="motif-placement" data-testid="motif-placement" aria-label="图案排版">
    <GeometrySection>
      <div className="studio-geometry">
        {(['width','height','x','y'] as const).map(key=>{
          const size = key==='width'||key==='height';
          return <NumberField key={key} displayDecimals={2} label={{width:'宽',height:'高',x:'X',y:'Y'}[key]}
            min={size ? 0.1 : -1200} max={1200} step={0.1} value={+b[key].toFixed(3)}
            disabled={disabled || (size && !b[key])} onChange={value=>onChange({[key]:value})}/>;
        })}
      </div>
      <TransformActions disabled={disabled} onCenter={()=>onChange({x:(w-b.width)/2,y:(h-b.height)/2})}
        onRotate={rotate=>onChange({rotate})}/>
      {canvasFields ? <details className="canvas-size">
        <summary>画布 {w} × {h} mm <small>修改尺寸</small></summary>{canvasFields}
      </details> : <div className="creation-kv"><small>画布 {w} × {h} mm</small><small>左上角为原点</small></div>}
    </GeometrySection>
    {locked && <small>含锁定分区，请先解锁。</small>}
    {outside && <div role="status" className="creation-warning">图案超出画布。
      <Button size="sm" disabled={disabled} onClick={()=>onChange({
        x:clamp(b.x,w-b.width*fit),y:clamp(b.y,h-b.height*fit),
        ...(fit<1 ? b.width ? {width:b.width*fit} : {height:b.height*fit} : {})
      })}>{fit<1?'缩小并移回画布':'移回画布'}</Button>
    </div>}
    {overlaps && <small role="status" className="creation-warning"><Icon name="alert" size={15}/>
      {onDensity ? '图案可能重叠' : '图案可能重叠，请检查位置或保留叠绣'}
      {onDensity && <Button size="sm" onClick={onDensity}>查看针密度</Button>}
    </small>}
  </section>;
}
