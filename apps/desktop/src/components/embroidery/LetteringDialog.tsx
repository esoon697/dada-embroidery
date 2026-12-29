import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  boundsOfRings, pathParts, type LetteringSettings, type PathObject, type ProjectSnapshot, type Vec2,
} from '@aemb/core';
import { fontAvailable, letteringFonts, letteringSizeWarnings, layoutLettering } from '../../application/LetteringLayout';
import { letteringLimit, placeLettering } from '../../application/LetteringService';
import { formatNumber, ringsToPathD, threadLabel } from '../../lib/format';
import { Button } from '../Controls';
import { Icon } from '../Icons';
import './lettering-dialog.css';

type Props = {
  project: ProjectSnapshot;
  target: PathObject | null;
  onClose: () => void;
  onApply: (settings: LetteringSettings, parts: Vec2[][][], threadId: string) => void;
  suspended: boolean;
};

const fontNames: Record<string, string> = {
  'Microsoft YaHei': '微软雅黑', SimHei: '黑体', SimSun: '宋体', KaiTi: '楷体', FangSong: '仿宋',
  'Noto Sans SC': '思源黑体', 'PingFang SC': '苹方',
};

function previewFor(project: ProjectSnapshot, target: PathObject | null, settings: LetteringSettings, missingFont: boolean) {
  const saved = target?.lettering;
  const unchanged = saved && saved.text === settings.text && saved.font === settings.font &&
    saved.heightMm === settings.heightMm && saved.spacingMm === settings.spacingMm;
  const warnings: string[] = [];
  let parts: Vec2[][][];
  if (unchanged && target) {
    // Keep the original geometry for thread-only changes, including on another computer.
    parts = pathParts(target);
    if (missingFont) warnings.push('本机未安装原字体，已保留原轮廓。修改文字前请另选字体。');
    else if (settings.font === 'sans-serif') warnings.push('已保留原轮廓。系统默认字体因设备而异，改字时请核对字形。');
  } else {
    if (missingFont) throw new Error('本机未安装原字体，请另选字体。取消后原字形保持不变。');
    const layout = layoutLettering(settings);
    parts = placeLettering(layout.parts, project, target);
    warnings.push(...layout.warnings.filter(item => !layout.sizeWarnings.includes(item)));
  }
  // Measure the transformed letter-height axis even when the line is rotated.
  const matrix = saved?.matrix;
  const scaleY = matrix ? Math.hypot(matrix[1], matrix[3]) : 1;
  warnings.push(...letteringSizeWarnings(settings.text, parts, settings.heightMm * scaleY));
  const bounds = boundsOfRings(parts.flat());
  const { minX, minY, maxX, maxY } = bounds;
  const width = maxX - minX, height = maxY - minY;
  if (!(width > 0 && height > 0)) throw new Error('没有可用的文字轮廓，请换一种字体。');
  const limit = letteringLimit(project, bounds);
  const error = limit ? `文字超出${limit.label}（${limit.widthMm} × ${limit.heightMm} mm），请减小字高或字距${target ? '，或先移动原文字' : ''}。` : '';
  return {
    parts, error, warnings,
    paths: parts.map(ringsToPathD), viewBox: `${minX} ${minY} ${width} ${height}`,
    size: `${formatNumber(width, 2)} × ${formatNumber(height, 2)} mm`,
  };
}

type Result = {
  project: ProjectSnapshot;
  target: PathObject | null;
  settings: LetteringSettings;
  preview?: ReturnType<typeof previewFor>;
  error?: string;
};

export function LetteringDialog({ project, target, onClose, onApply, suspended }: Props) {
  const saved = target?.lettering;
  const palette = project.embroidery.threadPalette;
  const [fonts] = useState(() => letteringFonts.filter(font => fontAvailable(font)));
  const [font, setFont] = useState(saved?.font ?? fonts[0] ?? 'sans-serif');
  const [text, setText] = useState(saved?.text ?? '');
  const [height, setHeight] = useState(String(saved?.heightMm ?? 15));
  const [spacing, setSpacing] = useState(String(saved?.spacingMm ?? 1));
  const [threadId, setThreadId] = useState(() =>
    project.embroidery.objects.find(item => item.designObjectId === target?.id)?.threadColorId ??
    palette.find(item => item.hex === target?.fillColor)?.id ?? palette[0]?.id ?? '');
  const [composing, setComposing] = useState(false);
  const [pasteError, setPasteError] = useState('');
  const [result, setResult] = useState<Result>();
  const thread = palette.find(item => item.id === threadId);
  const count = Array.from(text).length;
  const settings = useMemo(() => ({
    text, font, heightMm: Number(height), spacingMm: Number(spacing),
  }), [text, font, height, spacing]);
  const choices = fonts.length ? fonts : ['sans-serif'];
  const missingFont = !choices.includes(font);
  const validation = pasteError || (count > 32 ? '单行最多 32 个字，请缩短内容。'
    : text && !text.trim() ? '请输入可见文字。'
    : !height || !(settings.heightMm >= 3 && settings.heightMm <= 100) ? '字高范围为 3 至 100 mm。'
    : !spacing || !(settings.spacingMm >= 0 && settings.spacingMm <= 30) ? '字距范围为 0 至 30 mm。'
    : !thread ? '请选择项目中的绣线。'
    : target?.locked ? '请先解锁文字对象。' : '');

  // Invalidate immediately, but trace only the final IME text after typing settles.
  const ready = !composing && !validation && !!text && !suspended;
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      try {
        setResult({ project, target, settings, preview: previewFor(project, target, settings, missingFont) });
      } catch (reason) {
        setResult({ project, target, settings, error: reason instanceof Error ? reason.message : '生成轮廓失败，请换一种字体。' });
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [ready, project, target, settings, missingFont]);
  const current = ready && result?.settings === settings && result.project === project && result.target === target ? result : null;
  const preview = current?.preview;
  const error = !composing && (validation || current?.error || preview?.error);
  const apply = () => {
    if (preview && !error && thread) onApply(settings, preview.parts, thread.id);
  };

  return createPortal(<div className="modal-backdrop lettering-backdrop"
    {...(suspended && { inert: '', 'aria-hidden': true })}
    onMouseDown={event => { if (!composing && event.target === event.currentTarget) onClose(); }}>
    <div role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="lettering-title"
      className="modal lettering-dialog" data-testid="lettering-dialog"
      onKeyDown={event => {
        if (suspended || composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          apply();
        }
      }}>
      <header className="modal-head">
        <div>
          <h3 id="lettering-title">{target ? '编辑绣字' : '添加绣字'}</h3>
          <p>{target ? '保持原文字中心和已有变换。' : '文字会放在可绣区域中心，添加后可整行拖动。'}</p>
        </div>
        <button type="button" className="icon-btn" aria-label="关闭绣字窗口" onClick={onClose}><Icon name="cross" /></button>
      </header>
      <div className="modal-body lettering-body">
        <section className="lettering-fields" aria-label="文字设置">
          <label>
            <span>绣字内容 <small>{count} / 32</small></span>
            <input data-autofocus data-testid="lettering-text" className="input" type="text" value={text}
              placeholder="例如 小明" autoComplete="off" spellCheck={false}
              onChange={event => { setText(event.currentTarget.value); setPasteError(''); }}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={event => { setComposing(false); setText(event.currentTarget.value); }}
              onPaste={event => {
                if (/[\r\n]/.test(event.clipboardData.getData('text'))) {
                  event.preventDefault();
                  setPasteError('仅支持单行文字，请一次粘贴一行。');
                }
              }} />
          </label>
          <label>
            <span>本机字体</span>
            <select className="input" data-testid="lettering-font" value={font} onChange={event => setFont(event.currentTarget.value)}>
              {missingFont && <option value={font} disabled>{font}（未安装）</option>}
              {choices.map(name => <option value={name} key={name}>
                {fonts.length ? fontNames[name] ? `${fontNames[name]} · ${name}` : name : '系统默认字体'}
              </option>)}
            </select>
          </label>
          <div className="lettering-dimensions">
            <label>
              <span>字高 (mm)</span>
              <input className="input" data-testid="lettering-height" type="number" min={3} max={100} step={0.1}
                value={height} onChange={event => setHeight(event.currentTarget.value)} />
            </label>
            <label>
              <span>字距 (mm)</span>
              <input className="input" data-testid="lettering-spacing" type="number" min={0} max={30} step={0.1}
                value={spacing} onChange={event => setSpacing(event.currentTarget.value)} />
            </label>
          </div>
          <label>
            <span>绣线颜色</span>
            <div className="lettering-thread">
              <i aria-hidden="true" style={{ backgroundColor: thread?.hex }} />
              <select className="input" data-testid="lettering-thread" value={threadId} onChange={event => setThreadId(event.currentTarget.value)}>
                {!thread && <option disabled value={threadId}>请选择绣线</option>}
                {palette.map(item => <option key={item.id} value={item.id}>{threadLabel(item)}</option>)}
              </select>
            </div>
          </label>
        </section>
        <section className="lettering-proof" aria-label="文字轮廓预览">
          <div className="lettering-proof-head">
            <strong>轮廓预览</strong>
            {preview && <span data-testid="lettering-size">{preview.size}</span>}
          </div>
          <div className="lettering-surface" aria-busy={ready && !current}>
            {preview ? <svg data-testid="lettering-preview" role="img" aria-label={`绣字轮廓 ${text}`}
              viewBox={preview.viewBox} fill={thread?.hex} fillRule="evenodd">
              {preview.paths.map((d, index) => <path key={index} d={d} />)}
            </svg> : <span role="status">{composing ? '等待选字…' : error ? '请检查文字设置' :
              text ? '正在生成轮廓…' : '输入文字后，在这里查看字形'}</span>}
          </div>
          {error && <div role="alert" className="inline-error" data-testid="lettering-error">{error}</div>}
          {!!preview?.warnings.length && <div role="status" className="lettering-warning" data-testid="lettering-warning">
            {preview.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
          </div>}
          {saved?.matrix && <small>字高、字距按变换前设置，预览显示当前实际尺寸。</small>}
        </section>
      </div>
      <footer className="modal-foot">
        <span className="muted small">保存项目后仍可改字。制版后请核对针迹，使用目标面料试绣。</span>
        <Button data-testid="lettering-cancel" onClick={onClose}>取消</Button>
        <Button data-testid="lettering-apply" variant="gold" disabled={!preview || !!error} onClick={apply}>
          {target ? '应用修改' : '添加绣字'}
        </Button>
      </footer>
    </div>
  </div>, document.body);
}
