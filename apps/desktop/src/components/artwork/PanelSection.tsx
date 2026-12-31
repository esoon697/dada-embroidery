import type { ReactNode } from 'react';
import { Icon, type IconName } from '../Icons';
import { IconAction } from '../IconAction';

type SectionProps = {
  title: string;
  icon?: IconName;
  summary?: ReactNode;
  expanded?: boolean;
  children: ReactNode;
  onToggle?: (open: boolean) => void;
};

// Native details keeps fields mounted and preserves their drafts while collapsed.
export function PanelSection({ title, icon, summary, children, expanded = false, onToggle }: SectionProps) {
  return <details className="panel-section" open={expanded}
    onToggle={onToggle && (event => onToggle(event.currentTarget.open))}>
    <summary>
      {icon && <span className="section-icon"><Icon name={icon} size={18}/></span>}
      <span className="section-copy"><strong>{title}</strong>{summary && <small>{summary}</small>}</span>
      <Icon name="chevronRight" size={16}/>
    </summary>
    <div className="section-body">{children}</div>
  </details>;
}

export function GeometrySection({ children }: { children: ReactNode }) {
  return <PanelSection title="尺寸与位置" expanded icon="move"
    summary={<><Icon name="link" size={14}/>等比 · mm</>}>{children}</PanelSection>;
}

type Transforms = {
  disabled: boolean;
  onCenter: () => void;
  onRotate: (degrees: number) => void;
  path?: { flip: (axis:'horizontal'|'vertical') => void; fit: () => void };
};
export function TransformActions({ disabled, onCenter, onRotate, path }: Transforms) {
  const action = (icon: IconName, label: string, onClick: () => void) =>
    <IconAction icon={icon} size={19} label={label} disabled={disabled} onClick={onClick}>{label}</IconAction>;
  return <div className="transform-actions" role="group" aria-label={path ? '对象变换' : '图案变换'}>
    {action('target', '居中', onCenter)}
    {action('rotateCcw', '左转 90°', () => onRotate(-90))}
    {action('rotateCw', '右转 90°', () => onRotate(90))}
    {path && <>
      {action('flipH', '水平翻转', () => path.flip('horizontal'))}
      {action('flipV', '垂直翻转', () => path.flip('vertical'))}
      {action('fit', '适合画布', path.fit)}
    </>}
  </div>;
}
