import { useMemo, useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { StitchPlanService } from '../application/StitchPlanService';
import { loadStock } from '../application/LocalStock';
import { deltaE76, measuredHex, sameMeasurement, nearestSpools, spoolKey, type Spool } from '../application/ThreadChart';
import { matchStatus, stockIndex } from '../application/ThreadMatch';
import { threadName } from '../application/ThreadSheet';
import { Button } from './Controls';
import { StockEditor } from './StockEditor';
import './ThreadMatching.css';

export function readInventory(): { stock: Spool[]; error?: string } {
  try {
    return { stock: loadStock() };
  } catch (error) {
    return { stock: [], error: '读取本机库存失败，库存状态未知。' + (error instanceof Error ? error.message : '') };
  }
}

function Swatch({ hex }: { hex: string }) {
  return <i className="match-swatch" style={{ backgroundColor: hex }} aria-hidden="true" />;
}

export function ThreadMatching({ onBack, fromExport = false }: { onBack: () => void; fromExport?: boolean }) {
  const { project, planStatus, actions } = useWorkspace();
  const [{ stock, error }, setInventory] = useState(readInventory);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [activeId, setActiveId] = useState('');
  const [available, setAvailable] = useState(true);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(8);
  const index = useMemo(() => error ? null : stockIndex(stock), [stock, error]);
  const threads = useMemo(() => {
    const ids = planStatus.fresh
      ? StitchPlanService.effectiveColorBlocks(project).map(row => row.threadColorId)
      : project.embroidery.objects.map(row => row.threadColorId);
    const palette = new Map(project.embroidery.threadPalette.map(thread => [thread.id, thread]));
    return [...new Set(ids)].flatMap(id => {
      const thread = palette.get(id);
      return thread ? [{ thread, ...matchStatus(thread, index) }] : [];
    });
  }, [project, planStatus.fresh, index]);
  const active = threads.find(item => item.thread.id === activeId) ?? threads[0];
  const hex = active?.thread.hex;
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = stock.filter(item => (!available || item.inStock) &&
      (!query || [item.brand, item.code, item.name, item.hex].join(' ').toLowerCase().includes(query)));
    return hex ? nearestSpools(hex, filtered, filtered.length) : [];
  }, [stock, available, hex, search]);
  const select = (id: string) => {
    setActiveId(id);
    setSearch('');
    setLimit(8);
  };
  const confirmed = threads.filter(item => item.assignment).length;
  const next = threads.find(item => !item.assignment && item !== active);
  const back = fromExport ? '返回导出' : '返回工作台';
  return <div className="modal-backdrop match-backdrop">
    <section className="modal match-dialog" role="dialog" aria-modal="true" aria-label="线卡与配线" data-testid="thread-matching"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (!inventoryOpen && search) { event.preventDefault(); setSearch(''); setLimit(8); }
        else onBack();
      }}>
      <header className="modal-head">
        <div><h3>线卡与配线</h3><p>确认后随项目保存，可撤销。设计色和针迹保持原样。</p></div>
        <Button data-testid="match-back" onClick={onBack}>{back}</Button>
      </header>
      <div className="match-tabs">
        <Button size="sm" variant={!inventoryOpen ? 'primary' : 'ghost'} aria-pressed={!inventoryOpen}
          data-testid="match-tab" onClick={() => setInventoryOpen(false)}>项目配线 · {confirmed}/{threads.length}</Button>
        <Button size="sm" variant={inventoryOpen ? 'primary' : 'ghost'} aria-pressed={inventoryOpen}
          data-testid="stock-tab" onClick={() => setInventoryOpen(true)}>本机库存 · {stock.length}</Button>
      </div>
      {error && <p className="inline-warning" role="alert">{error}</p>}
      {inventoryOpen ? <div className="match-editor">
        {error ? <p>为避免覆盖无法读取的线卡，已暂停库存编辑。请先检查本机存储，重新打开配线窗口。</p> :
          <StockEditor stock={stock} onChange={items => setInventory({ stock: items })} />}
      </div> : <div className="match-grid">
        <aside aria-label="按用线顺序排列的设计色">
          <strong>设计色</strong>
          {threads.map(({ thread, assignment, stockNote }) =>
            <button type="button" className="match-thread" key={thread.id} data-testid="match-thread"
              aria-pressed={thread.id === active?.thread.id} onClick={() => select(thread.id)}>
              <Swatch hex={thread.hex} />
              <span><b>{threadName(thread)} · {thread.hex}</b>
                {assignment && <span>{assignment.brand} {assignment.code}</span>}
                {stockNote && <small className={stockNote === '待配线' ? 'muted' : 'match-warning'}>{stockNote}</small>}
              </span>
            </button>)}
          {!active && <p className="muted">项目还没有可配线的颜色。</p>}
        </aside>
        <div className="match-content">
          {active && <div className="match-current" aria-live="polite" data-testid="match-current">
            <Swatch hex={active.assignment ? measuredHex(active.assignment) : active.thread.hex} />
            <div>
              <strong>{active.assignment ? [active.assignment.brand, active.assignment.code, active.assignment.name, active.assignment.hex].join(' ') : threadName(active.thread) + ' · ' + active.thread.hex}</strong>
              {active.assignment?.measured && <div>实测批号 {active.assignment.measured.lot} · ΔE76 {deltaE76(active.thread.hex, active.assignment).toFixed(2)}</div>}
              <div className={active.stockNote ? 'match-warning' : 'match-done'}>{active.stockNote ?? '已确认 · 本机有货'}</div>
            </div>
            {active.thread.assignment && <Button size="sm" variant="ghost" data-testid="match-clear"
              onClick={() => actions.assignThread(active.thread.id, null)}>清除配线</Button>}
            {active.assignment && next && <Button size="sm" onClick={() => select(next.thread.id)}>继续配下一色</Button>}
          </div>}
          {!stock.length ? <div className="match-empty">
            <strong>先录入手边的绣线</strong>
            <p>可以手动添加，也可以导入 CSV 或 TSV 线卡。库存只保存在本机。</p>
            <Button variant="primary" data-testid="match-start" disabled={!!error} onClick={() => setInventoryOpen(true)}>管理本机库存</Button>
          </div> : active ? <>
            <div className="match-search">
              <input type="search" className="input" aria-label="搜索线卡" placeholder="查品牌、线号、名称或 HEX" data-testid="match-search"
                value={search} onChange={e => { setSearch(e.target.value); setLimit(8); }} />
              <label><input type="checkbox" checked={available} onChange={e => setAvailable(e.target.checked)} /> 仅看有货</label>
            </div>
            <p className="muted small">按 ΔE76 从小到大排序，共 {matches.length} 种。无实测值时使用目录色，请核对实物。</p>
            <div className="match-choices">
              {matches.slice(0, limit).map(item => {
                const chosen = active.assignment && spoolKey(item) === spoolKey(active.assignment)
                  && active.assignment.hex === item.hex && active.assignment.name === item.name && sameMeasurement(active.assignment.measured, item.measured);
                return <div className="match-choice" key={spoolKey(item)}>
                  <Swatch hex={measuredHex(item)} />
                  <div><strong>{item.brand} · {item.code}</strong> {item.name}
                    <div className="muted small">ΔE76 {deltaE76(active.thread.hex, item).toFixed(2)} · {item.measured
                      ? '实测批号 ' + item.measured.lot + ' · 近似 ' + measuredHex(item) + ' · ' : ''}目录 {item.hex} {!item.inStock && <span className="match-warning">· 缺货</span>}</div>
                  </div>
                  <Button size="sm" variant={chosen ? 'ghost' : 'secondary'} disabled={!!chosen}
                    data-testid="match-assign" onClick={() => actions.assignThread(active.thread.id, item)}>
                    {chosen ? '已确认' : '确认配线'}
                  </Button>
                </div>;
              })}
              {!matches.length && <p>没有符合条件的线色。请调整搜索词或库存筛选。</p>}
              {matches.length > limit && <Button variant="ghost" onClick={() => setLimit(limit + 30)}>查看更多线色</Button>}
            </div>
          </> : <p>添加图案或导入机器文件后即可配线。</p>}
        </div>
      </div>}
    </section>
  </div>;
}
