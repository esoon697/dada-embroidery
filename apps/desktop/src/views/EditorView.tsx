import { useEffect, useMemo, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import {
  DEFAULT_PARAMETERS,
  FABRIC_PROFILES,
  objectBounds,
  type BooleanOperation,
  type PathObject,
  type StitchType,
  type UnderlayType,
} from '@aemb/core';
import { useWorkspace } from '../state/workspace';
import { DesignCanvas, type CanvasTool } from '../components/DesignCanvas';
import { StitchCanvas } from '../components/StitchCanvas';
import { SideDock, type DockTab } from '../components/SideDock';
import { SimplifyDialog } from '../components/SimplifyDialog';
import {
  Badge,
  Button,
  EmptyState,
  NumberField,
  Segmented,
  SelectField,
  Toggle,
} from '../components/Controls';
import { Icon } from '../components/Icons';
import { formatMm, formatNumber, threadHex } from '../lib/format';

const STITCH_LABELS: Record<StitchType, string> = {
  tatami: '榻榻米',
  satin: '缎面',
  running: '平针',
  fill: '填充',
};

const STITCH_TYPES: Array<{ value: StitchType; label: string; description: string; icon: 'grid' | 'layers' | 'nodes' | 'move' }> = [
  { value: 'tatami', label: '榻榻米', description: '平行针行填满区域', icon: 'grid' },
  { value: 'fill', label: '填充', description: '按角度扫描填充', icon: 'layers' },
  { value: 'satin', label: '缎面', description: '窄长区域来回缎纹', icon: 'nodes' },
  { value: 'running', label: '平针', description: '轮廓与细线走线', icon: 'move' },
];

const UNDERLAY_LABELS: Record<UnderlayType, string> = {
  none: '不打底',
  center: '中心线打底',
  edge: '轮廓边打底',
  zigzag: '之字形打底',
};

const LEFT_TABS: DockTab[] = [
  { id: 'layers', label: '图层', icon: 'layers', title: '图层 Layers' },
  { id: 'sequence', label: '序列', icon: 'move', title: '序列 Sequence' },
  { id: 'threads', label: '线程', icon: 'grid', title: '线程 Threads' },
];

const RIGHT_TABS: DockTab[] = [
  { id: 'properties', label: '属性', icon: 'file', title: '属性 Properties' },
  { id: 'transform', label: '变换', icon: 'move', title: '变换 Transform' },
  { id: 'stitch', label: '针法', icon: 'needle', title: '针法 Stitch' },
  { id: 'document', label: '文档', icon: 'layers', title: '文档 Document' },
  { id: 'issues', label: '问题', icon: 'alert', title: '问题 Issues' },
];

const TOOL_LABELS: Record<CanvasTool, string> = {
  select: '选择 / 移动',
  node: '节点编辑',
  rectangle: '矩形',
  ellipse: '椭圆',
  pen: '钢笔',
  curve: '曲线笔',
  direction: '针迹方向线',
};

const ALIGN_ACTIONS: Array<{ mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'; label: string }> = [
  { mode: 'left', label: '左对齐' },
  { mode: 'hcenter', label: '水平居中' },
  { mode: 'right', label: '右对齐' },
  { mode: 'top', label: '顶对齐' },
  { mode: 'vcenter', label: '垂直居中' },
  { mode: 'bottom', label: '底对齐' },
];

const BOOLEAN_ACTIONS: Array<{ op: BooleanOperation; label: string }> = [
  { op: 'unite', label: '联合' },
  { op: 'subtract', label: '相减' },
  { op: 'intersect', label: '相交' },
  { op: 'exclude', label: '排除' },
];

type ViewMode = 'shape' | 'thread' | 'stitch';
type LeftTab = 'layers' | 'sequence' | 'threads';
type RightTab = 'properties' | 'transform' | 'stitch' | 'document' | 'issues';

type IssueRow = {
  id: string;
  severity: 'error' | 'warning' | 'info';
  title: string;
  detail: string;
  objectId?: string;
  stitchIndex?: number;
};

function threadColorFamily(hex: string): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return '其他';
  const value = Number.parseInt(clean, 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta < 0.08) return lightness > 0.72 ? '白/浅灰' : lightness < 0.25 ? '黑/深灰' : '灰色';
  let hue = 0;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  hue = (hue * 60 + 360) % 360;
  if (hue < 15 || hue >= 345) return '红色';
  if (hue < 45) return '橙/棕';
  if (hue < 70) return '黄色';
  if (hue < 165) return '绿色';
  if (hue < 200) return '青色';
  if (hue < 255) return '蓝色';
  if (hue < 290) return '紫色';
  return '粉色';
}

function Section({
  title,
  subtitle,
  actions,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <section className="inspector-section">
      <header className="inspector-head">
        <div>
          <h3>{title}</h3>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        {actions ? <div className="inspector-actions">{actions}</div> : null}
      </header>
      <div className="inspector-body">{children}</div>
    </section>
  );
}

export function EditorView(): JSX.Element {
  const state = useWorkspace();
  const { project, selectedId, selectedIds, busy, quality } = state;
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<CanvasTool>('select');
  const nodeEdit = tool === 'node';
  const [showGrid, setShowGrid] = useState(true);
  const [cornerRadius, setCornerRadius] = useState(1);
  const [simplifyTolerance, setSimplifyTolerance] = useState(0.2);
  const [showUnderlay, setShowUnderlay] = useState(true);
  const [connectionStart, setConnectionStart] = useState({ x: 0, y: 0 });
  const [connectionEnd, setConnectionEnd] = useState({ x: 0, y: 0 });
  const [viewMode, setViewMode] = useState<ViewMode>('shape');
  const [leftTab, setLeftTab] = useState<LeftTab>('layers');
  const [rightTab, setRightTab] = useState<RightTab>('properties');
  const [layerQuery, setLayerQuery] = useState('');
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [draggingLayerId, setDraggingLayerId] = useState<string | null>(null);
  const [draggingSeqId, setDraggingSeqId] = useState<string | null>(null);
  const [mergeFrom, setMergeFrom] = useState('');
  const [mergeTo, setMergeTo] = useState('');
  const [groupThreads, setGroupThreads] = useState(true);
  const [simplifyOpen, setSimplifyOpen] = useState(false);

  const objects = useMemo(
    () => [...project.design.objects].sort((a, b) => b.zOrder - a.zOrder),
    [project.design.objects],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const filteredObjects = useMemo(() => {
    const query = layerQuery.trim().toLowerCase();
    if (!query) return objects;
    return objects.filter((object) => {
      const emb = project.embroidery.objects.find((item) => item.designObjectId === object.id);
      const stitchLabel = emb ? STITCH_LABELS[emb.stitchType] : '';
      return (
        object.name.toLowerCase().includes(query) ||
        object.id.toLowerCase().includes(query) ||
        object.type.toLowerCase().includes(query) ||
        stitchLabel.toLowerCase().includes(query)
      );
    });
  }, [layerQuery, objects, project.embroidery.objects]);
  const sequenceRows = useMemo(
    () =>
      [...project.embroidery.objects]
        .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id))
        .map((emb) => ({
          emb,
          design: project.design.objects.find((object) => object.id === emb.designObjectId) ?? null,
        })),
    [project.design.objects, project.embroidery.objects],
  );
  const sourceStitchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const stitch of project.stitches) {
      if (stitch.kind !== 'normal' || !stitch.sourceObjectId) continue;
      counts.set(stitch.sourceObjectId, (counts.get(stitch.sourceObjectId) ?? 0) + 1);
    }
    return counts;
  }, [project.stitches]);
  const sequenceGroups = useMemo(() => {
    const groups: Array<{ threadColorId: string; items: typeof sequenceRows }> = [];
    for (const row of sequenceRows) {
      const last = groups[groups.length - 1];
      if (last && last.threadColorId === row.emb.threadColorId) last.items.push(row);
      else groups.push({ threadColorId: row.emb.threadColorId, items: [row] });
    }
    return groups;
  }, [sequenceRows]);
  const threadUsage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const emb of project.embroidery.objects) {
      counts.set(emb.threadColorId, (counts.get(emb.threadColorId) ?? 0) + 1);
    }
    return counts;
  }, [project.embroidery.objects]);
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
  const selectedBounds = useMemo(() => (selected ? objectBounds(selected) : null), [selected]);
  const hasStitches = project.stitches.length > 0;
  const activeViewMode: ViewMode = viewMode === 'stitch' && !hasStitches ? 'shape' : viewMode;
  const directionInfo = useMemo(() => {
    if (tool !== 'direction' || !selected || selected.type !== 'path' || !embroidery) return null;
    if (embroidery.stitchType !== 'fill' && embroidery.stitchType !== 'tatami') return null;
    const bounds = objectBounds(selected);
    const center = embroidery.parameters.directionCenterMm ?? {
      x: (bounds.minX + bounds.maxX) / 2,
      y: (bounds.minY + bounds.maxY) / 2,
    };
    const lengthMm = Math.max(16, Math.min(44, Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.72));
    return { objectId: embroidery.id, angleDeg: embroidery.parameters.angleDeg, center, lengthMm };
  }, [embroidery, selected, tool]);

  const issues = useMemo<IssueRow[]>(() => {
    const rows: IssueRow[] = [];
    if (project.stitches.length === 0) {
      rows.push({
        id: 'no-stitches',
        severity: 'info',
        title: '尚未制版',
        detail: '当前设计还没有生成针迹；完成制版后可查看质量与导出。',
      });
    } else if (state.stitchStale) {
      rows.push({
        id: 'stale-stitches',
        severity: 'warning',
        title: '针迹需要重新制版',
        detail: '设计或参数在最近一次制版后发生过修改，当前针迹已过期，导出被锁定。',
      });
    }
    state.validation.forEach((issue, index) => {
      rows.push({
        id: `validation-${index}-${issue.code}-${issue.objectId ?? 'all'}`,
        severity: issue.severity === 'error' ? 'error' : 'warning',
        title: issue.code,
        detail: issue.message,
        objectId: issue.objectId,
      });
    });
    if (quality) {
      for (const check of quality.checks) {
        if (check.status !== 'fail' && check.status !== 'warn') continue;
        const severity: IssueRow['severity'] = check.status === 'fail' ? 'error' : 'warning';
        if (check.locations && check.locations.length > 0) {
          check.locations.slice(0, 4).forEach((location, index) => {
            rows.push({
              id: `${check.id}-${index}`,
              severity,
              title: check.label,
              detail: location.note ?? check.detail,
              objectId: location.objectId,
              stitchIndex: location.stitchIndex,
            });
          });
        } else {
          rows.push({
            id: check.id,
            severity,
            title: check.label,
            detail: check.detail,
          });
        }
      }
    }
    return rows;
  }, [project.stitches.length, quality, state.stitchStale, state.validation]);

  useEffect(() => {
    const handler = (event: Event): void => {
      const direction = (event as CustomEvent<'in' | 'out' | 'reset'>).detail;
      setZoom((value) => {
        if (direction === 'reset') return 1;
        return direction === 'in' ? Math.min(3, value + 0.1) : Math.max(0.25, value - 0.1);
      });
    };
    window.addEventListener('aemb:zoom', handler);
    return () => window.removeEventListener('aemb:zoom', handler);
  }, []);

  useEffect(() => {
    const handler = (event: Event): void => {
      const action = (event as CustomEvent<CanvasTool | 'toggle-node'>).detail;
      if (action === 'toggle-node') {
        setTool((value) => (value === 'node' ? 'select' : 'node'));
        setViewMode((value) => (value === 'stitch' ? 'shape' : value));
      } else if (
        action === 'select' ||
        action === 'node' ||
        action === 'rectangle' ||
        action === 'ellipse' ||
        action === 'pen' ||
        action === 'curve' ||
        action === 'direction'
      ) {
        setTool(action === 'select' ? 'select' : action);
        setViewMode((value) => (value === 'stitch' ? 'shape' : value));
      }
    };
    window.addEventListener('aemb:tool', handler);
    return () => window.removeEventListener('aemb:tool', handler);
  }, []);

  useEffect(() => {
    setConnectionStart(embroidery?.startPoint ? { ...embroidery.startPoint } : { x: 0, y: 0 });
    setConnectionEnd(embroidery?.endPoint ? { ...embroidery.endPoint } : { x: 0, y: 0 });
  }, [selectedId, embroidery?.id, embroidery?.startPoint?.x, embroidery?.startPoint?.y, embroidery?.endPoint?.x, embroidery?.endPoint?.y]);

  useEffect(() => {
    const ids = project.embroidery.threadPalette.map((thread) => thread.id);
    setMergeFrom((prev) => (ids.includes(prev) ? prev : ids[0] ?? ''));
    setMergeTo((prev) => (ids.includes(prev) && prev !== ids[0] ? prev : ids[1] ?? ids[0] ?? ''));
  }, [project.embroidery.threadPalette]);

  const selectObject = (id: string | null): void => {
    state.actions.setSelected(id);
    setNameDraft(null);
  };

  const handleObjectClick = (id: string, event: MouseEvent): void => {
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selectedIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      state.actions.selectObjects([...next]);
      setNameDraft(null);
      return;
    }
    selectObject(id);
  };

  const changeZoom = (direction: 1 | -1): void => {
    setZoom((value) => Math.min(3, Math.max(0.25, value + direction * 0.1)));
  };

  const moveLayerTo = (draggedId: string, targetId: string): void => {
    if (!draggedId || draggedId === targetId) return;
    const ids = objects.map((object) => object.id);
    const from = ids.indexOf(draggedId);
    if (from < 0) return;
    ids.splice(from, 1);
    const targetIndex = ids.indexOf(targetId);
    ids.splice(targetIndex < 0 ? ids.length : targetIndex, 0, draggedId);
    state.actions.setLayerOrder(ids);
  };

  const moveSequenceTo = (draggedId: string, targetId: string): void => {
    if (!draggedId || draggedId === targetId) return;
    const ids = sequenceRows.map((row) => row.emb.id);
    const from = ids.indexOf(draggedId);
    if (from < 0) return;
    ids.splice(from, 1);
    const targetIndex = ids.indexOf(targetId);
    ids.splice(targetIndex < 0 ? ids.length : targetIndex, 0, draggedId);
    state.actions.setEmbroideryOrder(ids);
  };

  const moveColorGroup = (groupIndex: number, direction: -1 | 1): void => {
    const groups = sequenceGroups.map((group) => group.items.map((row) => row.emb.id));
    const swapWith = groupIndex + direction;
    if (swapWith < 0 || swapWith >= groups.length) return;
    const current = groups[groupIndex];
    const other = groups[swapWith];
    if (!current || !other) return;
    groups[groupIndex] = other;
    groups[swapWith] = current;
    state.actions.setEmbroideryOrder(groups.flat());
  };

  const selectThreadObjects = (threadId: string): void => {
    const ids = project.embroidery.objects
      .filter((item) => item.threadColorId === threadId)
      .map((item) => item.designObjectId);
    if (ids.length === 0) {
      state.actions.notify('info', `「${threadName(threadId)}」当前没有被任何刺绣对象使用。`);
      return;
    }
    state.actions.selectObjects(ids);
    setRightTab('properties');
    state.actions.notify('info', `已选中「${threadName(threadId)}」关联的 ${ids.length} 个对象。`);
  };

  const focusIssue = (issue: IssueRow): void => {
    if (issue.objectId) {
      state.actions.selectObjects([issue.objectId]);
      setRightTab('properties');
      if (issue.stitchIndex !== undefined && hasStitches) {
        setViewMode('stitch');
        state.actions.notify('info', `已定位到对象「${project.design.objects.find((item) => item.id === issue.objectId)?.name ?? issue.objectId}」及针迹 #${issue.stitchIndex}。`);
      } else {
        state.actions.notify('info', `已定位到对象「${project.design.objects.find((item) => item.id === issue.objectId)?.name ?? issue.objectId}」。`);
      }
      return;
    }
    if (issue.stitchIndex !== undefined && hasStitches) {
      setViewMode('stitch');
      state.actions.notify('info', `问题位于针迹 #${issue.stitchIndex}，已切换到针迹视图。`);
      return;
    }
    state.actions.notify('info', '该问题为整体性检查，没有可定位的单个对象。');
  };

  const pickReferenceImage = async (): Promise<void> => {
    try {
      const source = await window.aemb.design.pickImageSource();
      if (!source) return;
      state.actions.addReferenceImage(source);
    } catch (error) {
      state.actions.notify('error', `导入参考图失败：${(error as Error).message}`);
    }
  };

  const dropLayer = (event: DragEvent, targetId: string): void => {
    event.preventDefault();
    const dragged = event.dataTransfer.getData('text/plain') || draggingLayerId || '';
    setDraggingLayerId(null);
    moveLayerTo(dragged, targetId);
  };

  const dropSequence = (event: DragEvent, targetId: string): void => {
    event.preventDefault();
    const dragged = event.dataTransfer.getData('text/plain') || draggingSeqId || '';
    setDraggingSeqId(null);
    moveSequenceTo(dragged, targetId);
  };

  const renderLayers = (): JSX.Element => (
    <Section
      title="图层"
      subtitle="画面叠放顺序（z-order），独立于刺绣序列；Ctrl/Cmd 点击可多选"
      actions={
        <div className="button-row">
          <Button size="sm" variant="ghost" onClick={() => void pickReferenceImage()} title="导入不会进入针迹的参考图">
            <Icon name="image" size={13} /> 参考图
          </Button>
          <Button size="sm" variant="ghost" onClick={() => state.actions.applySuggestedTypes()}>
            <Icon name="needle" /> 匹配针法
          </Button>
        </div>
      }
    >
      <div className="layer-search">
        <Icon name="search" size={14} />
        <input
          className="input"
          value={layerQuery}
          onChange={(event) => setLayerQuery(event.target.value)}
          placeholder="搜索名称、ID、类型或针法…"
          aria-label="搜索图层"
        />
      </div>
      {objects.length === 0 ? (
        <EmptyState
          title="没有可编辑对象"
          description="先去设计页生成或导入图案。"
          action={<Button variant="secondary" onClick={() => state.actions.setView('design')}>去设计</Button>}
        />
      ) : filteredObjects.length === 0 ? (
        <EmptyState title="没有匹配的图层" description="换一个关键词试试。" />
      ) : (
        <ul className="layer-list">
          {filteredObjects.map((object) => {
            const emb = project.embroidery.objects.find((item) => item.designObjectId === object.id);
            const active = selectedSet.has(object.id);
            return (
              <li
                key={object.id}
                className={['layer-row', active ? 'is-active' : '', draggingLayerId === object.id ? 'is-dragging' : ''].filter(Boolean).join(' ')}
                draggable
                onDragStart={(event) => {
                  setDraggingLayerId(object.id);
                  event.dataTransfer.setData('text/plain', object.id);
                  event.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => setDraggingLayerId(null)}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => dropLayer(event, object.id)}
              >
                <span className="layer-grip" title="拖动调整图层顺序"><Icon name="move" size={12} /></span>
                <button
                  type="button"
                  className="layer-main"
                  title="单击选择；Ctrl/Cmd 多选；双击重命名"
                  onClick={(event) => handleObjectClick(object.id, event)}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    const name = window.prompt('重命名对象', object.name);
                    if (name !== null) state.actions.renameObject(object.id, name);
                  }}
                >
                  <span
                    className="object-dot"
                    style={{ background: object.type === 'path' ? object.fillColor : '#7cc4ff' }}
                  />
                  <span className="layer-name">
                    {object.name}
                    <small>
                      {emb
                        ? `${STITCH_LABELS[emb.stitchType]} · ${threadName(emb.threadColorId)}`
                        : object.type === 'image'
                          ? '参考图（不制版）'
                          : '未映射针法'}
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
                    title="上移图层"
                    onClick={() => state.actions.reorderObject(object.id, 1)}
                  >
                    <Icon name="chevronUp" size={14} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="下移图层"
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
      {selectedIds.length > 1 ? (
        <div className="batch-bar">
          <span>已多选 {selectedIds.length} 个对象</span>
          <div className="button-row">
            <Button size="sm" variant="danger" onClick={() => state.actions.deleteObjects(selectedIds)}>
              <Icon name="trash" size={13} /> 批量删除
            </Button>
            <Button size="sm" variant="ghost" onClick={() => state.actions.selectObjects([])}>
              清除选择
            </Button>
          </div>
        </div>
      ) : null}
      <div className="dock-footer-row">
        <Button variant="ghost" size="sm" onClick={() => state.actions.undo()} disabled={state.past.length === 0}>
          <Icon name="undo" /> 撤销
        </Button>
        <Button variant="ghost" size="sm" onClick={() => state.actions.redo()} disabled={state.future.length === 0}>
          <Icon name="redo" /> 重做
        </Button>
        <span className="muted small">历史 {state.past.length} 步</span>
      </div>
    </Section>
  );

  const renderSequence = (): JSX.Element => (
    <Section
      title="刺绣序列"
      subtitle="实际执行顺序，按连续线程颜色分组；拖拽对象或移动颜色块"
      actions={
        <Button size="sm" variant="ghost" onClick={() => state.actions.autoSortSequence()}>
          <Icon name="refresh" size={13} /> 自动排序
        </Button>
      }
    >
      {sequenceGroups.length === 0 ? (
        <EmptyState title="没有刺绣序列" description="导入设计后会自动生成对象→针法映射。" />
      ) : (
        <>
          <div className="sequence-event-bar">
            <span>换色 {formatNumber(project.colorBlocks.length > 1 ? project.colorBlocks.length - 1 : 0)}</span>
            <span>剪线 {formatNumber(project.stitches.filter((stitch) => stitch.kind === 'trim').length)}</span>
            <span>停机 {formatNumber(project.stitches.filter((stitch) => stitch.kind === 'stop').length)}</span>
          </div>
          <div className="sequence-groups">
            {sequenceGroups.map((group, groupIndex) => {
              const totalStitches = group.items.reduce(
                (sum, row) => sum + (row.design ? sourceStitchCounts.get(row.design.id) ?? 0 : 0),
                0,
              );
              return (
                <div key={`${group.threadColorId}-${groupIndex}`} className="sequence-group">
                  <div className="sequence-group-head">
                    <span
                      className="swatch-dot"
                      style={{ background: threadHex(project.embroidery.threadPalette, group.threadColorId) }}
                    />
                    <strong className="ellipsis">{threadName(group.threadColorId)}</strong>
                    <span className="muted small">{group.items.length} 对象 · {formatNumber(totalStitches)} 针</span>
                    <div className="layer-tools">
                      <button
                        type="button"
                        className="icon-btn"
                        title="颜色块提前"
                        disabled={groupIndex === 0}
                        onClick={() => moveColorGroup(groupIndex, -1)}
                      >
                        <Icon name="chevronUp" size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="颜色块延后"
                        disabled={groupIndex === sequenceGroups.length - 1}
                        onClick={() => moveColorGroup(groupIndex, 1)}
                      >
                        <Icon name="chevronDown" size={13} />
                      </button>
                    </div>
                  </div>
                  <ul className="sequence-list">
                    {group.items.map(({ emb, design }, indexInGroup) => {
                      const active = design ? selectedSet.has(design.id) : false;
                      const normalStitches = design ? sourceStitchCounts.get(design.id) ?? 0 : 0;
                      return (
                        <li
                          key={emb.id}
                          className={['sequence-item', active ? 'is-active' : '', draggingSeqId === emb.id ? 'is-dragging' : ''].filter(Boolean).join(' ')}
                          draggable
                          onDragStart={(event) => {
                            setDraggingSeqId(emb.id);
                            event.dataTransfer.setData('text/plain', emb.id);
                            event.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragEnd={() => setDraggingSeqId(null)}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) => dropSequence(event, emb.id)}
                        >
                          <span className="layer-grip" title="拖动调整刺绣顺序"><Icon name="move" size={12} /></span>
                          <button
                            type="button"
                            className="sequence-main"
                            onClick={(event) => design && handleObjectClick(design.id, event)}
                          >
                            <span className="sequence-index">{emb.sequence + 1}</span>
                            <span className="sequence-copy">
                              <strong className="ellipsis">{design?.name ?? '缺失的设计对象'}</strong>
                              <small>{STITCH_LABELS[emb.stitchType]} · {formatNumber(normalStitches)} 针</small>
                            </span>
                          </button>
                          <div className="layer-tools">
                            <button
                              type="button"
                              className="icon-btn"
                              title="针序提前"
                              disabled={emb.sequence === 0}
                              onClick={() => state.actions.reorderSequence(emb.id, -1)}
                            >
                              <Icon name="chevronUp" size={14} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title="针序延后"
                              disabled={emb.sequence >= sequenceRows.length - 1}
                              onClick={() => state.actions.reorderSequence(emb.id, 1)}
                            >
                              <Icon name="chevronDown" size={14} />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="muted small">自动排序会保留重叠对象的 z-order 叠放先后约束，并尽量让同色对象连续；不改变图层 z-order。</p>
        </>
      )}
    </Section>
  );

  const renderThreads = (): JSX.Element => {
    const renderThreadRow = (thread: (typeof project.embroidery.threadPalette)[number]): JSX.Element => {
      const used = threadUsage.get(thread.id) ?? 0;
      const linkedIds = project.embroidery.objects
        .filter((item) => item.threadColorId === thread.id)
        .map((item) => item.designObjectId);
      const active = linkedIds.length > 0 && linkedIds.every((id) => selectedSet.has(id));
      return (
        <div
          key={thread.id}
          className={active ? 'thread-row is-active' : 'thread-row'}
          onClick={() => selectThreadObjects(thread.id)}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement;
            if (target.closest('input, select, textarea, button')) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              selectThreadObjects(thread.id);
            }
          }}
        >
          <input
            className="color-input thread-color-input"
            type="color"
            value={thread.hex}
            title="修改线程颜色（同步所有关联对象）"
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => state.actions.updateThread(thread.id, { hex: event.target.value })}
          />
          <div className="thread-copy">
            <input
              key={`${thread.id}-${thread.name}`}
              className="input thread-name-input"
              defaultValue={thread.name}
              aria-label={`线程名称 ${thread.name}`}
              onClick={(event) => event.stopPropagation()}
              onBlur={(event) => {
                const value = event.target.value.trim();
                if (value && value !== thread.name) state.actions.updateThread(thread.id, { name: value });
              }}
            />
            <small>{thread.hex} · {used} 个对象使用 · 点击选中</small>
          </div>
          {used > 0 ? <Badge tone={active ? 'ok' : 'neutral'}>{used}</Badge> : null}
        </div>
      );
    };
    const grouped = new Map<string, typeof project.embroidery.threadPalette>();
    if (groupThreads) {
      for (const thread of project.embroidery.threadPalette) {
        const family = threadColorFamily(thread.hex);
        const list = grouped.get(family);
        if (list) list.push(thread);
        else grouped.set(family, [thread]);
      }
    }
    return (
    <Section
      title="线程 Threads"
      subtitle="点击线程选中全部关联对象；改色/改名同步到所有使用该线程的对象"
      actions={
        <Button
          size="sm"
          variant={groupThreads ? 'secondary' : 'ghost'}
          onClick={() => setGroupThreads((value) => !value)}
          title="按色系分组显示线程"
        >
          <Icon name="grid" size={13} /> {groupThreads ? '已按色系分组' : '按色系分组'}
        </Button>
      }
    >
      {groupThreads ? (
        <div className="thread-groups">
          {[...grouped.entries()].map(([family, threads]) => (
            <div key={family} className="thread-group">
              <div className="thread-group-title">{family} <span>{threads.length}</span></div>
              <div className="thread-list">{threads.map(renderThreadRow)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="thread-list">{project.embroidery.threadPalette.map(renderThreadRow)}</div>
      )}
      <div className="thread-merge">
        <span className="field-label">合并线程（对象改绑到目标线程，源线程移除）</span>
        <div className="thread-merge-row">
          <select className="input select" value={mergeFrom} onChange={(event) => setMergeFrom(event.target.value)}>
            {project.embroidery.threadPalette.map((thread) => (
              <option key={thread.id} value={thread.id}>{thread.name}</option>
            ))}
          </select>
          <span className="muted">→</span>
          <select className="input select" value={mergeTo} onChange={(event) => setMergeTo(event.target.value)}>
            {project.embroidery.threadPalette.map((thread) => (
              <option key={thread.id} value={thread.id}>{thread.name}</option>
            ))}
          </select>
          <Button
            size="sm"
            variant="secondary"
            disabled={!mergeFrom || !mergeTo || mergeFrom === mergeTo}
            onClick={() => state.actions.mergeThreads(mergeFrom, mergeTo)}
          >
            合并
          </Button>
        </div>
      </div>
    </Section>
    );
  };

  const renderProperties = (): JSX.Element => {
    if (selectedIds.length > 1) {
      const names = selectedIds
        .map((id) => project.design.objects.find((object) => object.id === id)?.name)
        .filter((name): name is string => Boolean(name));
      return (
        <Section title="多选属性" subtitle={`已选中 ${selectedIds.length} 个对象`}>
          <div className="stack">
            <ul className="selected-chip-list">
              {names.slice(0, 12).map((name, index) => (
                <li key={`${name}-${index}`}>{name}</li>
              ))}
            </ul>
            {names.length > 12 ? <p className="muted small">… 以及另外 {names.length - 12} 个对象</p> : null}
            <div className="vector-tools-group">
              <span className="field-label">对齐（以所选对象整体包围盒为基准）</span>
              <div className="transform-actions">
                {ALIGN_ACTIONS.map((action) => (
                  <Button
                    key={action.mode}
                    size="sm"
                    variant="ghost"
                    onClick={() => state.actions.alignObjects(selectedIds, action.mode)}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="vector-tools-group">
              <span className="field-label">分布（至少 3 个对象，等间距）</span>
              <div className="button-row">
                <Button size="sm" variant="ghost" onClick={() => state.actions.distributeObjects(selectedIds, 'horizontal')}>
                  水平分布
                </Button>
                <Button size="sm" variant="ghost" onClick={() => state.actions.distributeObjects(selectedIds, 'vertical')}>
                  垂直分布
                </Button>
              </div>
            </div>
            <div className="vector-tools-group">
              <span className="field-label">布尔操作（至少 2 个矢量路径；相减以最顶层对象为底）</span>
              <div className="transform-actions">
                {BOOLEAN_ACTIONS.map((action) => (
                  <Button
                    key={action.op}
                    size="sm"
                    variant="ghost"
                    onClick={() => state.actions.booleanObjects(selectedIds, action.op)}
                  >
                    <Icon name="boolean" size={14} /> {action.label}
                  </Button>
                ))}
              </div>
            </div>
            <select
              className="input select"
              value=""
              aria-label="批量修改绣线颜色"
              onChange={(event) => {
                if (event.target.value) state.actions.setObjectsThreadColor(selectedIds, event.target.value);
              }}
            >
              <option value="">批量修改绣线颜色…</option>
              {project.embroidery.threadPalette.map((thread) => (
                <option key={thread.id} value={thread.id}>{thread.name} · {thread.hex}</option>
              ))}
            </select>
            <div className="button-row">
              <Button size="sm" variant="secondary" onClick={() => state.actions.pasteObjectStyle(selectedIds)}>
                <Icon name="eyedropper" size={14} /> 应用已吸取样式
              </Button>
              <Button size="sm" variant="danger" onClick={() => state.actions.deleteObjects(selectedIds)}>
                <Icon name="trash" size={14} /> 批量删除
              </Button>
              <Button size="sm" variant="ghost" onClick={() => state.actions.selectObjects([])}>清除选择</Button>
            </div>
            <p className="muted small">对象分组/解组与曲线手柄编辑需要扩展数据模型，未在本轮实现。</p>
          </div>
        </Section>
      );
    }
    if (!selected) {
      return (
        <Section title="对象属性">
          <EmptyState title="没有选中对象" description="在画布或图层列表中点击一个对象；也可在线程页点击线程选中关联对象。" />
        </Section>
      );
    }
    return (
      <Section title="对象属性" subtitle={`${selected.type === 'path' ? '矢量路径' : '位图参考'} · z=${selected.zOrder}`}>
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
          <div className="button-row">
            <Button size="sm" variant="ghost" onClick={() => state.actions.toggleLocked(selected.id)}>
              <Icon name={selected.locked ? 'lock' : 'unlock'} size={14} /> {selected.locked ? '已锁定' : '锁定'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => state.actions.toggleVisible(selected.id)}>
              <Icon name={selected.visible ? 'eye' : 'eyeOff'} size={14} /> {selected.visible ? '显示中' : '已隐藏'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => state.actions.duplicateObject(selected.id)}>
              <Icon name="copy" size={14} /> 复制
            </Button>
            <Button size="sm" variant="danger" onClick={() => state.actions.deleteObject(selected.id)}>
              <Icon name="trash" size={14} /> 删除
            </Button>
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
              <div className="vector-tools-group">
                <span className="field-label">基础矢量编辑（作用于当前路径全部轮廓）</span>
                <div className="path-tool-grid">
                  <NumberField
                    label="圆角"
                    value={cornerRadius}
                    min={0.1}
                    max={20}
                    step={0.1}
                    unit="mm"
                    onChange={setCornerRadius}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => state.actions.roundObjectCorners(selected.id, cornerRadius)}
                  >
                    <Icon name="round" size={14} /> 应用圆角
                  </Button>
                  <NumberField
                    label="简化"
                    value={simplifyTolerance}
                    min={0.01}
                    max={5}
                    step={0.05}
                    unit="mm"
                    onChange={setSimplifyTolerance}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => state.actions.simplifyObjectPath(selected.id, simplifyTolerance)}
                  >
                    <Icon name="nodes" size={14} /> 简化路径
                  </Button>
                </div>
              </div>
              <div className="button-row">
                <Button size="sm" variant="ghost" onClick={() => state.actions.copyObjectStyle(selected.id)}>
                  <Icon name="eyedropper" size={14} /> 吸取颜色与针法样式
                </Button>
                <Button size="sm" variant="ghost" onClick={() => state.actions.pasteObjectStyle([selected.id])}>
                  应用到当前对象
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="muted small">图像对象仅用于参考，不会被制版；参考图不进入针迹。</p>
              <NumberField
                label="参考图透明度"
                value={selected.opacity}
                min={0.05}
                max={1}
                step={0.05}
                onChange={(value) => state.actions.setObjectOpacity(selected.id, value)}
              />
            </>
          )}
          {embroidery ? (
            <SelectField<string>
              label="绣线颜色"
              value={embroidery.threadColorId}
              options={project.embroidery.threadPalette.map((thread) => ({
                value: thread.id,
                label: `${thread.name} · ${thread.hex}`,
              }))}
              onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { threadColorId: value })}
            />
          ) : null}
        </div>
      </Section>
    );
  };

  const renderTransform = (): JSX.Element => {
    if (!selected || !selectedBounds) {
      return (
        <Section title="变换 Transform">
          <EmptyState title="请先选择一个对象" description="变换面板一次处理一个对象的坐标、尺寸、旋转和翻转。" />
        </Section>
      );
    }
    return (
      <Section title="变换 Transform" subtitle="坐标与尺寸基于对象包围盒（mm）；改宽/高会等比缩放">
        <div className="stack">
          <div className="transform-grid">
            <NumberField
              label="X"
              value={selectedBounds.minX}
              min={-1000}
              max={2000}
              step={0.5}
              unit="mm"
              onChange={(value) => state.actions.setObjectBounds(selected.id, { x: value })}
            />
            <NumberField
              label="Y"
              value={selectedBounds.minY}
              min={-1000}
              max={2000}
              step={0.5}
              unit="mm"
              onChange={(value) => state.actions.setObjectBounds(selected.id, { y: value })}
            />
            <NumberField
              label="宽"
              value={selectedBounds.maxX - selectedBounds.minX}
              min={0.5}
              max={2000}
              step={0.5}
              unit="mm"
              onChange={(value) => state.actions.setObjectBounds(selected.id, { width: value })}
            />
            <NumberField
              label="高"
              value={selectedBounds.maxY - selectedBounds.minY}
              min={0.5}
              max={2000}
              step={0.5}
              unit="mm"
              onChange={(value) => state.actions.setObjectBounds(selected.id, { height: value })}
            />
          </div>
          <div className="transform-actions">
            <Button size="sm" variant="ghost" onClick={() => state.actions.centerObject(selected.id, 'horizontal')}>
              <Icon name="target" size={14} /> 水平居中
            </Button>
            <Button size="sm" variant="ghost" onClick={() => state.actions.centerObject(selected.id, 'vertical')}>
              <Icon name="target" size={14} /> 垂直居中
            </Button>
            <Button size="sm" variant="ghost" onClick={() => state.actions.centerObject(selected.id, 'both')}>
              <Icon name="target" size={14} /> 居中到画布
            </Button>
            <Button size="sm" variant="ghost" onClick={() => state.actions.fitObjectToCanvas(selected.id)}>
              <Icon name="fit" size={14} /> 适合画布
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selected.type !== 'path'}
              onClick={() => state.actions.rotateObject(selected.id, -90)}
            >
              <Icon name="rotateCcw" size={14} /> 逆时针 90°
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selected.type !== 'path'}
              onClick={() => state.actions.rotateObject(selected.id, 90)}
            >
              <Icon name="rotateCw" size={14} /> 顺时针 90°
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selected.type !== 'path'}
              onClick={() => state.actions.flipObject(selected.id, 'horizontal')}
            >
              <Icon name="flipH" size={14} /> 水平翻转
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selected.type !== 'path'}
              onClick={() => state.actions.flipObject(selected.id, 'vertical')}
            >
              <Icon name="flipV" size={14} /> 垂直翻转
            </Button>
          </div>
          <p className="muted small">对齐/分布到多选对象属于第二轮基础矢量编辑范围；本轮支持单对象对齐到画布。</p>
        </div>
      </Section>
    );
  };

  const renderStitch = (): JSX.Element => {
    if (!embroidery) {
      return (
        <Section title="针法 Stitch">
          <EmptyState title="该对象尚未映射针法" description="点击图层面板的「匹配针法」或重新导入后可编辑参数。" />
        </Section>
      );
    }
    return (
      <Section
        title="针法 Stitch"
        subtitle={`刺绣顺序 #${embroidery.sequence + 1} · ${embroidery.status === 'stale' ? '参数已修改，需重新制版' : state.stitchStale ? '针迹待更新' : '已同步'}`}
        actions={
          <Badge tone={embroidery.status === 'stale' || state.stitchStale ? 'warn' : 'ok'}>
            {embroidery.status === 'stale' ? 'stale' : state.stitchStale ? '待重制' : 'ready'}
          </Badge>
        }
      >
        <div className="stack">
          <div className="sequence-row">
            <span className="field-label">刺绣针序（独立于图层 z-order）</span>
            <div className="button-row">
              <Button
                size="sm"
                variant="ghost"
                disabled={embroidery.sequence <= 0}
                onClick={() => state.actions.reorderSequence(embroidery.id, -1)}
              >
                <Icon name="chevronUp" size={14} /> 提前
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={embroidery.sequence >= project.embroidery.objects.length - 1}
                onClick={() => state.actions.reorderSequence(embroidery.id, 1)}
              >
                <Icon name="chevronDown" size={14} /> 延后
              </Button>
              <span className="muted small">当前 #{embroidery.sequence + 1} / {project.embroidery.objects.length}</span>
            </div>
          </div>
          <div className="field-label">针法类型</div>
          <div className="stitch-type-grid" role="radiogroup" aria-label="针法类型">
            {STITCH_TYPES.map((type) => (
              <button
                key={type.value}
                type="button"
                role="radio"
                aria-checked={embroidery.stitchType === type.value}
                className={embroidery.stitchType === type.value ? 'stitch-type-card is-active' : 'stitch-type-card'}
                onClick={() => state.actions.updateEmbroidery(embroidery.id, { stitchType: type.value })}
              >
                <span className="stitch-type-icon"><Icon name={type.icon} size={17} /></span>
                <span>
                  <strong>{type.label}</strong>
                  <small>{type.description}</small>
                </span>
              </button>
            ))}
          </div>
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
            <span className="muted">最大针长 {formatMm(embroidery.parameters.maxStitchLengthMm)}</span>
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
          <div className="angle-quick-row">
            <span className="field-label">填充角度</span>
            <div className="chip-row">
              {[0, 45, 90, 135].map((angle) => (
                <button
                  key={angle}
                  type="button"
                  className={Math.round(embroidery.parameters.angleDeg) % 180 === angle ? 'chip is-active' : 'chip'}
                  onClick={() => state.actions.updateEmbroidery(embroidery.id, { angleDeg: angle })}
                >
                  {angle}°
                </button>
              ))}
            </div>
          </div>
          <NumberField
            label="填充角度（自定义）"
            value={embroidery.parameters.angleDeg}
            min={0}
            max={180}
            step={5}
            unit="°"
            onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { angleDeg: value })}
          />
          {embroidery.stitchType === 'fill' || embroidery.stitchType === 'tatami' ? (
            <div className="button-row">
              <Button
                size="sm"
                variant={tool === 'direction' ? 'secondary' : 'ghost'}
                onClick={() => {
                  setTool('direction');
                  if (activeViewMode === 'stitch') setViewMode('shape');
                }}
              >
                <Icon name="direction" size={14} /> {tool === 'direction' ? '方向线工具已启用' : '在画布编辑方向线'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!embroidery.parameters.directionCenterMm}
                onClick={() => state.actions.setFillDirection(embroidery.id, embroidery.parameters.angleDeg, null)}
                title="将方向线移回对象中心（恢复自动方向相位）"
              >
                重置方向线
              </Button>
            </div>
          ) : (
            <p className="muted small">方向线工具当前作用于填充/榻榻米对象。</p>
          )}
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
          <NumberField
            label="缎面针距"
            value={embroidery.parameters.satinSpacingMm}
            min={0.25}
            max={1.2}
            step={0.05}
            unit="mm"
            disabled={embroidery.stitchType !== 'satin'}
            onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { satinSpacingMm: value })}
          />
          <NumberField
            label="缎面 Lean"
            value={embroidery.parameters.satinLeanDeg ?? 0}
            min={-45}
            max={45}
            step={5}
            unit="°"
            disabled={embroidery.stitchType !== 'satin'}
            onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { satinLeanDeg: value })}
          />
          <NumberField
            label="平针针长"
            value={embroidery.parameters.runningStitchLengthMm}
            min={0.8}
            max={6}
            step={0.1}
            unit="mm"
            disabled={embroidery.stitchType !== 'running'}
            onChange={(value) => state.actions.updateEmbroidery(embroidery.id, { runningStitchLengthMm: value })}
          />
          <div className="vector-tools-group">
            <span className="field-label">起点 / 终点连接与剪线、停机（真实写入制版事件）</span>
            <div className="transform-grid">
              <NumberField
                label="起点 X"
                value={connectionStart.x}
                min={-100}
                max={1000}
                step={0.5}
                unit="mm"
                onChange={(value) => setConnectionStart((prev) => ({ ...prev, x: value }))}
              />
              <NumberField
                label="起点 Y"
                value={connectionStart.y}
                min={-100}
                max={1000}
                step={0.5}
                unit="mm"
                onChange={(value) => setConnectionStart((prev) => ({ ...prev, y: value }))}
              />
              <NumberField
                label="终点 X"
                value={connectionEnd.x}
                min={-100}
                max={1000}
                step={0.5}
                unit="mm"
                onChange={(value) => setConnectionEnd((prev) => ({ ...prev, x: value }))}
              />
              <NumberField
                label="终点 Y"
                value={connectionEnd.y}
                min={-100}
                max={1000}
                step={0.5}
                unit="mm"
                onChange={(value) => setConnectionEnd((prev) => ({ ...prev, y: value }))}
              />
            </div>
            <div className="button-row">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => state.actions.setEmbroideryConnection(embroidery.id, { startPoint: connectionStart })}
              >
                写入入针连接点
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => state.actions.setEmbroideryConnection(embroidery.id, { endPoint: connectionEnd })}
              >
                写入出针连接点
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!embroidery.startPoint && !embroidery.endPoint}
                onClick={() => state.actions.setEmbroideryConnection(embroidery.id, { startPoint: null, endPoint: null })}
              >
                清除起终点
              </Button>
            </div>
            <Toggle
              checked={embroidery.trimBefore !== false}
              onChange={(value) => state.actions.setEmbroideryConnection(embroidery.id, { trimBefore: value })}
              label="同色入针前剪线"
            />
            <Toggle
              checked={Boolean(embroidery.trimAfter)}
              onChange={(value) => state.actions.setEmbroideryConnection(embroidery.id, { trimAfter: value })}
              label="出针后剪线"
            />
            <Toggle
              checked={Boolean(embroidery.stopAfter)}
              onChange={(value) => state.actions.setEmbroideryConnection(embroidery.id, { stopAfter: value })}
              label="出针后停机"
            />
            <p className="muted small">起终点作为对象间的连接锚点写入跳针路径，不改变轮廓内部的填充排序；换线时始终剪线。</p>
          </div>
          <div className="button-row">
            <Button size="sm" variant="ghost" onClick={() => state.actions.resetEmbroideryParameters(embroidery.id)}>
              <Icon name="refresh" size={14} /> 恢复默认参数
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void state.actions.digitize().then(() => setViewMode('stitch'))}
              disabled={busy !== null || objects.length === 0}
              title="重新制版并切到针迹预览"
            >
              <Icon name="needle" size={14} /> 应用并预览
            </Button>
          </div>
          <div className="hint-block">
            <Icon name="info" />
            <p>之字形打底、缎面 Lean、单条方向线（角度 + 相位），以及起终点/剪线/停机设置均已接入真实制版引擎。缎面轨道/横档直接编辑、多条方向线和额外针法类型尚未实现。</p>
          </div>
        </div>
      </Section>
    );
  };

  const renderDocument = (): JSX.Element => {
    const fabricId = project.embroidery.fabric?.id ?? FABRIC_PROFILES[0]!.id;
    return (
      <Section title="文档 Document" subtitle="绣框/画布尺寸、面料预设、单位与默认参数">
        <div className="stack">
          <div className="transform-grid">
            <NumberField
              label="画布宽"
              value={project.design.canvas.widthMm}
              min={20}
              max={600}
              step={5}
              unit="mm"
              onChange={(value) => state.actions.setCanvasSize(value, project.design.canvas.heightMm)}
            />
            <NumberField
              label="画布高"
              value={project.design.canvas.heightMm}
              min={20}
              max={600}
              step={5}
              unit="mm"
              onChange={(value) => state.actions.setCanvasSize(project.design.canvas.widthMm, value)}
            />
          </div>
          <SelectField<string>
            label="面料预设"
            value={fabricId}
            options={FABRIC_PROFILES.map((profile) => ({
              value: profile.id,
              label: profile.name,
            }))}
            onChange={(value) => state.actions.setFabricProfile(value)}
            hint="面料仅作为参数建议与制版指纹的一部分，不保证试绣结果。"
          />
          <div className="kv"><span>产品单位</span><strong>毫米（mm）</strong></div>
          <div className="kv"><span>JSON 默认参数</span><strong>{DEFAULT_PARAMETERS.densityMm} mm / {DEFAULT_PARAMETERS.angleDeg}°</strong></div>
          <div className="kv"><span>当前引擎</span><strong>{state.appInfo?.engine.displayName ?? 'builtin-digitizer'} {state.appInfo?.engine.version ?? ''}</strong></div>
          <div className="kv"><span>机器配置</span><strong className="muted">未配置（后续轮次）</strong></div>
          <div className="kv"><span>项目文件</span><strong className="ellipsis">{state.filePath ?? '尚未保存'}</strong></div>
          <div className="hint-block">
            <Icon name="info" />
            <p>改画布尺寸或面料会标记针迹过期并生成版本记录，已有对象坐标不会自动缩放。</p>
          </div>
        </div>
      </Section>
    );
  };

  const renderIssues = (): JSX.Element => (
    <Section
      title="问题 Issues"
      subtitle={`${issues.length} 条错误 / 警告 / 建议，点击定位对象或针迹`}
      actions={
        <Button size="sm" variant="secondary" onClick={() => setSimplifyOpen(true)} title="预览并应用 Simplify Design">
          <Icon name="refresh" size={13} /> 简化设计…
        </Button>
      }
    >
      {issues.length === 0 ? (
        <EmptyState title="没有已知问题" description="当前校验与质量检查没有报告错误或警告。" />
      ) : (
        <ul className="issue-list">
          {issues.map((issue) => {
            const tone = issue.severity === 'error' ? 'fail' : issue.severity === 'warning' ? 'warn' : 'info';
            return (
              <li key={issue.id} className={`issue issue--${issue.severity === 'error' ? 'error' : issue.severity}`}>
                <button type="button" className="issue-button" onClick={() => focusIssue(issue)}>
                  <div className="issue-head">
                    <Badge tone={tone}>{issue.severity}</Badge>
                    <strong className="ellipsis">{issue.title}</strong>
                    {issue.objectId || issue.stitchIndex !== undefined ? (
                      <span className="muted small">
                        {issue.stitchIndex !== undefined ? `#${issue.stitchIndex}` : '定位'}
                      </span>
                    ) : null}
                  </div>
                  <p>{issue.detail}</p>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );

  return (
    <>
    <div className="editor-workbench">
      <SideDock
        side="left"
        storageKey="aemb.editor.dock.left.v1"
        defaultWidth={292}
        tabs={LEFT_TABS}
        activeTab={leftTab}
        onTabChange={(id) => setLeftTab(id as LeftTab)}
      >
        {leftTab === 'layers' ? renderLayers() : leftTab === 'sequence' ? renderSequence() : renderThreads()}
      </SideDock>

      <section className="editor-center">
        <div className="canvas-toolbar">
          <div className="button-row">
            <Segmented<ViewMode>
              value={activeViewMode}
              options={[
                { value: 'shape', label: '形状' },
                { value: 'thread', label: '绣线' },
                { value: 'stitch', label: '针迹' },
              ]}
              onChange={(value) => {
                if (value === 'stitch' && !hasStitches) {
                  state.actions.notify('warn', '还没有针迹，请先重新制版。');
                  return;
                }
                setViewMode(value);
                if (value === 'stitch') setTool('select');
              }}
              ariaLabel="编辑视图模式"
            />
            <span className="muted small">
              {activeViewMode === 'shape'
                ? '设计填充色'
                : activeViewMode === 'thread'
                  ? '映射线程色'
                  : '成品针迹预览'}
            </span>
            {tool === 'direction' && !directionInfo ? (
              <span className="muted small">方向线：请选择一个填充/榻榻米对象</span>
            ) : null}
            {activeViewMode === 'stitch' ? (
              <Button
                size="sm"
                variant={showUnderlay ? 'secondary' : 'ghost'}
                onClick={() => setShowUnderlay((value) => !value)}
                title="针迹预览中显示或隐藏打底针迹"
              >
                <Icon name="layers" size={14} /> {showUnderlay ? '含打底' : '仅面线'}
              </Button>
            ) : null}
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

        <div className="canvas-stage editor-stage">
          <div className="editor-tool-rail" role="toolbar" aria-label="画布工具">
            <button
              type="button"
              className={tool === 'select' ? 'tool-btn is-active' : 'tool-btn'}
              title="选择 / 移动工具 (V)"
              onClick={() => setTool('select')}
            >
              <Icon name="cursor" size={18} />
            </button>
            <button
              type="button"
              className={tool === 'node' ? 'tool-btn is-active' : 'tool-btn'}
              title="节点编辑 (N)：拖动节点，双击路径段加节点，双击节点或 Del 删除"
              onClick={() => {
                setTool((value) => (value === 'node' ? 'select' : 'node'));
                if (activeViewMode === 'stitch') setViewMode('shape');
              }}
            >
              <Icon name="nodes" size={18} />
            </button>
            <span className="tool-rail-sep" />
            <button
              type="button"
              className={tool === 'rectangle' ? 'tool-btn is-active' : 'tool-btn'}
              title="矩形工具 (R)"
              onClick={() => {
                setTool('rectangle');
                if (activeViewMode === 'stitch') setViewMode('shape');
              }}
            >
              <Icon name="rect" size={18} />
            </button>
            <button
              type="button"
              className={tool === 'ellipse' ? 'tool-btn is-active' : 'tool-btn'}
              title="椭圆工具 (E)"
              onClick={() => {
                setTool('ellipse');
                if (activeViewMode === 'stitch') setViewMode('shape');
              }}
            >
              <Icon name="ellipse" size={18} />
            </button>
            <button
              type="button"
              className={tool === 'pen' ? 'tool-btn is-active' : 'tool-btn'}
              title="钢笔工具 (P)：单击加锚点，双击 / Enter / 点击起点闭合"
              onClick={() => {
                setTool('pen');
                if (activeViewMode === 'stitch') setViewMode('shape');
              }}
            >
              <Icon name="pen" size={18} />
            </button>
            <button
              type="button"
              className={tool === 'curve' ? 'tool-btn is-active' : 'tool-btn'}
              title="曲线笔 (C)：单击锚点生成平滑闭合曲线（采样为可编辑节点）"
              onClick={() => {
                setTool('curve');
                if (activeViewMode === 'stitch') setViewMode('shape');
              }}
            >
              <Icon name="curve" size={18} />
            </button>
            <span className="tool-rail-sep" />
            <button
              type="button"
              className={tool === 'direction' ? 'tool-btn is-active' : 'tool-btn'}
              title="针迹方向线 (D)：选择填充/榻榻米对象后拖动端点或中点"
              onClick={() => {
                setTool('direction');
                if (activeViewMode === 'stitch') setViewMode('shape');
              }}
            >
              <Icon name="direction" size={18} />
            </button>
            <span className="tool-rail-sep" />
            <button type="button" className="tool-btn" title="放大 (+)" onClick={() => changeZoom(1)}>
              <Icon name="zoomIn" size={18} />
            </button>
            <span className="zoom-label">{Math.round(zoom * 100)}%</span>
            <button type="button" className="tool-btn" title="缩小 (-)" onClick={() => changeZoom(-1)}>
              <Icon name="zoomOut" size={18} />
            </button>
            <button type="button" className="tool-btn" title="适合窗口 (Ctrl+0)" onClick={() => setZoom(1)}>
              <Icon name="fit" size={18} />
            </button>
            <button
              type="button"
              className={showGrid ? 'tool-btn is-active' : 'tool-btn'}
              title="显示/隐藏网格"
              onClick={() => setShowGrid((value) => !value)}
            >
              <Icon name="grid" size={18} />
            </button>
          </div>

          {activeViewMode === 'stitch' ? (
            <StitchCanvas project={project} progress={1} showUnderlay={showUnderlay} />
          ) : (
            <DesignCanvas
              project={project}
              selectedId={selectedId}
              selectedIds={selectedIds}
              zoom={zoom}
              nodeEdit={nodeEdit && selectedIds.length <= 1}
              tool={tool}
              showGrid={showGrid}
              colorMode={activeViewMode === 'thread' ? 'thread' : 'fill'}
              onSelect={selectObject}
              onZoom={changeZoom}
              onCreatePath={(rings, kind) => state.actions.createManualPath(rings, kind)}
              onInsertPoint={state.actions.insertPathPoint}
              onDeletePoint={state.actions.deletePathPoint}
              direction={directionInfo}
              onDirectionChange={(objectId, angleDeg, center) =>
                state.actions.setFillDirection(objectId, angleDeg, center)
              }
            />
          )}

          {selected && activeViewMode !== 'stitch' ? (
            <div className="editor-quickbar" role="toolbar" aria-label="选中对象快捷操作">
              {embroidery ? (
                <>
                  <select
                    className="quick-select"
                    value={embroidery.stitchType}
                    title="切换针法"
                    aria-label="切换针法"
                    onChange={(event) =>
                      state.actions.updateEmbroidery(embroidery.id, { stitchType: event.target.value as StitchType })
                    }
                  >
                    {(Object.keys(STITCH_LABELS) as StitchType[]).map((type) => (
                      <option key={type} value={type}>{STITCH_LABELS[type]}</option>
                    ))}
                  </select>
                  <select
                    className="quick-select quick-select--thread"
                    value={embroidery.threadColorId}
                    title="切换绣线颜色"
                    aria-label="切换绣线颜色"
                    style={{ borderColor: threadHex(project.embroidery.threadPalette, embroidery.threadColorId) }}
                    onChange={(event) =>
                      state.actions.updateEmbroidery(embroidery.id, { threadColorId: event.target.value })
                    }
                  >
                    {project.embroidery.threadPalette.map((thread) => (
                      <option key={thread.id} value={thread.id}>{thread.name}</option>
                    ))}
                  </select>
                  <span className="quick-sep" />
                </>
              ) : null}
              <button
                type="button"
                className="quick-btn"
                title="复制对象 (Ctrl+D)"
                onClick={() => state.actions.duplicateObject(selected.id)}
              >
                <Icon name="copy" size={15} />
              </button>
              <button
                type="button"
                className="quick-btn"
                title="删除对象 (Del)"
                onClick={() => state.actions.deleteObject(selected.id)}
              >
                <Icon name="trash" size={15} />
              </button>
              <span className="quick-sep" />
              <button
                type="button"
                className={selected.locked ? 'quick-btn is-active' : 'quick-btn'}
                title={selected.locked ? '解锁对象' : '锁定对象'}
                onClick={() => state.actions.toggleLocked(selected.id)}
              >
                <Icon name={selected.locked ? 'lock' : 'unlock'} size={15} />
              </button>
              <button
                type="button"
                className={!selected.visible ? 'quick-btn is-active' : 'quick-btn'}
                title={selected.visible ? '隐藏对象' : '显示对象'}
                onClick={() => state.actions.toggleVisible(selected.id)}
              >
                <Icon name={selected.visible ? 'eye' : 'eyeOff'} size={15} />
              </button>
              <span className="quick-sep" />
              <button
                type="button"
                className={nodeEdit ? 'quick-btn is-active' : 'quick-btn'}
                title="节点编辑 (N)"
                disabled={selected.type !== 'path'}
                onClick={() => setTool((value) => (value === 'node' ? 'select' : 'node'))}
              >
                <Icon name="nodes" size={15} />
              </button>
              <button
                type="button"
                className="quick-btn"
                title="适合画布"
                onClick={() => state.actions.fitObjectToCanvas(selected.id)}
              >
                <Icon name="fit" size={15} />
              </button>
            </div>
          ) : null}
        </div>

        <div className="editor-statusbar">
          <span><strong>工具</strong> {TOOL_LABELS[tool]}</span>
          <span>
            <strong>选中</strong>{' '}
            {selectedIds.length > 1
              ? `${selectedIds.length} 个对象`
              : selected
                ? selected.name
                : '无'}
          </span>
          <span><strong>绣框</strong> {formatMm(project.design.canvas.widthMm, 0)} × {formatMm(project.design.canvas.heightMm, 0)}</span>
          <span><strong>缩放</strong> {Math.round(zoom * 100)}%</span>
          <span><strong>总计</strong> {formatNumber(project.stitches.length)} 针 · {project.colorBlocks.length} 色块 · {project.design.objects.length} 对象</span>
          <span><strong>制版</strong> {project.stitches.length === 0 ? '未制版' : state.stitchStale ? '待重制' : '已同步'}</span>
          <span><strong>问题</strong> {issues.length}</span>
        </div>
      </section>

      <SideDock
        side="right"
        storageKey="aemb.editor.dock.right.v1"
        defaultWidth={326}
        tabs={RIGHT_TABS}
        activeTab={rightTab}
        onTabChange={(id) => setRightTab(id as RightTab)}
      >
        {rightTab === 'properties'
          ? renderProperties()
          : rightTab === 'transform'
            ? renderTransform()
            : rightTab === 'stitch'
              ? renderStitch()
              : rightTab === 'document'
                ? renderDocument()
                : renderIssues()}
      </SideDock>
    </div>
    {simplifyOpen ? (
      <SimplifyDialog
        design={project.design}
        embroidery={project.embroidery}
        colorBlocks={project.colorBlocks}
        onApply={state.actions.applySimplification}
        onClose={() => setSimplifyOpen(false)}
        notify={state.actions.notify}
      />
    ) : null}
    </>
  );
}
