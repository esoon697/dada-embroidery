import { useRef, useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { Button } from '../components/Controls';
import { Fade } from '../components/Motion';
import { Icon } from '../components/Icons';
import type { RecentEntry, ImageSourcePayload } from '../shared/contracts';
import { ModelSetupDialog } from '../components/ModelSetupDialog';
import { BadgeArt, examples } from '../components/artwork/PromptExamples';
import { badgeArtwork, readArtwork } from '../lib/localFile';

const brandLogo = new URL('../assets/dadastitch-logo.svg', import.meta.url).href;
const SOURCE_LABEL: Record<string, string> = { ai: 'AI 创作', import: '导入', blank: '空白' };

function recentMeta(entry: RecentEntry): string {
  const parts: string[] = [];
  if (entry.widthMm && entry.heightMm) parts.push(`${entry.widthMm}×${entry.heightMm} mm`);
  if (typeof entry.objectCount === 'number') parts.push(`${entry.objectCount} 个对象`);
  if (entry.sourceLabel) parts.push(SOURCE_LABEL[entry.sourceLabel] ?? '项目');
  return parts.join(' · ') || '项目';
}

function recentStatus(entry: RecentEntry): string {
  if (entry.missing) return '文件已移动或删除';
  if (typeof entry.hasPlan === 'boolean') return entry.hasPlan ? '已生成针迹' : '待制版';
  return '';
}

function RecentThumb({ entry }: { entry: RecentEntry }): JSX.Element {
  if (entry.thumbnailDataUrl) {
    return <img src={entry.thumbnailDataUrl} alt="" className="home-thumb-img" />;
  }
  return (
    <span className="home-thumb-placeholder">
      <Icon name="image" size={22} />
      {entry.widthMm && entry.heightMm ? <small>{entry.widthMm}×{entry.heightMm}</small> : null}
    </span>
  );
}

export function HelpDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const state = useWorkspace();
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal modal--compact" role="dialog" aria-modal="true" aria-label="帮助" data-testid="help-dialog">
        <header className="modal-head">
          <div>
            <h3>帮助</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="cross" />
          </button>
        </header>
        <div className="modal-body">
          <div className="home-help-list">
            <div><strong>创建图案</strong><span>用 AI 生图、导入文件，或在空白画布上直接绘制。</span></div>
            <div><strong>预处理</strong><span>自动试算绣效，调整颜色和细节，满意后点「采用绣版」。</span></div>
            <div><strong>制版与导出</strong><span>切换到「针迹」精修或播放，点击「质检」定位问题，通过检查后导出 DST。</span></div>
            <div><strong>快捷键</strong><span>Ctrl+S 保存 · Ctrl+Z 撤销 · Ctrl+Enter 提交 · Space 播放针迹。</span></div>
          </div>
          <div className="home-help-footer">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onClose();
                void state.actions.createProject({ name: '示例项目', widthMm: 120, heightMm: 120 }, true);
              }}
            >
              加载示例模板
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LauncherView(): JSX.Element {
  const { recent, busy, project, dirty, actions, aiProviderStatus, aiSelectedProviderId } = useWorkspace();
  const [prompt, setPrompt] = useState('');
  const [reference, setReference] = useState<ImageSourcePayload>();
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const source = useRef<HTMLSpanElement>(null);
  const [sampleIndex, setSampleIndex] = useState(1);
  const [listView, setListView] = useState(false);
  const sample = examples[sampleIndex]!;
  const cycle = (step: number) => setSampleIndex(i => (i + step + examples.length) % examples.length);
  const fillPrompt = (index: number) => {
    setSampleIndex(index);
    setPrompt(examples[index]!.prompt);
    input.current?.focus();
  };
  const disabled = busy !== null || loading;
  const providers = aiProviderStatus?.providers.filter(p => p.configured &&
    (reference ? p.capabilities.imageEdit : p.capabilities.textToImage)) ?? [];
  const provider = providers.find(p => p.id === aiSelectedProviderId) ?? providers.find(p => !p.synthetic) ?? providers[0];
  const example = examples.find(e => e.prompt === prompt.trim());
  const options = (name: string) => ({ name: name.trim().slice(0, 40) || '未命名设计', widthMm: 120, heightMm: 120 });
  const start = () => {
    if (disabled) return;
    void actions.startNewProject(options(example?.name || prompt.split(/[，。\n]/)[0]!.slice(0, 18)), 'ai',
      { prompt: prompt.trim(), providerId: provider?.id, reference });
  };
  const load = async (file: File, asReference = false) => {
    if (disabled) return;
    setLoading(true);
    try {
      if (!asReference && /\.aemb$/i.test(file.name)) {
        await actions.openProject(file);
        return;
      }
      const picked = await readArtwork(file);
      if (asReference) {
        if (picked.kind !== 'image') throw new Error('请选择 PNG、JPEG、WebP 或 BMP 图片作为参考。');
        setReference(picked);
        input.current?.focus();
      } else await actions.startNewProject(options(file.name.replace(/\.[^.]+$/, '')), 'import', { picked });
    } catch (error) {
      actions.notify('error', (error as Error).message);
    } finally { setLoading(false); }
  };
  const localExample = async () => {
    const svg = source.current?.querySelector('svg');
    if (!svg || disabled) return;
    setLoading(true);
    try {
      const picked = await badgeArtwork(svg, sample.name);
      await actions.startNewProject(options(sample.name), 'import', { picked });
    } catch { actions.notify('error', '示例读取失败，请重试。'); }
    finally { setLoading(false); }
  };

  return <div className={'home' + (dragging ? ' is-dragging' : '')} data-testid="launcher"
    onDragOver={event => { event.preventDefault(); setDragging(true); }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
    onDrop={event => {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer.files[0];
      if (file && !modelDialogOpen) void load(file);
    }}>
    <header className="home-header">
      <img className="home-brand" src={brandLogo} alt="DaDaStitch" />
      <div className="home-links">
        <Button variant="ghost" disabled={disabled} onClick={() => void actions.openProject()}><Icon name="folder"/>打开项目</Button>
        <Button variant="ghost" onClick={() => setModelDialogOpen(true)}><Icon name="settings"/>设置</Button>
        <Button variant="ghost" onClick={() => window.dispatchEvent(new Event('aemb:help'))}><Icon name="help"/>帮助</Button>
      </div>
    </header>
    <main className="home-content">
      {dirty && <button className="home-resume" onClick={actions.enterWorkbench}>继续编辑「{project.design.metadata.name}」 · 未保存</button>}
      <section className="home-create" aria-label="开始新设计">
        <div className="home-intro">
          <div className="home-eyebrow">刺绣创作室</div>
          <h1>今天想绣点什么？</h1>
          <div className="home-composer">
            <textarea aria-label="描述刺绣图案" data-testid="home-prompt" value={prompt} ref={input}
              placeholder={reference ? '想对参考图做哪些修改？' : '描述你的图案，或添加一张参考图…'}
              onChange={event => setPrompt(event.target.value)}
              onKeyDown={event => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); start(); }
              }}/>
            <div className="home-compose-actions">
              <input ref={picker} type="file" hidden accept=".jpg,.jpeg,.png,.bmp,.webp" onChange={event => {
                const file = event.target.files?.[0];
                if (file) void load(file, true);
                event.target.value = '';
              }}/>
              {reference ? <button className="home-reference" title="移除参考图" onClick={() => setReference(undefined)}>
                <img src={'data:' + reference.mime + ';base64,' + reference.dataBase64} alt="参考图"/>
                <span className="ellipsis">{reference.fileName}</span><Icon name="cross"/>
              </button> : <Button variant="ghost" disabled={disabled} onClick={() => picker.current?.click()}><Icon name="image" size={20}/>添加参考图</Button>}
              <span className="home-model">{!provider ? '未配置图像模型' : provider.synthetic ? '演示模式' : 'AI 已就绪'}</span>
              <Button size="lg" disabled={disabled} variant="gold" onClick={start} data-testid="home-start-ai">
                开始创作 <Icon name="arrowRight" size={18}/>
              </Button>
            </div>
          </div>
          <div className="home-shortcuts">
            <button data-testid="home-start-import" disabled={disabled} onClick={() => void actions.startNewProject(options(''), 'import')}>
              <Icon name="folder" size={21}/> 导入文件
            </button>
            <i/>
            <button data-testid="home-start-blank" disabled={disabled} onClick={() => void actions.startNewProject(options(''), 'blank')}>
              <Icon name="pen" size={21}/> 空白画布
            </button>
          </div>
        </div>
        <div className="home-examples">
          <button type="button" className="home-hoop" title={'填入示例描述 · ' + sample.name}
            data-testid={'example-' + sample.key} aria-label={'填入示例描述 · ' + sample.name}
            onClick={() => fillPrompt(sampleIndex)}>
            <span className="sample-design" aria-hidden="true">
              {examples.map(item => (
                <span key={item.key} className={'sample-art sample-' + item.key + (item === sample ? ' is-active' : '')}/>
              ))}
            </span>
          </button>
          {/* Keep fabric, lighting and decorative stitches out of the local digitizer. */}
          <span ref={source} hidden><BadgeArt item={sample}/></span>
          <div className="sample-nav">
            <button type="button" aria-label="上一个示例" onClick={() => cycle(-1)}><Icon name="chevronLeft"/></button>
            <strong aria-live="polite"><span key={sample.key}>{sample.name}</span></strong>
            <button type="button" className="example-open" disabled={disabled} onClick={() => void localExample()}
              aria-label={'用「' + sample.name + '」体验本地制版'} data-testid="home-local-example">
              体验本地制版 <Icon name="arrowRight" size={18}/>
            </button>
            <button type="button" aria-label="下一个示例" onClick={() => cycle(1)}><Icon name="chevronRight"/></button>
          </div>
        </div>
      </section>
      <section className="home-recent" aria-label={recent.length ? '最近作品' : '灵感示例'}>
        <header>
          <h2>{recent.length ? '最近作品' : '灵感示例'}</h2>
          <div className="gallery-mode" role="group" aria-label="排列方式">
            <button aria-pressed={!listView} aria-label="网格视图" onClick={() => setListView(false)}><Icon name="grid"/></button>
            <button aria-pressed={listView} aria-label="列表视图" onClick={() => setListView(true)}><Icon name="list"/></button>
          </div>
        </header>
        <div className={'home-gallery' + (listView ? ' is-list' : '')}>
          {recent.length === 0 ? examples.map((item, index) => (
            <article key={item.key}>
              <button onClick={() => fillPrompt(index)}>
                <span className={'home-thumb sample-' + item.key}/>
                <strong>{item.name}</strong>
                <small>填入示例描述</small>
                <Icon name="arrowRight" size={18}/>
              </button>
            </article>
          )) : recent.map(entry => (
            <article key={entry.filePath}>
              <button disabled={disabled || entry.missing} onClick={() => void actions.openRecent(entry.filePath)}>
                <span className="home-thumb"><RecentThumb entry={entry}/></span>
                <strong className="ellipsis">{entry.name}</strong>
                <small>{entry.missing ? recentStatus(entry) : recentMeta(entry) + ' · ' + new Date(entry.modifiedAt).toLocaleDateString('zh-CN')}</small>
              </button>
              <button className="home-remove" aria-label={'从最近作品移除 ' + entry.name}
                title="从最近作品移除" onClick={() => void actions.removeRecent(entry.filePath)}><Icon name="cross"/></button>
            </article>
          ))}
        </div>
      </section>
    </main>
    {dragging && <div className="home-drop">松开以打开文件</div>}
    <Fade>{modelDialogOpen && <ModelSetupDialog onClose={() => setModelDialogOpen(false)}/>}</Fade>
  </div>;
}
