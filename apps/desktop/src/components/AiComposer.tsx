import { useEffect, useRef, useState, type RefObject } from 'react';
import { readArtwork } from '../lib/localFile';
import type { ImageSourcePayload, PickedDesignFile } from '../shared/contracts';
import { useWorkspace } from '../state/workspace';
import { Button } from './Controls';
import { Icon } from './Icons';

type OtherFile = Exclude<PickedDesignFile, { kind: 'image' }>;

/** Route drop and paste once, including when the pointer is over the preview. */
export function useAiImageInput(options: {
  enabled: boolean;
  onImage: (image: ImageSourcePayload) => void;
  onProject?: (file: File) => void;
  onImport?: (file: OtherFile) => void;
}) {
  const { actions, project } = useWorkspace();
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const ticket = useRef(0);

  useEffect(() => {
    setLoading(false);
    setDragging(false);
    return () => { ticket.current++; };
  }, [options.enabled, project.manifest.id, project.aiWorkspace?.activeSessionId]);

  const load = async (files: FileList, drop = false) => {
    if (!options.enabled || !files.length || document.querySelector('[role=dialog]')) return;
    if (files.length > 1) {
      actions.notify('warn', '请一次选择一张图片。');
      return;
    }
    const file = files[0]!;
    if (drop && options.onProject && /\.aemb$/i.test(file.name)) {
      options.onProject(file);
      return;
    }
    const id = ++ticket.current;
    setLoading(true);
    try {
      const picked = await readArtwork(file);
      if (ticket.current !== id) return;
      if (picked.kind === 'image') options.onImage(picked);
      else if (drop && options.onImport) options.onImport(picked);
      else actions.notify('warn', '请选择 PNG、JPEG、WebP 或 BMP 图片。其他格式请使用「导入文件」。');
    } catch (error) {
      if (ticket.current === id) actions.notify('error', (error as Error).message);
    } finally {
      if (ticket.current === id) setLoading(false);
    }
  };

  useEffect(() => {
    if (!options.enabled) return;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      if (!document.querySelector('[role=dialog]')) setDragging(true);
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      setDragging(false);
      void load(e.dataTransfer.files, true);
    };
    const paste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length) return;
      e.preventDefault();
      void load(e.clipboardData.files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  });
  return { loading, dragging, load };
}

export function AiComposer({ home = false, text, picture, input, onChange, onSubmit, onRemove, onPreview, files, disabled, hint, submitLabel }: {
  home?: boolean;
  text: string;
  picture?: { url: string; label: string };
  input: RefObject<HTMLTextAreaElement>;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onRemove: () => void;
  onPreview?: () => void;
  files: ReturnType<typeof useAiImageInput>;
  disabled?: boolean;
  hint: string;
  submitLabel?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const blocked = disabled || files.loading;
  const canSend = !blocked && (!!text.trim() || (home && !!picture));
  const choose = <Button variant={home ? 'ghost' : 'secondary'} disabled={blocked}
    data-testid="ai-add-image" onClick={() => picker.current?.click()}>
    <Icon name="image" size={18}/>{files.loading ? '读取中…' : '添加图片'}
  </Button>;
  return <div className={home ? 'home-composer' : 'ai-composer'}>
    <input ref={picker} type="file" hidden accept=".jpg,.jpeg,.png,.bmp,.webp" onChange={event => {
      if (event.target.files) void files.load(event.target.files);
      event.target.value = '';
    }}/>
    {picture ? <div className={home ? 'ai-picture home-reference' : 'ai-picture'} data-testid="ai-picture">
      <img src={picture.url} alt="待修改的图片" draggable={false}/>
      <div>
        <strong className="ellipsis" title={picture.label}>将修改 · {picture.label}</strong>
        <div className="ai-picture-actions">
          {!home && onPreview && <button type="button" disabled={blocked} onClick={onPreview} data-testid="ai-preview-picture">查看底图</button>}
          <button type="button" disabled={blocked} onClick={() => picker.current?.click()} data-testid="ai-replace-image">换图</button>
          <button type="button" disabled={blocked} onClick={onRemove} data-testid="ai-remove-image">移除</button>
        </div>
      </div>
    </div> : !home && <div className="ai-attach">{choose}<small>可拖入或粘贴图片</small></div>}
    <label className={home ? undefined : 'studio-field'}>
      {!home && <span>{picture ? '想怎么改？' : '想画什么？'}</span>}
      <textarea aria-label={picture ? '描述修改要求' : '描述刺绣图案'} ref={input} rows={4}
        data-testid={home ? 'home-prompt' : 'ai-composer-input'} value={text}
        placeholder={picture ? '例如，把花瓣改成蓝色，保留叶子' : '描述你想绣的图案，或添加图片…'}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            if (canSend) onSubmit();
          }
        }}/>
    </label>
    {home ? <div className="home-compose-actions">
      {!picture && choose}
      {picture && text.trim() && onPreview && <Button variant="ghost" disabled={blocked}
        data-testid="home-local-preview" onClick={onPreview} title="保留描述，在本机预览绣效，不调用 AI">本地预览</Button>}
      <span className="home-model">{hint}</span>
      <Button size="lg" variant="gold" disabled={!canSend} onClick={onSubmit} data-testid="home-start-ai">
        {submitLabel}<Icon name="arrowRight" size={18}/>
      </Button>
    </div> : <small className="composer-hint">{hint}</small>}
  </div>;
}
