import { useState } from 'react';
import { measuredHex } from '../application/ThreadChart';
import { threadName, threadSheetText, type ThreadSheet } from '../application/ThreadSheet';
import { formatNumber } from '../lib/format';
import { Button } from './Controls';
import { Disclosure } from './Disclosure';

export function ThreadSheetPanel({ sheet, name, status }: { sheet: ThreadSheet; name: string; status: string }) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const [limit, setLimit] = useState(50);
  const text = () => threadSheetText(sheet, name, status);
  const copySheet = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setCopy('copied');
    } catch {
      setCopy('manual');
    }
  };

  return <section className="thread-sheet" data-testid="thread-sheet">
    <Disclosure onToggle={event => { if (!event.currentTarget.open) setCopy('idle'); }}>
      <summary>
        <strong>上机换线单</strong> · {sheet.steps.length} 步
        <span className="thread-sheet-strip" aria-hidden="true">
          {sheet.steps.slice(0, 16).map((step, index) =>
            <i key={index} style={{ backgroundColor: step.thread?.hex }} />)}
          {sheet.steps.length > 16 && '…'}
        </span>
      </summary>
      <table>
        <thead><tr><th>顺序</th><th>操作</th><th>设计色</th><th>实物线色</th><th>普通针</th></tr></thead>
        <tbody>
          {sheet.steps.slice(0, limit).map(({ thread, count, action, assignment, stockNote }, index) => (
            <tr key={index}>
              <td>{index + 1}</td>
              <td>{action}</td>
              <td>{thread ? <><i style={{ backgroundColor: thread.hex }} />{threadName(thread)} <code>{thread.hex}</code></>
                : count ? '线色待确认' : '—'}</td>
              <td>{assignment && <><i style={{ backgroundColor: measuredHex(assignment) }} />{assignment.brand} {assignment.code} {assignment.name} <code>{measuredHex(assignment)}</code>{assignment.measured && ' · 实测批号 ' + assignment.measured.lot}</>}
                {stockNote && <div className="match-warning">{stockNote}</div>}{!count && '—'}</td>
              <td>{formatNumber(count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {limit < sheet.steps.length && <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 50)}>查看更多步骤</Button>}
      <p className="muted small">停机后请核对下一段用线。线色仅供参考，请对照实物线卡并用目标面料试绣。</p>
    </Disclosure>
    <Button size="sm" variant="secondary" className="thread-sheet-copy" onClick={copySheet} data-testid="copy-thread-sheet">
      {copy === 'copied' ? '已复制清单' : '复制换线单'}
    </Button>
    {sheet.review && <p className="inline-warning">有线色缺失或未找到对应换色指令，请核对后再上机。</p>}
    {copy === 'manual' && <label className="field">无法自动复制，请选中清单并按 Ctrl+C
      <textarea className="input" aria-label="换线单文本" readOnly rows={5} value={text()} onFocus={event => event.target.select()} />
    </label>}
  </section>;
}
