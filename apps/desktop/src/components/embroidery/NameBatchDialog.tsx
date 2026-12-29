import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { batchFileName, boundsOfRings, objectBounds, type PathObject, type ProjectSnapshot } from '@aemb/core';
import { batchBlocker, previewName } from '../../application/NameBatch';
import { readBatchPreview, rosterLines, type BatchResult } from '../../application/BatchPreview';
import { mixHex } from '../../lib/stitchOverlay';
import { formatNumber, openRingsToPathD, ringsToPathD } from '../../lib/format';
import { pendingImports } from '../../state/pendingImports';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../Controls';
import { Icon } from '../Icons';
import './name-batch.css';

type Row = {
  name: string;
  file?: string;
  path?: PathObject;
  error?: string;
  warnings: string[];
  result?: BatchResult;
};
type List = { source: ProjectSnapshot; input: string; rows: Row[] };
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

const Layout = memo(function Layout({ source, path }: { source: ProjectSnapshot; path: PathObject }) {
  // Hiding a layer affects the editor only. Include every path the engine will sew.
  const paths = useMemo(() => {
    const sewn = new Set(source.embroidery.objects.map(row => row.designObjectId));
    return source.design.objects.filter((obj): obj is PathObject => obj.type === 'path' && sewn.has(obj.id))
      .map(obj => obj.id === path.id ? path : obj).sort((a,b) => a.zOrder - b.zOrder);
  }, [source, path]);
  const box = boundsOfRings(paths.flatMap(obj => obj.rings));
  const w = box.maxX - box.minX, h = box.maxY - box.minY;
  const pad = Math.max(1, Math.max(w, h) * .06);
  return <svg data-testid="batch-preview" aria-label="姓名与固定图案的轮廓预览" role="img"
    viewBox={[box.minX - pad, box.minY - pad, w + 2 * pad, h + 2 * pad].join(' ')}>
    {paths.map(obj => obj.openContours
      ? <path key={obj.id} d={openRingsToPathD(obj.rings)} fill="none" stroke={obj.fillColor} strokeWidth={0.3}/>
      : <path key={obj.id} d={ringsToPathD(obj.rings)} fill={obj.fillColor} fillRule="evenodd"/>)}
  </svg>;
});

const SewnPreview = memo(function SewnPreview({ source, result }: { source: ProjectSnapshot; result: BatchResult }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useMemo(() => readBatchPreview(result), [result]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const colors = new Map(source.embroidery.threadPalette.map(t => [t.id, t.hex]));
    const scale = Math.min(canvas.width / (box.width + 2), canvas.height / (box.height + 2)) * .94;
    ctx.reset();
    ctx.setTransform(scale, 0, 0, scale, canvas.width / 2 - (box.left + box.width / 2) * scale,
      canvas.height / 2 - (box.top + box.height / 2) * scale);
    ctx.lineCap = 'round';
    let thread = '', count = 0;
    let path = new Path2D();
    const flush = () => {
      if (!count) return;
      const color = colors.get(thread) ?? '#8B98A8';
      ctx.strokeStyle = mixHex(color, '#211912', .45);
      ctx.lineWidth = .48;
      ctx.stroke(path);
      ctx.strokeStyle = color;
      ctx.lineWidth = .35;
      ctx.stroke(path);
      ctx.strokeStyle = mixHex(color, '#ffffff', .32);
      ctx.lineWidth = .09;
      ctx.stroke(path);
      path = new Path2D();
      count = 0;
    };
    readBatchPreview(result, (id, x, y, tx, ty) => {
      if (id !== thread || count >= 1024) flush();
      thread = id;
      path.moveTo(x, y);
      path.lineTo(tx, ty);
      count++;
    });
    flush();
  }, [source, result, box]);
  return <>
    <div className="batch-art"><canvas ref={ref} width={1200} height={680} role="img"
      data-testid="batch-sewn" aria-label="按 DST 回读位置绘制的面线绣效"/></div>
    <p>回读绣幅 {box.width} × {box.height} mm · 绣版号 <b className="design-reference" data-testid="batch-reference">{result.reference}</b></p>
    <p>按 DST 落针显示面线，配色取自模板。上机前请核对实物线。</p>
  </>;
});

function widthLabel(path: PathObject) {
  const b = objectBounds(path);
  return formatNumber(b.maxX - b.minX, 1) + ' × ' + formatNumber(b.maxY - b.minY, 1) + ' mm';
}

export function NameBatchDialog({ target, onClose }: { target: PathObject; onClose: () => void }) {
  const state = useWorkspace();
  const { project, actions, closePromptOpen } = state;
  const [input, setInput] = useState('');
  const [list, setList] = useState<List>();
  const [selected, select] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const runner = useRef<AbortController | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const rowList = useRef<HTMLDivElement>(null);
  const [outline, setOutline] = useState(false);
  const names = useMemo(() => rosterLines(input), [input]);
  const blocker = useMemo(() => batchBlocker(project, target), [project, target]);
  const problem = blocker || (names.length > 100 ? '每批最多 100 个姓名，请分批处理。' : '');
  const rows = !problem && list?.source === project && list.input === input ? list.rows : [];
  const failures = rows.filter(r => r.error);
  const complete = rows.filter(r => r.result).length;
  const duplicates = names.length - new Set(names.map(item => item.name)).size;
  const checking = !problem && names.length > rows.length;
  const running = progress !== null;
  const ready = !!rows.length && complete === names.length && !running && !checking;
  const active = rows[selected];
  const currentPath = active?.path ?? (!names.length && !blocker ? target : null);
  const warningCount = rows.filter(row => row.warnings.length).length;
  const line = names[selected];
  const showSewn = !running && active?.result && !outline;
  useEffect(() => {
    const list = rowList.current;
    const row = list?.children[selected] as HTMLElement | undefined;
    if (!list || !row) return;
    const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (top < 0) list.scrollTop += top;
    else if (top + row.offsetHeight > list.clientHeight) list.scrollTop += top + row.offsetHeight - list.clientHeight;
  }, [selected, rows.length]);
  function editLine() {
    if (!line || !editor.current) return;
    const el = editor.current;
    el.focus();
    el.setSelectionRange(line.offset, line.offset + line.name.length);
    el.scrollTop = Math.max(0, (line.line - 1) * parseFloat(getComputedStyle(el).lineHeight) - el.clientHeight / 3);
  }

  // Clear stale results immediately, then yield between chunks while tracing long rosters.
  useEffect(() => {
    setList(undefined);
    setNotice('');
    setProgress(null);
    setOutline(false);
    select(0);
    if (problem || !names.length) return;
    const queue: Row[] = [];
    let timer: number;
    const trace = () => {
      const start = performance.now();
      while (queue.length < names.length && performance.now() - start < 18) {
        const { name } = names[queue.length]!;
        try {
          const file = batchFileName(queue.length, name);
          queue.push({ name, file, ...previewName(project, target, name) });
        } catch (e) {
          queue.push({ name, error: message(e), warnings: [] });
        }
      }
      setList({ source: project, input, rows: queue.slice() });
      if (queue.length < names.length) timer = window.setTimeout(trace, 0);
      else {
        const invalid = queue.findIndex(row => row.error);
        if (invalid >= 0) select(invalid);
      }
    };
    timer = window.setTimeout(trace, 200);
    return () => {
      window.clearTimeout(timer);
      runner.current?.abort();
      runner.current = null;
    };
  }, [input, names, problem, project, target]);

  async function generate() {
    if (runner.current || checking || !rows.length || rows.some(r => !r.path) || saving) return;
    const control = new AbortController();
    runner.current = control;
    setOutline(false);
    setNotice('');
    const reset: Row[] = rows.map(r => ({ ...r, result: undefined, error: undefined }));
    setList({ source: project, input, rows: reset });
    const next = reset.slice();
    let total = 0;
    try {
      for (let index = 0; index < next.length; index++) {
        const row = next[index]!;
        setProgress(index);
        select(index);
        try {
          const result = await actions.generateBatchItem(project, target, row.name, index, control.signal);
          if (control.signal.aborted) return;
          total += result.bytes.length;
          if (result.bytes.length > 4 * 1024 ** 2 || total > 32 * 1024 ** 2) {
            throw new RangeError('超出导出大小限制，请减少图案复杂度或分批处理。');
          }
          next[index] = { ...row, result, warnings: result.warnings };
        } catch (e) {
          if (control.signal.aborted) return;
          if (e instanceof Error && e.name === 'AbortError') throw e;
          next[index] = { ...row, error: message(e) };
        }
        setList({ source: project, input, rows: next.slice() });
        if (total > 32 * 1024 ** 2) break;
        await new Promise(resolve => window.setTimeout(resolve, 0));
        if (control.signal.aborted) return;
      }
      const invalid = next.findIndex(r => r.error);
      select(invalid < 0 ? 0 : invalid);
    } catch (e) {
      if (!control.signal.aborted) setNotice(message(e));
    } finally {
      if (runner.current === control) {
        runner.current = null;
        setProgress(null);
        if (control.signal.aborted) {
          setList({ source: project, input, rows: reset });
          setNotice('已停止，未导出文件。可修改名单或重新制版。');
        }
      }
    }
  }

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    setNotice('');
    try {
      const result = await actions.saveNameBatch(project, rows.map(row => ({
        name: row.name, bytes: row.result!.bytes, warnings: row.warnings, reference: row.result!.reference,
      })));
      setNotice(!result.saved ? '已取消保存，可重新导出。' : result.filePath
        ? '已保存到 ' + result.filePath : '已开始下载批量姓名贴 ZIP。');
    } catch (e) { setNotice('保存失败，' + message(e)); }
    finally { setSaving(false); }
  }
  const close = () => {
    if (saving || closePromptOpen) return;
    if (running) runner.current?.abort();
    else onClose();
  };
  return createPortal(<div className="modal-backdrop batch-cover" {...(closePromptOpen && { inert: '', 'aria-hidden': true })}>
    <div role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="name-batch-title"
      className="modal name-batch" data-testid="name-batch"
      onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Escape') { e.preventDefault(); close(); } }}>
      <header className="modal-head">
        <div><h3 id="name-batch-title">批量姓名贴</h3>
          <p>只替换“{target.lettering!.text}”，保留原位置、字号和其他图案。每个姓名生成一份完整 DST。</p>
        </div>
        <button type="button" className="icon-btn" disabled={saving || running} aria-label="关闭批量姓名贴" onClick={close}><Icon name="cross"/></button>
      </header>
      <div className="modal-body batch-body">
        <section className="batch-input">
          <label htmlFor="batch-list"><strong>名单</strong><span>{names.length} / 100</span></label>
          <textarea ref={editor} data-autofocus id="batch-list" data-testid="batch-list" className="input" rows={5}
            autoComplete="off" spellCheck={false} wrap="off"
            placeholder={'每行一个姓名，例如\n小明\n田小雨\nLily'} value={input} disabled={running || saving || !!blocker}
            onChange={event => setInput(event.currentTarget.value)}/>
          <p>忽略空行和首尾空格。{duplicates ? duplicates + ' 个重名将分别编号。' : '重名会分别编号。'}</p>
          <div className="batch-rows" ref={rowList} aria-label="逐项检查">
            {rows.map((row, i) => <button key={i} type="button" aria-pressed={selected === i} data-testid="batch-item"
              onClick={() => select(i)} disabled={running} className={row.error ? 'has-error' : ''}>
              <span>{String(i + 1).padStart(3, '0')}</span>
              <strong className="ellipsis">{row.name}</strong>
              <span>{row.error ? '需处理' : progress === i ? '制版中' : row.result ? formatNumber(row.result.count) + ' 针' :
                row.warnings.length ? '有提示' : '已预检'}{row.result && row.warnings.length ? ' ⚠' : ''}</span>
            </button>)}
          </div>
        </section>
        <section className="batch-review">
          <div className="batch-heading"><strong>{active ? active.file ?? active.name : '模板预览'}</strong>
            <span>{currentPath && '文字 ' + widthLabel(currentPath)}</span></div>
          {showSewn ? <SewnPreview source={project} result={active!.result!}/> : <>
            <div className="batch-art">{currentPath ? <Layout source={project} path={currentPath}/> :
              <span>{checking ? '正在检查名单…' : '请检查名单'}</span>}</div>
            <p>图案轮廓示意 · {target.lettering!.font} · 字高 {target.lettering!.heightMm} mm · 字距 {target.lettering!.spacingMm} mm</p>
          </>}
          {!running && active?.result && <button className="link-btn" type="button" data-testid="batch-switch"
            onClick={() => setOutline(!outline)}>{outline ? '查看回读绣效' : '对照图案轮廓'}</button>}
          {(problem || active?.error) && <div role="alert" data-testid="batch-error" className="inline-error">{problem || active?.error}</div>}
          {!running && !checking && !saving && active?.error && line && <div className="button-row">
            <Button size="sm" data-testid="batch-correct" onClick={editLine}>修改名单第 {line.line} 行</Button>
            {failures.length > 1 && <Button size="sm" data-testid="batch-next-error" onClick={() => {
              const next = rows.findIndex((row, i) => i > selected && row.error);
              select(next < 0 ? rows.findIndex(row => row.error) : next);
            }}>下一处问题</Button>}
          </div>}
          {!!pendingImports(state).length && <p className="batch-caution">仅使用当前画布，未采用的预览不会导出。</p>}
          {active?.warnings.map((text, i) => <p className="batch-caution" key={i}>{text}</p>)}
          {active?.result && <p data-testid="batch-verified">质检及回读通过 · {formatNumber(active.result.count)} 针</p>}
          {notice && <p data-testid="batch-notice" role="status">{notice}</p>}
        </section>
      </div>
      <footer className="modal-foot">
        <span className="muted small" role="status" data-testid="batch-status">
          {running ? '正在制版与回读 ' + (progress! + 1) + ' / ' + names.length :
            checking ? '正在预检 ' + rows.length + ' / ' + names.length :
              failures.length ? failures.length + ' 项需处理，整批暂不能导出' :
                ready ? complete + ' 份 DST 已通过回读，' + warningCount + ' 份有提示。ZIP 含生产清单。' :
                  '名单仅在本次窗口保留，原项目不会改变。'}
        </span>
        <Button data-testid="batch-close" disabled={saving} onClick={close}>{running ? '停止制版' : '关闭'}</Button>
        {ready ? <Button data-testid="batch-save" variant="gold" disabled={saving} onClick={save}>
          {saving ? '正在保存…' : '导出 ZIP'}</Button> :
          <Button data-testid="batch-run" variant="gold" onClick={generate} disabled={running || checking || !!problem ||
            !rows.length || rows.some(row => !row.path) || !!state.activeJob || closePromptOpen}>
            {running ? '制版中…' : '逐项制版与质检'}</Button>}
      </footer>
    </div>
  </div>, document.body);
}
