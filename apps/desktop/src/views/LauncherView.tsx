import { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../state/workspace';
import { pendingImports } from '../state/pendingImports';
import { Button } from '../components/Controls';
import { Fade } from '../components/Motion';
import { Icon } from '../components/Icons';
import { ThemePicker } from '../components/ThemePicker';
import type { RecentEntry, ImageSourcePayload } from '../shared/contracts';
import { ModelSetupDialog } from '../components/ModelSetupDialog';
import { BadgeArt, examples, withExample } from '../components/artwork/PromptExamples';
import { badgeArtwork } from '../lib/localFile';
import { AiComposer } from '../components/AiComposer';
import { useArtworkInput } from '../state/useArtworkInput';
import { imageProvider } from '../state/aiDraftSlice';

const brandLogo = new URL('../assets/dadastitch-logo.svg', import.meta.url).href;
const SOURCE_LABEL = { ai: 'AI 创作', import: '导入', blank: '画布' };

function recentMeta(entry: RecentEntry): string {
  if (entry.missing) return '文件已移动或删除';
  const parts = [entry.sourceLabel ? SOURCE_LABEL[entry.sourceLabel] : '项目'];
  if (typeof entry.objectCount === 'number') parts.push(`${entry.objectCount} 个对象`);
  const date = new Date(entry.modifiedAt);
  if (Number.isFinite(date.getTime())) parts.push(date.toLocaleDateString('zh-CN'));
  return parts.join(' · ');
}

function RecentThumb({ entry }: { entry: RecentEntry }): JSX.Element {
  const [failed, setFailed] = useState<string>();
  const src = typeof entry.thumbnailDataUrl === 'string' ? entry.thumbnailDataUrl : undefined;
  // Older summaries stored a dashed empty canvas as an actual SVG.
  const legacyBlank = src?.startsWith('data:image/svg+xml') && src.includes('stroke%3D%22%233b4654%22') && src.includes('stroke-dasharray');
  if (!entry.missing && src?.startsWith('data:image/') && src !== failed && !legacyBlank) {
    return <img src={src} alt="" className="home-thumb-img" onError={() => setFailed(src)} />;
  }
  return (
    <span className="home-thumb-placeholder" role="img" aria-label="暂无预览" title="暂无预览">
      <Icon name="image" size={22} />
    </span>
  );
}

function RecentCard({ entry, disabled, onRemove }: {
  entry: RecentEntry; disabled: boolean; onRemove?: () => void;
}): JSX.Element {
  const { actions } = useWorkspace();
  return (
    <article>
      <button type="button" disabled={disabled || entry.missing} onClick={() => void actions.openRecent(entry.filePath)}>
        <span className="home-thumb"><RecentThumb entry={entry}/></span>
        <strong className="ellipsis" title={entry.name}>{entry.name}</strong>
        <small className="ellipsis">{recentMeta(entry)}</small>
      </button>
      <button type="button" className="home-remove" aria-label={'从最近作品移除 ' + entry.name}
        title="从最近作品移除" onClick={() => {
          onRemove?.();
          void actions.removeRecent(entry.filePath);
        }}><Icon name="cross"/></button>
    </article>
  );
}

function RecentDrawer({ disabled, onClose }: { disabled: boolean; onClose: () => void }): JSX.Element {
  const { recent } = useWorkspace();
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const keyword = query.trim().toLowerCase();
  const matches = recent.filter(entry => entry.name.toLowerCase().includes(keyword));
  const focusSearch = () => input.current?.focus({ preventScroll: true });
  const filter = (value: string) => {
    setQuery(value);
    results.current?.scrollTo(0, 0);
  };
  const clear = () => { filter(''); focusSearch(); };

  return (
    <div className="modal-backdrop recent-backdrop" onMouseDown={event => {
      if (event.target === event.currentTarget) onClose();
    }} onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose();
    }}>
      <section role="dialog" aria-modal="true" aria-label="全部最近作品" className="recent-drawer">
        <header>
          <h2>最近作品</h2>
          <span role="status">{keyword ? `找到 ${matches.length} 件` : `共 ${recent.length} 件`}</span>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭最近作品"><Icon name="cross" size={20}/></button>
        </header>
        <div className="recent-search">
          <Icon name="search" size={18}/>
          <input ref={input} data-autofocus aria-label="按作品名称筛选" placeholder="按作品名称筛选"
            value={query} onChange={event => filter(event.target.value)} />
          {query && <button type="button" className="icon-btn" onClick={clear} aria-label="清空筛选"><Icon name="cross"/></button>}
        </div>
        {matches.length ? (
          <div className="home-gallery recent-results" ref={results}>
            {matches.map(entry => <RecentCard key={entry.filePath} entry={entry} disabled={disabled} onRemove={focusSearch}/>)}
          </div>
        ) : (
          <div className="recent-empty">
            <Icon name={recent.length ? 'search' : 'folder'} size={32}/>
            <strong>{recent.length ? '没有匹配的作品' : '暂无最近作品'}</strong>
            {recent.length > 0 && <button type="button" className="link-btn" onClick={clear}>清空筛选</button>}
          </div>
        )}
      </section>
    </div>
  );
}

export function HelpDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const { actions, busy, hasOpenProject, shell } = useWorkspace();
  const resume = hasOpenProject && shell.screen === 'launcher';
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal modal--compact" role="dialog" aria-modal="true" aria-label="帮助" data-testid="help-dialog">
        <header className="modal-head">
          <div>
            <h3>帮助 · 第一次做刺绣</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <Icon name="cross" />
          </button>
        </header>
        <div className="modal-body">
          <div className="home-help-list">
            <div>
              <strong>绣一个名字</strong>
              <span>从首页打开「空白画布」，点左侧「绣字」。输入一行文字，调好字高，点「添加绣字」。选中绣字后，可在右侧「属性」点「编辑绣字」或「批量姓名贴」。</span>
            </div>
            <div>
              <strong>用图片做图案</strong>
              <span>首页点「体验本地制版」或「导入文件」，可先在「高级试调」对照针法，再点「加入画布」。AI 生成图片后可「调整分区」或直接「加入画布」。</span>
            </div>
            <div>
              <strong>保存项目，下次接着改</strong>
              <span>回到「首页」可点「继续编辑」返回当前项目。关闭项目前按 Ctrl+S 保存为 .aemb，下次用「打开项目」恢复编辑。未采用的导入预览不会随项目保存。</span>
            </div>
            <div>
              <strong>检查针迹，导出上机文件</strong>
              <span>画布自动生成针迹后，点「播放绣程」看顺序。用「质检」定位问题，修复阻断项后重新质检。核对警告，再点右上角「导出 DST」。</span>
              <span>DST 不保存实际线色，请保留换线单。导出后查看回读结果，量产前用实际面料试绣。</span>
            </div>
            <details>
              <summary className="link-btn">怎样把多张图片组合成一幅绣版？</summary>
              <span>在「导入」页拖入多张图片，点选只切换预览。先加入第一张，再点「继续添加」选下一张，检查组合绣效后点「追加到画布」。同一素材重新试调后可「更新此图案」。图案可能重叠，请检查位置、绣序和局部针密度。</span>
            </details>
            <details>
              <summary className="link-btn">为什么有时看不到金色圆框？</summary>
              <span>正方形画布使用棉麻绣效，且针迹能完整放进圆内时才显示圆框。打开网格或走线也会隐藏圆框。装饰不影响导出，上机前请单独核对实际绣框。</span>
            </details>
            <details>
              <summary className="link-btn">导入机器文件后，怎么加字？</summary>
              <span>先保留原文件，再点「预览转换为对象」。确认转换并采用后即可加字。转换会重新生成针迹，请重新质检并试绣。</span>
            </details>
            <details>
              <summary className="link-btn">快捷键</summary>
              <span>画布上按 Ctrl+Z 撤销，Ctrl+Shift+Z 重做，空格播放或暂停绣程，Ctrl+E 打开导出窗口。</span>
              <span>在 AI 输入框中按 Ctrl+Enter 提交内容。</span>
            </details>
          </div>
        </div>
        <footer className="modal-foot">
          {!hasOpenProject && (
            <Button variant="ghost" disabled={busy !== null} onClick={() => {
              onClose();
              void actions.createProject({ name: '示例项目', widthMm: 120, heightMm: 120 }, true);
            }}>新建示例项目</Button>
          )}
          <Button variant="primary" disabled={resume && busy === 'open'} onClick={() => {
            onClose();
            if (resume) actions.enterWorkbench();
          }}>{resume ? '继续编辑' : '知道了'}</Button>
        </footer>
      </div>
    </div>
  );
}

function HomeMenu({ onSetup, installer }: { onSetup: () => void; installer?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dismiss = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      const target = event.target;
      // The appearance list is portalled to the document body.
      if (target instanceof Element && !root.current?.contains(target) && !target.closest('.select-popup')) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  return <div ref={root} className="home-menu" onKeyDown={event => {
    if (open && event.key === 'Escape') { event.preventDefault(); dismiss(); }
  }}>
    <button ref={trigger} type="button" className="icon-btn" data-testid="home-menu" aria-label="更多选项"
      aria-controls="home-options" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Icon name="menu" size={20}/>
    </button>
    <div id="home-options" className="home-options" hidden={!open}>
      <ThemePicker expanded/>
      <button type="button" onClick={() => { dismiss(); onSetup(); }}><Icon name="settings"/>AI 设置</button>
      <button type="button" onClick={() => { dismiss(); window.dispatchEvent(new Event('aemb:help')); }}><Icon name="help"/>帮助</button>
      {installer && <a href={installer} download title="下载 Windows x64 安装包" aria-label="下载桌面版（Windows x64）"
        data-testid="desktop-download" onClick={dismiss}><Icon name="download"/>下载桌面版</a>}
    </div>
  </div>;
}

export function LauncherView(): JSX.Element {
  const state = useWorkspace();
  const { recent, busy, project, dirty, actions, aiProviderStatus, hasOpenProject, filePath, aiBusy } = state;
  const [prompt, setPrompt] = useState('');
  const [reference, setReference] = useState<ImageSourcePayload>();
  const [modelDialogOpen, setModelDialogOpen] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [listView, setListView] = useState(false);
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const source = useRef<HTMLSpanElement>(null);
  const [sampleIndex, setSampleIndex] = useState(1);
  const sample = examples[sampleIndex]!;
  const cycle = (step: number) => setSampleIndex(i => (i + step + examples.length) % examples.length);
  const fillPrompt = (index: number) => {
    setSampleIndex(index);
    setPrompt(current => withExample(current, examples[index]!.prompt));
    input.current?.focus();
  };
  const provider = imageProvider(aiProviderStatus);
  const example = examples.find(e => e.prompt === prompt.trim());
  const options = (name: string) => ({ name: name.trim().slice(0, 40) || '未命名设计', widthMm: 120, heightMm: 120 });
  const files = useArtworkInput({
    enabled: !busy && !loading && !modelDialogOpen && !recentOpen,
    onImage: image => { setReference(image); input.current?.focus(); },
    onProject: file => void actions.openProject(file),
    onImport: picked => void actions.startNewProject(options(picked.fileName.replace(/\.[^.]+$/, '')), 'import', { picked }),
  });
  const disabled = busy !== null || loading || files.loading;
  const text = prompt.trim();
  const setup = !!text && !provider;
  const start = (localOnly = false) => {
    if (disabled || (!text && !reference)) return;
    if (setup && !localOnly) { setModelDialogOpen(true); return; }
    void actions.startNewProject(options(example?.name || text.split(/[，。\n]/)[0]!.slice(0, 18) || reference?.fileName.replace(/\.[^.]+$/, '') || ''), 'ai',
      { prompt: text, providerId: localOnly ? undefined : provider?.id, reference });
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

  return <div className={'home' + (files.dragging ? ' is-dragging' : '')} data-testid="launcher">
    <header className="home-header">
      <img className="home-brand" src={brandLogo} alt="DaDaStitch" />
      {hasOpenProject && (
        <button type="button" className="home-resume" data-testid="home-resume" disabled={busy === 'open' || loading || files.loading}
          onClick={actions.enterWorkbench}>
          <strong>继续编辑</strong>
          <span className="ellipsis" title={project.design.metadata.name}>{project.design.metadata.name}</span>
          <small>{busy === 'save' ? '保存中…' : busy === 'digitize' ? '制版中…' : busy === 'quality' ? '质检中…'
            : aiBusy ? '生成中…' : dirty || !filePath ? '未保存' : pendingImports(state).length ? '预览未保存' : '已保存'}</small>
          <Icon name="arrowRight" size={17}/>
        </button>
      )}
      <div className="home-links">
        <Button variant="ghost" disabled={disabled} onClick={() => void actions.openProject()}><Icon name="folder"/>打开项目</Button>
        <HomeMenu installer={state.appInfo?.desktopInstaller} onSetup={() => setModelDialogOpen(true)}/>
      </div>
    </header>
    <main className="home-content">
      <section className="home-create" aria-label="开始新设计">
        <div className="home-intro">
          <div className="home-eyebrow">刺绣创作室</div>
          <h1>今天想绣点什么？</h1>
          <AiComposer home input={input} files={files} text={prompt} onChange={setPrompt} disabled={disabled}
            picture={reference && { label: reference.fileName, url: 'data:' + reference.mime + ';base64,' + reference.dataBase64 }}
            onRemove={() => setReference(undefined)} onSubmit={() => start()} onPreview={() => start(true)}
            hint={reference && !text ? '本地预览' : provider?.synthetic ? '演示模式' : provider ? 'AI 创作' : '未设置 AI'}
            submitLabel={setup ? '设置 AI' : !reference ? '生成图片' : text ? '修改图片' : '查看图片'}/>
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
          {recent.length > 0 && (
            <button type="button" className="gallery-all" aria-haspopup="dialog" aria-expanded={recentOpen}
              onClick={() => setRecentOpen(true)}>查看全部<Icon name="chevronRight" size={16}/></button>
          )}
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
          )) : recent.slice(0, 3).map(entry => <RecentCard key={entry.filePath} entry={entry} disabled={disabled}/>)}
        </div>
      </section>
    </main>
    {files.dragging && <div className="home-drop">松开以添加图片或打开文件</div>}
    <Fade>{recentOpen && <RecentDrawer disabled={disabled} onClose={() => setRecentOpen(false)}/>}</Fade>
    <Fade>{modelDialogOpen && <ModelSetupDialog onClose={() => setModelDialogOpen(false)}/>}</Fade>
  </div>;
}
