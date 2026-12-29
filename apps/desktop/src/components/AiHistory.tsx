import { useLayoutEffect, useRef } from 'react';
import { aiRetryBlockReason, imageProvider } from '../state/aiDraftSlice';
import { assetUrl, versionError, type aiHistory } from '../state/aiCreation';
import { useWorkspace } from '../state/workspace';
import { Button } from './Controls';
import { Icon } from './Icons';

const statusLabels = {
  queued: '排队中', generating: '生成中', completed: '已完成',
  failed: '失败', cancelled: '已取消', adopted: '已加入',
};

export function AiHistory({ history, onReuse, disabled }: {
  history: ReturnType<typeof aiHistory>;
  onReuse(text: string): void;
  disabled: boolean;
}) {
  const { project, actions, aiDraft, aiProviderStatus, aiActiveCandidateId, aiBusy, aiLocalPreview, aiLocalBusy } = useWorkspace();
  const provider = imageProvider(aiProviderStatus);
  const sessions = project.aiWorkspace?.sessions ?? [];
  const { active, turns, byId } = history;
  const currentSession = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    currentSession.current?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [active?.id, turns[0]?.id]);

  return <aside className="creation-rail" aria-label="AI 会话与版本">
    <div className="creation-rail-head">
      <span>创作记录</span>
      <Button size="sm" onClick={() => actions.newAiSession()} data-testid="ai-new-session">
        <Icon name="plus" size={13} /> 新对话
      </Button>
    </div>
    {!!sessions.length && <div className="creation-session-list" aria-label="对话列表">
      {sessions.slice().reverse().map(session => {
        const current = session.id === active?.id;
        const draft = current ? aiDraft : aiDraft.saved?.get(session.id)?.draft;
        const description = draft?.prompt.trim() || (draft?.picture && project.design.assets[draft.picture.assetId]?.fileName);
        const title = !session.candidateIds.length && description ? description : session.title;
        return <button key={session.id} type="button" aria-pressed={current} ref={current ? currentSession : undefined}
          className={current ? 'creation-session is-active' : 'creation-session'}
          onClick={() => actions.selectAiSession(session.id)}>
          <span className="ellipsis" title={title}>{title}</span>
          <small>{!current && (draft?.prompt.trim() || (!session.candidateIds.length && draft?.picture)) ? '草稿'
            : session.candidateIds.length ? session.candidateIds.length + ' 版' : ''}</small>
        </button>;
      })}
    </div>}
    <div ref={list} className="creation-scroll">
      {!turns.length ? <p className="creation-muted">生成和修改的版本会保存在这里。点击缩略图预览，可从任意一版继续修改。</p>
        : <div className="creation-turns">
          {turns.map(turn => {
            const parent = turn.baseCandidateId && byId.get(turn.baseCandidateId);
            const issues = turn.versions.filter(({ candidate }) => candidate.status === 'failed' || candidate.status === 'cancelled');
            return <article key={turn.id} className="creation-turn" data-testid="ai-turn">
              <header>
                <span>{turn.intent === 'remove-background' ? '本地去背景' : turn.baseAssetId ? '修改图片' : '生成图片'}</span>
                {turn.intent !== 'remove-background' && <button className="ai-text-link" type="button"
                  disabled={!!aiLocalPreview} onClick={() => onReuse(turn.instruction)}>沿用描述</button>}
              </header>
              <details className="ai-instruction">
                <summary title={turn.instruction}><span className="ellipsis">{turn.instruction}</span></summary>
                <small>{turn.versions[0]?.candidate.execution === 'local' ? '本机处理' : turn.versions[0]?.candidate.modelId}</small>
              </details>
              <div className="creation-thumbs">
                {turn.versions.map(({ candidate, number }) => {
                  const url = assetUrl(project, candidate.outputAssetIds[0]);
                  const label = '第 ' + number + ' 版';
                  const selected = candidate.id === aiActiveCandidateId;
                  const status = !url && ['completed', 'adopted'].includes(candidate.status) ? '缺图' : statusLabels[candidate.status];
                  return <div key={candidate.id} className="ai-version">
                    <button type="button" aria-pressed={selected}
                      className={selected ? 'creation-thumb is-active' : 'creation-thumb'}
                      aria-label={label + ' · ' + status} onClick={() => actions.selectAiCandidate(candidate.id)} disabled={!url}
                      title={candidate.error?.message ?? label} data-testid="ai-version-thumb">
                      {url ? <img src={url} alt="" draggable={false} loading="lazy"/> : <span>{status}</span>}
                    </button>
                    <small>{label}</small>
                  </div>;
                })}
              </div>
              {parent && project.design.assets[parent.candidate.outputAssetIds[0] ?? '']?.dataBase64
                ? <button type="button" className="ai-text-link" title="预览修改前的版本"
                    onClick={() => actions.selectAiCandidate(parent.candidate.id)}>来自第 {parent.number} 版</button>
                : turn.baseAssetId && <button type="button" className="ai-text-link" disabled={disabled}
                    onClick={() => actions.openAiForAsset(turn.baseAssetId!)}>使用原图</button>}
              {issues.map(({ candidate, number }) => {
                const reason = aiRetryBlockReason(project, candidate, provider);
                const cancelled = candidate.status === 'cancelled';
                return <div key={candidate.id} className={cancelled ? 'ai-version-error is-cancelled' : 'ai-version-error'} data-testid="ai-version-error">
                  <span>{cancelled && !reason ? '已取消' : `第 ${number} 版 · ${versionError(candidate)}`}</span>
                  {reason ? <small>{reason}</small> : <button type="button" className="ai-text-link" data-testid="ai-retry-version"
                    disabled={disabled || aiBusy || aiLocalBusy || !!aiLocalPreview}
                    title="按原请求重新生成一张，结果只加入创作记录"
                    onClick={() => void actions.retryAiCandidate(candidate.id, true)}>仅重试第 {number} 版</button>}
                </div>;
              })}
            </article>;
          })}
        </div>}
    </div>
  </aside>;
}
