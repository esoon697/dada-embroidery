import { useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { mergeStock, readStockFile, saveStock } from '../application/LocalStock';
import { serializeThreadChart, spoolKey, type Spool } from '../application/ThreadChart';
import { Button, Field } from './Controls';
import { Icon } from './Icons';
import './StockEditor.css';

const pageSize = 25;
const sample: Spool[] = [
  { brand: '示例线', code: '101', name: '石榴红', hex: '#C03236', inStock: true },
  { brand: '示例线', code: '102', name: '湖蓝', hex: '#32819A', inStock: false },
];
const label = (row: Spool) => `${row.brand} ${row.code}`;

export function StockEditor({ stock, onChange }: { stock: Spool[]; onChange: (stock: Spool[]) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [hex, setHex] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [reading, setReading] = useState(false);
  const activeStock = useRef<Spool[] | null>(stock);
  const list = useRef<HTMLDivElement>(null);
  const reveal = useRef<number | null>(null);
  useLayoutEffect(() => {
    activeStock.current = stock;
    if (reveal.current !== null) {
      list.current?.children[reveal.current]?.scrollIntoView({ block: 'nearest' });
      reveal.current = null;
    }
    return () => { activeStock.current = null; };
  }, [stock]);

  const results = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? stock.filter(row => `${label(row)} ${row.name} ${row.hex}`.toLowerCase().includes(term)) : stock;
  }, [search, stock]);
  const pages = Math.ceil(results.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const available = useMemo(() => stock.filter(row => row.inStock).length, [stock]);

  function persist(rows: Spool[], text: string) {
    let saved: Spool[];
    try {
      saved = saveStock(rows);
    } catch (error) {
      const detail = error instanceof Error && !(error instanceof DOMException) ? error.message : '请检查本机存储权限和剩余空间。';
      setNotice({ error: true, text: `未保存，原库存已保留。${detail}` });
      return false;
    }
    onChange(saved);
    setNotice({ text });
    return true;
  }

  function merge(incoming: Spool[], manual = false) {
    const { rows, conflicts } = mergeStock(stock, incoming);
    if (conflicts.length) {
      const names = conflicts.slice(0, 3).map(label).join('、') + (conflicts.length > 3 ? '…' : '');
      if (!window.confirm(`已有 ${conflicts.length} 条同品牌、同线号的线色（${names}）。\n确认覆盖它们的名称、颜色、实测批次和库存状态吗？没有实测值的条目会清除原来的测色数据。`)) {
        setNotice({ text: '已取消，原库存未变。' });
        return false;
      }
    }
    const summary = manual ? `已保存 ${label(incoming[0])}。` :
      `已导入 ${incoming.length} 条，新增 ${incoming.length - conflicts.length} 条，覆盖 ${conflicts.length} 条。`;
    if (!persist(rows, summary)) return false;
    setSearch('');
    const first = rows.indexOf(incoming[0]);
    reveal.current = first % pageSize;
    setPage(Math.floor(first / pageSize));
    return true;
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? '').trim();
    const row = { brand: field('brand'), code: field('code'), name: field('name'), hex, inStock: data.has('inStock') };
    if (!row.brand || !row.code || !/^#?[\da-f]{6}$/i.test(hex.trim())) {
      setNotice({ error: true, text: '请填写品牌、线号和 6 位 HEX 色值，例如 #C03236。' });
      return;
    }
    if (form.querySelector('input:invalid')) {
      setNotice({ error: true, text: '请检查线色和实测数据，L、a、b 须填写数值。' });
      return;
    }
    const lot = field('lot');
    const number = (id: string) => field(id) === '' ? NaN : Number(field(id));
    const measured = lot || field('l') || field('a') || field('b')
      ? { lot, l: number('l'), a: number('a'), b: number('b') } : undefined;
    if (merge([{ ...row, measured }], true)) {
      form.reset();
      setHex('');
    }
  }

  async function importFile(file: File) {
    setReading(true);
    setNotice(undefined);
    try {
      const incoming = await readStockFile(file);
      if (!activeStock.current) return;
      if (activeStock.current !== stock) throw new Error('库存已更新，请重新选择文件。');
      merge(incoming);
    } catch (error) {
      const detail = error instanceof Error && !(error instanceof DOMException) ? error.message : '无法读取文件，请重新选择。';
      if (activeStock.current) setNotice({ error: true, text: `导入失败。${detail}` });
    } finally {
      if (activeStock.current) setReading(false);
    }
  }

  function download(rows: Spool[], name: string) {
    try {
      const blob = new Blob([serializeThreadChart(rows, true)], { type: 'text/csv;charset=utf-8' });
      const anchor = document.createElement('a');
      anchor.href = URL.createObjectURL(blob);
      anchor.download = name;
      setTimeout(() => URL.revokeObjectURL(anchor.href), 4000);
      anchor.click();
    } catch {
      setNotice({ error: true, text: '无法下载 CSV 文件，请检查下载权限。' });
    }
  }

  return <section className="stock-editor" data-testid="stock-editor" aria-label="本机库存">
    <div className="stock-tools">
      <strong>共 {stock.length} 色 · 有货 {available} · 缺货 {stock.length - available}</strong>
      <input hidden ref={fileInput} type="file" accept=".csv,.tsv" data-testid="stock-import-file" disabled={reading}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void importFile(file);
        }} />
      <Button size="sm" icon={<Icon name="folder" />} onClick={() => fileInput.current?.click()} disabled={reading}>
        {reading ? '读取中…' : '导入 CSV / TSV'}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => download(sample, '线卡模板.csv')}>下载模板</Button>
      <Button size="sm" variant="ghost" icon={<Icon name="download" />} disabled={!stock.length}
        onClick={() => download(stock, '本机库存备份.csv')}>下载备份</Button>
    </div>
    <form className="stock-form" onSubmit={add} aria-label="添加线色" noValidate>
      <Field label="品牌"><input className="input" name="brand" data-testid="stock-brand" maxLength={40} required placeholder="线品牌" /></Field>
      <Field label="线号"><input className="input" name="code" data-testid="stock-code" maxLength={40} required placeholder="如 0012" /></Field>
      <Field label="名称（选填）"><input className="input" name="name" data-testid="stock-name" maxLength={80} placeholder="如 石榴红" /></Field>
      <div className="stock-color">
        <Field label="HEX 色值"><input className="input" data-testid="stock-hex" value={hex} required placeholder="#C03236"
          onChange={event => setHex(event.target.value)} /></Field>
        <input type="color" aria-label="选取线色" value={/^#?[\da-f]{6}$/i.test(hex) ? '#' + hex.slice(-6) : '#c03236'}
          onChange={event => setHex(event.target.value.toUpperCase())} />
      </div>
      <label className="stock-check"><input type="checkbox" name="inStock" defaultChecked />有货</label>
      <details className="stock-measure">
        <summary>录入实测线色 · 选填</summary>
        <p>使用 D65 / 2° 条件下的测色仪读数。配线优先按实测 Lab 排序，保留原始 HEX。相同品牌、线号仅保留一批。</p>
        <div>
          <Field label="实测批号"><input className="input" name="lot" maxLength={60} /></Field>
          {['l', 'a', 'b'].map(key => <Field label={key === 'l' ? 'L*' : key + '*'} key={key}>
            <input className="input" name={key} type="number" step="any" />
          </Field>)}
        </div>
      </details>
      <Button size="sm" type="submit" variant="primary" icon={<Icon name="plus" />} data-testid="stock-save" disabled={reading}>保存线色</Button>
    </form>
    {notice && <p className="stock-notice" role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    {!stock.length ? <div className="stock-blank">
      <Icon name="spool" size={28} />
      <strong>录入第一卷绣线</strong>
      <p>在上方填写品牌、线号和色值，或下载模板，替换示例后导入。</p>
      <p>请使用 UTF-8 格式。库存填“有”或“无”，留空默认为有货。</p>
    </div> : <>
      <div className="stock-tools">
        <input className="input" type="search" aria-label="搜索库存" data-testid="stock-search" placeholder="搜索品牌、线号、名称或 HEX"
          onKeyDown={event => {
            if (event.key === 'Escape' && search) {
              event.preventDefault();
              setSearch('');
              setPage(0);
            }
          }}
          value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
        <span className="muted small">{results.length} 条</span>
        {pages > 1 && <>
          <Button size="sm" disabled={!current} onClick={() => setPage(current - 1)}>上一页</Button>
          <span>{current + 1} / {pages}</span>
          <Button size="sm" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>下一页</Button>
        </>}
      </div>
      <div className="stock-list" key={current} ref={list} role={results.length ? 'list' : undefined}>
        {!results.length && <div className="stock-blank">未找到匹配的线色。
          <Button size="sm" onClick={() => setSearch('')}>清空搜索</Button>
        </div>}
        {results.slice(current * pageSize, (current + 1) * pageSize).map(row =>
          <div className="stock-row" key={spoolKey(row)} role="listitem">
            <i style={{ backgroundColor: row.hex }} />
            <strong title={row.brand}>{row.brand}</strong>
            <span title={row.code}>{row.code}</span>
            <span title={row.name}>{row.name || '—'}</span>
            <code>{row.hex}{row.measured && <small title={row.measured.lot}>实测 · {row.measured.lot}</small>}</code>
            <label className="stock-check">
              <input type="checkbox" aria-label={`${label(row)} 有货`} data-testid="stock-toggle" checked={row.inStock} disabled={reading}
                onChange={() => persist(stock.map(item => item === row ? { ...row, inStock: !row.inStock } : item),
                  `${label(row)} 已设为${row.inStock ? '缺货' : '有货'}。`)} />
              {row.inStock ? '有货' : '缺货'}
            </label>
            <Button size="sm" variant="ghost" data-testid="stock-delete" disabled={reading} aria-label={`删除 ${label(row)}`}
              onClick={() => {
                if (window.confirm(`确定从本机库存删除“${label(row)}”吗？`)) persist(stock.filter(item => item !== row), `已删除 ${label(row)}。`);
              }}>删除</Button>
          </div>)}
      </div>
    </>}
    <p className="muted small">库存仅保存在本机，各项目共用。勾选有货、删除或导入后立即保存，请定期下载备份。</p>
  </section>;
}
