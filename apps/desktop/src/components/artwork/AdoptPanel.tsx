import { useEffect, useMemo, useState } from 'react';
import { previewArtworkCommit } from '../../application/ArtworkCommitService';
import { useWorkspace } from '../../state/workspace';
import { Badge, Button, Toggle } from '../Controls';
import { Icon } from '../Icons';
import { formatNumber } from '../../lib/format';
import type { ArtworkSource } from '../../state/artworkTypes';

type AdoptMode = 'append' | 'replace' | 'update';

function modeLabel(mode: AdoptMode, hasExisting: boolean, adoptedBefore: boolean, hasPattern: boolean): string {
  if (mode === 'update') return adoptedBefore ? '更新此素材已加入画布的部分' : '更新此素材已加入画布的部分';
  if (mode === 'replace') return '替换当前画布…';
  if (!hasExisting && !hasPattern) return '创建对象';
  return hasExisting ? '作为新对象追加' : '追加为新对象';
}

export function AdoptPanel({ source, onClose }: { source: ArtworkSource; onClose: () => void }): JSX.Element | null {
  const state = useWorkspace();
  const candidate = source.candidate;
  const hasPattern = state.project.design.objects.length > 0;
  const adoptedBefore = Boolean(source.adopted);
  const defaultMode: AdoptMode = adoptedBefore ? 'update' : 'append';
  const [mode, setMode] = useState<AdoptMode>(defaultMode);
  const [confirmedManual, setConfirmedManual] = useState(false);

  useEffect(() => {
    setMode(defaultMode);
    setConfirmedManual(false);
  }, [source.id, defaultMode]);

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [onClose]);

  const preview = useMemo(() => {
    if (!candidate) return null;
    return previewArtworkCommit(state.project, {
      sourceId: source.id,
      objects: candidate.objects,
      mode,
      adoptedIdsFallback: source.adopted?.objectIds,
    });
  }, [candidate, mode, source.adopted?.objectIds, source.id, state.project]);

  if (!candidate || !preview) return null;

  const manualNames = preview.manualObjectIds
    .map((id) => {
      const design = state.project.design.objects.find((object) => object.id === id);
      const emb = state.project.embroidery.objects.find((item) => item.designObjectId === id);
      if (!design) return null;
      return `${design.name}${emb?.manuallyEdited ? '（已手工改针法）' : ''}`;
    })
    .filter(Boolean)
    .slice(0, 4);

  const options: AdoptMode[] = [];
  if (adoptedBefore) options.push('update');
  options.push('append');
  if (hasPattern) options.push('replace');

  const confirmNeeded = preview.requiresManualConfirmation;
  const commitDisabled = source.status === 'processing' || (confirmNeeded && !confirmedManual);
  const onCommit = (): void => {
    const ok = state.actions.commitArtworkSource(source.id, mode, { confirmManual: confirmedManual });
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
            <h3 id="adopt-title">更多采用选项 · {source.name}</h3>
            <p>高级交接：写入对象修订、默认绣线/针法与转换记录；替换与手工修改保护会在这里说明影响。</p>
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
              <span className="studio-kicker">本次候选</span>
              <strong>{formatNumber(candidate.objects.length)} 个对象 · {formatNumber(candidate.palette.length)} 色</strong>
              <small>{candidate.kind === 'raster-trace' ? '图片描摹' : candidate.kind === 'ai-svg' ? 'AI 候选' : candidate.kind === 'svg' ? 'SVG 规范化' : '示例矢量'}</small>
            </div>
          </div>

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
                    setConfirmedManual(false);
                  }}
                >
                  <span className="studio-choice-dot" />
                  <span>
                    <strong>{modeLabel(option, adoptedBefore, adoptedBefore, hasPattern)}</strong>
                    <small>
                      {option === 'update'
                        ? '按来源区域键与顺序匹配旧对象，保留已有针法与绣线设置；未匹配到的替换为新增/移除。'
                        : option === 'append'
                          ? '只新增对象并赋予默认针法与绣线建议，现有图案与制版设置保持原样。'
                          : '清除当前图案与全部刺绣对象设置，再把候选作为唯一图案；素材与版本仍保留，可撤销。'}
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
              <div className="studio-impact-cell is-update"><strong>{formatNumber(preview.updated)}</strong><span>几何/颜色变化</span></div>
              <div className="studio-impact-cell"><strong>{formatNumber(preview.unchanged)}</strong><span>保持不变</span></div>
              <div className="studio-impact-cell is-remove"><strong>{formatNumber(preview.removed)}</strong><span>移除对象</span></div>
            </div>
            {preview.added > 0 && preview.addedKeys.length > 0 ? (
              <p className="muted small">新增区域键：{preview.addedKeys.slice(0, 4).join('、')}{preview.addedKeys.length > 4 ? '…' : ''}</p>
            ) : null}
            {preview.updatedKeys.length > 0 ? (
              <p className="muted small">变化区域键：{preview.updatedKeys.slice(0, 4).join('、')}{preview.updatedKeys.length > 4 ? '…' : ''}</p>
            ) : null}
          </div>

          {confirmNeeded ? (
            <div className="studio-manual-warning">
              <div className="studio-warning-title">
                <Icon name="alert" size={15} />
                <strong>将影响 {formatNumber(preview.manualAffected)} 个已手动修改的刺绣对象</strong>
              </div>
              <p>
                {manualNames.join('、')}{preview.manualAffected > manualNames.length ? ` 等 ${preview.manualAffected} 个` : ''}。
                {mode === 'replace'
                  ? '替换会移除这些对象及其手工设置的针法；选择“更新”可保留针法设置。'
                  : '更新会沿用候选形状，并保留这些对象的手工针法/参数设置。'}
              </p>
              <Toggle
                checked={confirmedManual}
                onChange={setConfirmedManual}
                label="我已核对影响，确认按当前方式继续（确认前采用按钮保持锁定）"
              />
            </div>
          ) : null}

          {candidate.warnings.length > 0 ? (
            <div className="studio-inline-notes">
              <span className="studio-kicker">候选举例警告</span>
              <ul>
                {candidate.warnings.slice(0, 4).map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </div>
          ) : null}
        </div>
        <footer className="modal-foot studio-adopt-foot">
          <span className="muted small">
            {adoptedBefore && mode === 'update'
              ? '更新成功后，已有制版对象对应的针迹计划会按摘要自动标为待更新。'
              : mode === 'replace'
                ? '替换是显式高影响操作；提交后生成新版本，可在版本历史中回退。'
                : '提交后留在画布编辑，新对象自动选中并出现快捷工具栏。'}
          </span>
          <div className="button-row">
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="gold" onClick={onCommit} disabled={commitDisabled} data-autofocus={!commitDisabled ? true : undefined}>
              <Icon name="check" /> {mode === 'update' ? '确认更新采用' : mode === 'replace' ? '确认替换并采用' : '确认采用'}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
