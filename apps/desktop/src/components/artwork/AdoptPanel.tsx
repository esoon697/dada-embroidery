import { useEffect, useMemo, useState } from 'react';
import { hasSourceObjects } from '../../application/CreationHandoffService';
import { RegionPairing } from './RegionPairing';
import { previewArtworkCommit, type RegionLink } from '../../application/ArtworkCommitService';
import { useWorkspace } from '../../state/workspace';
import { Badge, Button, Toggle } from '../Controls';
import { Icon } from '../Icons';
import { useLeaving } from '../Motion';
import { formatNumber } from '../../lib/format';
import type { ArtworkSource } from '../../state/artworkTypes';

type AdoptMode = 'append' | 'replace' | 'update';

function modeLabel(mode: AdoptMode, hasExisting: boolean, hasPattern: boolean): string {
  if (mode === 'update') return '更新此素材的画布对象';
  if (mode === 'replace') return '替换当前画布…';
  if (!hasExisting && !hasPattern) return '创建对象';
  return hasExisting ? '作为新对象追加' : '追加为新对象';
}

export function AdoptPanel({ source, onClose }: { source: ArtworkSource; onClose: () => void }): JSX.Element | null {
  const state = useWorkspace();
  const leaving = useLeaving();
  const candidate = source.candidate;
  const hasPattern = state.project.design.objects.length > 0;
  const adoptedBefore = hasSourceObjects(state.project, source);
  const defaultMode: AdoptMode = adoptedBefore ? 'update' : 'append';
  const [mode, setMode] = useState<AdoptMode>(defaultMode);
  const [confirmedPreview, setConfirmedPreview] = useState<ReturnType<typeof previewArtworkCommit> | null>(null);
  const [choices, setChoices] = useState<{ candidate: typeof candidate; project: typeof state.project; links: RegionLink[] } | null>(null);
  const regionLinks = mode === 'update' && choices && choices.candidate === candidate && choices.project === state.project
    ? choices.links : undefined;

  useEffect(() => {
    setMode(defaultMode);
    setConfirmedPreview(null);
  }, [source.id, candidate?.digest, state.project.design.revision, defaultMode]);

  useEffect(() => {
    if (leaving) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.target instanceof HTMLSelectElement && event.target.getAttribute('aria-expanded') === 'true') return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [onClose, leaving]);

  const preview = useMemo(() => {
    if (!candidate) return null;
    return previewArtworkCommit(state.project, {
      sourceId: source.id,
      objects: candidate.objects,
      mode,
      regionLinks,
      adoptedIdsFallback: source.adopted?.objectIds,
    });
  }, [candidate, mode, regionLinks, source.adopted?.objectIds, source.id, state.project]);

  if (!candidate || !preview) return null;

  const removedManual = preview.manualObjectIds.filter(id => preview.removedObjectIds.includes(id)).length;
  const manualNames = preview.manualObjectIds
    .map((id) => {
      const design = state.project.design.objects.find((object) => object.id === id);
      const emb = state.project.embroidery.objects.find((item) => item.designObjectId === id);
      if (!design) return null;
      return `${design.name}${emb?.manuallyEdited ? '（手调）' : ''}`;
    })
    .filter(Boolean)
    .slice(0, 4);

  const options: AdoptMode[] = [];
  if (adoptedBefore) options.push('update');
  options.push('append');
  if (hasPattern) options.push('replace');

  const confirmNeeded = preview.requiresManualConfirmation;
  const confirmedManual = confirmedPreview === preview;
  const commitDisabled = preview.lockedAffected > 0 || source.status === 'processing' || (confirmNeeded && !confirmedManual);
  const onCommit = (): void => {
    const ok = state.actions.commitArtworkSource(source.id, mode, { confirmManual: confirmedManual, regionLinks });
    if (ok) onClose();
  };

  return (
    <div
      className="modal-backdrop studio-adopt-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal modal--compact studio-adopt-modal" role="dialog" aria-modal="true" aria-labelledby="adopt-title">
        <header className="modal-head">
          <div>
            <h3 id="adopt-title">确认画布变化 · {source.name}</h3>
            <p>{candidate.kind === 'embroidery'
              ? '将原文件中的连续针迹转为开放平针路径。机器事件和手修不会转入对象，原文件仍保存在项目中。'
              : '核对对象变化和手工设置，再确认加入方式。'}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭采用面板">
            <Icon name="cross" />
          </button>
        </header>
        <div className="modal-body studio-adopt-body">
          <div className="studio-adopt-preview">
            <div>
              <span className="studio-kicker">当前画布</span>
              <strong>{formatNumber(state.project.design.objects.length)} 个对象</strong>
              <small>{hasPattern ? `修订 r${state.project.design.revision}` : '空画布'}</small>
            </div>
            <Icon name="chevronRight" size={18} />
            <div>
              <span className="studio-kicker">本次预览</span>
              <strong>{formatNumber(candidate.objects.length)} 个对象 · {formatNumber(candidate.palette.length)} 色</strong>
              <small>{candidate.kind === 'raster-trace' ? '图片描摹' : candidate.kind === 'ai-svg' ? 'AI 候选' : candidate.kind === 'svg' ? 'SVG 规范化' : candidate.kind === 'embroidery' ? '原始针迹转平针' : '示例矢量'}</small>
            </div>
          </div>

          {candidate.kind === 'embroidery' && candidate.previewSvg && (
            <img className="machine-conversion-preview" alt="平针路径预览" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(candidate.previewSvg)}`} />
          )}

          <div className="studio-adopt-modes" role="radiogroup" aria-label="采用方式">
            {options.map((option) => {
              const active = option === mode;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={active ? 'studio-choice is-active' : 'studio-choice'}
                  onClick={() => {
                    setMode(option);
                    setChoices(null);
                    setConfirmedPreview(null);
                  }}
                >
                  <span className="studio-choice-dot" />
                  <span>
                    <strong>{modeLabel(option, adoptedBefore, hasPattern)}</strong>
                    <small>
                      {option === 'update'
                        ? '按来源匹配。位图按轮廓、位置与原色识别区域，保留匹配对象的手调线色和针法。'
                        : option === 'append'
                          ? '只新增对象并赋予默认针法与绣线建议，现有图案与制版设置保持原样。'
                          : '移除画布上所有对象及其设置，只保留本次预览的图案。此操作可撤销。'}
                    </small>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="studio-adopt-impact">
            <span className="studio-kicker">影响摘要</span>
            <div className="studio-impact-grid">
              <div className="studio-impact-cell is-add"><strong>{formatNumber(preview.added)}</strong><span>新增对象</span></div>
              <div className="studio-impact-cell is-update"><strong>{formatNumber(preview.updated)}</strong><span>轮廓或颜色变化</span></div>
              <div className="studio-impact-cell"><strong>{formatNumber(preview.unchanged)}</strong><span>保持不变</span></div>
              <div className="studio-impact-cell is-remove"><strong>{formatNumber(preview.removed)}</strong><span>移除对象</span></div>
            </div>
          </div>

          {preview.pairing && <RegionPairing pairing={preview.pairing} project={state.project}
            paths={candidate.objects} links={regionLinks ?? []} onChange={links => {
              setConfirmedPreview(null);
              setChoices({ project: state.project, candidate, links });
            }} />}

          {preview.lockedAffected > 0 ? (
            <div className="studio-manual-warning" role="alert">
              <strong>无法更新 · 将改动 {preview.lockedAffected} 个锁定对象</strong>
              <p>请取消本次更新，在对象列表中解锁后再试。</p>
            </div>
          ) : confirmNeeded ? (
            <div className="studio-manual-warning">
              <div className="studio-warning-title">
                <Icon name="alert" size={15} />
                <strong>将影响 {formatNumber(preview.manualAffected)} 个已手动修改的刺绣对象</strong>
              </div>
              <p>
                {manualNames.join('、')}{preview.manualAffected > manualNames.length ? ` 等 ${preview.manualAffected} 个` : ''}。
                {removedManual > 0 ? `其中 ${removedManual} 个对象将被移除，手调线色和针法会一同移除。` : '更新轮廓后保留手调线色和针法。'}
              </p>
              <Toggle
                checked={confirmedManual}
                onChange={checked => setConfirmedPreview(checked ? preview : null)}
                label="我已核对这些变化，同意继续"
              />
            </div>
          ) : null}

          {candidate.warnings.length > 0 ? (
            <div className="studio-inline-notes">
              <span className="studio-kicker">处理提示</span>
              <ul>
                {candidate.warnings.slice(0, 4).map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </div>
          ) : null}
        </div>
        <footer className="modal-foot studio-adopt-foot">
          <span className="muted small">
            {adoptedBefore && mode === 'update'
              ? '轮廓或针法变化后，需要更新针迹才能导出。'
              : mode === 'replace'
                ? '替换会保存新版本，可在版本历史中回退。'
                : '提交后留在画布编辑，新对象自动选中并出现快捷工具栏。'}
          </span>
          <div className="button-row">
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="gold" onClick={onCommit} disabled={commitDisabled} data-autofocus={!commitDisabled ? true : undefined}>
              <Icon name="check" /> {mode === 'update' ? '确认更新' : mode === 'replace' ? '确认替换' : '确认加入'}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
