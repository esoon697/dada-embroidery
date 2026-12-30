import { useState, type FormEvent } from 'react';
import { newId, SEW_OUT_DEFECTS, sewOutMetrics, validSewOut, type SewOut, type SewOutTarget } from '@aemb/core';
import { latestSample, repeatRuns, sameSetup, sewOutSummary } from '../application/SewOutService';
import { useWorkspace } from '../state/workspace';
import { Button, Field } from './Controls';
import './SewOutDialog.css';

function Results({ row }: { row: SewOut }) {
  const m = sewOutMetrics(row);
  return <>
    <p>{sewOutSummary(row)}</p>
    <p>实测 {row.actual.width} × {row.actual.height} mm · 设定 {row.actual.speed} 针/分 ·
      该机速估时 {m.predicted.toFixed(1)} 秒 · 耗时偏差 {(100 * m.timeError).toFixed(1)}% ·
      有效针速占比 {(100 * m.utilization).toFixed(1)}% · 每万针断线 {m.breaksPer10k.toFixed(2)} 次</p>
    {m.utilization > 1 && <p className="match-warning">有效针速高于设定机速，请复核计时范围和机台设置。</p>}
    {row.actual.notes && <p>{row.actual.notes}</p>}
  </>;
}

function saveLog(rows: readonly SewOut[]) {
  const data = rows.map(row => ({ ...row, metrics: sewOutMetrics(row) }));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify({ schemaVersion: 1, data }, null, 2)], { type: 'application/json' }));
  link.download = '试绣记录-' + rows[rows.length - 1].id + '.json';
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  link.click();
}

export function SewOutDialog({ target, onBack }: { target: SewOutTarget; onBack: () => void }) {
  const { project, actions, exportReadiness } = useWorkspace();
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);
  const rows = project.sewOuts ?? [];
  const latest = latestSample(project, target);
  const repeat = latest && repeatRuns(rows, latest);
  function close() {
    if (!dirty || window.confirm('有尚未记录的试绣数据，确认放弃填写并返回吗？')) onBack();
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? '').trim();
    const number = (name: string) => field(name) ? Number(field(name)) : NaN;
    const actual = {
      machine: field('machine'), material: field('material'), thread: field('thread'), backing: field('backing'),
      width: number('width'), height: number('height'), speed: number('speed'), seconds: number('seconds'),
      breaks: number('breaks'), defects: data.getAll('defect').map(String), notes: field('notes'),
      verdict: field('verdict') as SewOut['actual']['verdict'],
    };
    if (actual.defects.length && actual.verdict === 'accept') {
      setNotice('已标记缺陷，请核实样件或选择需返工。');
      return;
    }
    const row = { target, actual, createdAt: new Date().toISOString(), id: newId('rep') };
    if (!validSewOut(row)) {
      setNotice('请核对机台、耗材、成品尺寸、计时及验收结果。');
      return;
    }
    actions.recordSewOut(row);
    form.reset();
    setDirty(false);
    setNotice('已记入当前项目。请保存项目以保留记录。');
  }
  return <div className="modal-backdrop match-backdrop">
    <section className="modal match-dialog sew-dialog" role="dialog" aria-modal="true" aria-label="实物试绣"
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); close(); }
      }}>
      <header className="modal-head">
        <div><h3>实物试绣</h3><p>绣版号 {target.reference} · {target.fabric} · {target.hoop}</p></div>
        <Button data-testid="sew-back" onClick={close}>返回导出</Button>
      </header>
      <div className="match-editor">
        <div className="sew-target">
          <strong>目标 {target.width} × {target.height} mm</strong>
          <span>{target.normal} 针 · 剪线 {target.trims} 次 · 换色 {target.changes} 次</span>
        </div>
        <section className="sew-history" data-testid="sew-status" aria-live="polite">
          {latest ? <Results row={latest}/> : <p>{sewOutSummary()}</p>}
          {repeat && <p>相同机台、用料与机速共 {repeat.count} 次，合格 {repeat.accepted} 次，耗时中位数 {repeat.medianSeconds.toFixed(1)} 秒。
            本次相对首次耗时变化 {repeat.secondsDelta.toFixed(1)} 秒，断线变化 {repeat.breaksDelta} 次。</p>}
        </section>
        <p>按当前整版记录一次完整试绣。计时含换色、剪线及断线处理。请用最终针迹范围量宽高，局部样片另建项目。</p>
        {!exportReadiness.ready && <p className="match-warning">当前 DST 尚未通过导出检查。试绣记录不会改变质检结果。</p>}
        <form onSubmit={submit} onChange={() => { setDirty(true); setNotice(''); }}>
          <div className="sew-fields">
            {[
              ['machine', '实测机台', '机型或设备编号'], ['material', '实际面料', '品种、克重或批号'],
              ['backing', '衬料与铺膜', '未使用请填写无'], ['thread', '实物线与批号', '用线批次或换线单编号'],
            ].map(([key, title, hint]) => <Field label={title} key={key}>
              <input name={key} className="input" required maxLength={120} placeholder={hint}
                defaultValue={key === 'machine' ? project.runtime?.machineName ?? '' : ''}/>
            </Field>)}
          </div>
          <div className="sew-fields sew-values">
            {[['speed', '设定针/分'], ['seconds', '实耗秒数'], ['breaks', '断线次数'], ['width', '实宽 mm'], ['height', '实高 mm']].map(([key, title]) =>
              <Field label={title} key={key}>
                <input name={key} className="input" type="number" step={key === 'breaks' ? 1 : 'any'} min={0} required />
              </Field>)}
          </div>
          <fieldset>
            <legend>发现的缺陷</legend>
            {SEW_OUT_DEFECTS.map(defect => <label key={defect}><input type="checkbox" name="defect" value={defect}/>{defect}</label>)}
          </fieldset>
          <Field label="检验备注（选填）">
            <input className="input" name="notes" maxLength={500} placeholder="记录套色偏移量、张力、针号、检验人或复测要求" />
          </Field>
          <div className="sew-target">
            <label><input type="radio" name="verdict" value="rework" required />需返工</label>
            <label><input type="radio" name="verdict" value="accept" required />实物合格</label>
            <Button data-testid="sew-submit" type="submit" variant="primary">记录本次试绣</Button>
          </div>
          <div role="status">{notice}</div>
        </form>
        <p className="muted small">记录随项目保存，不参与画布撤销。换版、换配线或更改项目机型、面料、绣框后，旧结果仅供对照。估时沿用软件的跳针和换线用时。</p>
        <div className="sew-target"><strong>项目试绣记录 · {rows.length}</strong>
          <Button size="sm" disabled={!rows.length} onClick={() => saveLog(rows)}>导出全部 JSON</Button>
        </div>
        {[...rows].reverse().map(row => <details className="sew-history" key={row.id}>
          <summary>{new Date(row.createdAt).toLocaleString('zh-CN')} · {sameSetup(row.target, target) ? '本版同配置' : '历史配置'} ·
            {row.actual.machine} · {row.actual.material} · {row.actual.verdict === 'accept' ? '合格' : '需返工'}</summary>
          <p>{row.target.reference} · {row.target.fabric} · {row.target.hoop} · {row.target.normal} 针 · 目标 {row.target.width} × {row.target.height} mm</p>
          <Results row={row}/>
        </details>)}
      </div>
    </section>
  </div>;
}
