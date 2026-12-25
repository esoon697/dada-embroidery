import { useMemo, useState } from 'react';
import { objectBounds, type PathObject, type ProjectSnapshot } from '@aemb/core';
import type { ArtworkCommitPreview, RegionLink } from '../../application/ArtworkCommitService';
import { ringsToPathD } from '../../lib/format';
import { Button } from '../Controls';
import { Select } from '../Select';

function regionLabel(path: PathObject, index: number) {
  const b = objectBounds(path);
  return (index + 1) + '. ' + path.name + ' · ' + Math.round(b.maxX - b.minX) + ' × ' +
    Math.round(b.maxY - b.minY) + ' mm';
}

function Outline({ path, project }: { path?: PathObject; project: ProjectSnapshot }) {
  const { widthMm, heightMm } = project.design.canvas;
  return <svg viewBox={`0 0 ${widthMm} ${heightMm}`} role="img" aria-label={path?.name ?? '不继承'}>
    {path && <path d={ringsToPathD(path.rings)} fill={path.fillColor} fillRule="evenodd"
      stroke="#485260" strokeWidth="1" vectorEffect="non-scaling-stroke" />}
  </svg>;
}

export function RegionPairing({ project, pairing, paths, links, onChange }: {
  project: ProjectSnapshot;
  pairing: NonNullable<ArtworkCommitPreview['pairing']>;
  paths: readonly PathObject[];
  links: RegionLink[];
  onChange(links: RegionLink[]): void;
}) {
  const [picked, setPicked] = useState('');
  const prior = useMemo(() => {
    const ids = new Set(pairing.priorIds);
    const manual = new Set(project.embroidery.objects.filter(row => row.manuallyEdited).map(row => row.designObjectId));
    return project.design.objects.filter((path): path is PathObject => path.type === 'path' && ids.has(path.id))
      .map((path, i) => ({ path, label: regionLabel(path, i), manual: manual.has(path.id) }))
      .sort((a, b) => Number(b.manual) - Number(a.manual));
  }, [pairing.priorIds, project]);
  const incoming = useMemo(() => {
    const ids = new Set(pairing.candidateIds);
    return paths.filter(path => ids.has(path.id)).map((path, i) => ({ path, label: regionLabel(path, i) }));
  }, [pairing.candidateIds, paths]);
  const old = prior.find(item => item.path.id === picked) ?? prior[0];
  if (!old) return null;
  const taken = new Map(links.map(link => [link.candidateId, link.priorId]));
  const assigned = new Map(links.map(link => [link.priorId, link.candidateId]));
  const current = assigned.get(old.path.id);
  return (
    <section className="region-pairing" data-testid="region-pairing">
      <header>
        <strong>手动对应区域 · 已关联 {links.length} / {prior.length}</strong>
        <Button size="sm" variant="ghost" disabled={!links.length} onClick={() => onChange([])}>清除对应</Button>
      </header>
      <p>拆分时选一个新区继承原对象。合并时选一个原对象保留。未对应的原对象将移除，未对应的新区将新增。</p>
      <div>
        <label>原对象
          <Outline path={old.path} project={project} />
          <Select className="input" data-testid="region-prior" value={old.path.id} onChange={event => setPicked(event.target.value)}>
            {prior.map(({ path, label, manual }) => <option key={path.id} value={path.id}>
              {assigned.has(path.id) ? '✓ ' : ''}{manual ? '手调 · ' : ''}{label}
            </option>)}
          </Select>
        </label>
        <label>继承对象和手调设置的新区
          <Outline path={incoming.find(item => item.path.id === current)?.path} project={project} />
          <Select className="input" data-testid="region-target" value={current ?? ''} disabled={old.path.locked}
            onChange={event => {
              const candidateId = event.target.value;
              const next = links.filter(link => link.priorId !== old.path.id);
              if (candidateId) next.push({ priorId: old.path.id, candidateId });
              onChange(next);
            }}>
            <option value="">不对应，移除原对象</option>
            {incoming.map(({ path, label }) => <option key={path.id} value={path.id}
              disabled={taken.has(path.id) && current !== path.id}>{label}{taken.has(path.id) && current !== path.id ? '（已占用）' : ''}</option>)}
          </Select>
        </label>
      </div>
      {old.path.locked && <p role="alert">原对象已锁定。请先取消更新并解锁。</p>}
    </section>
  );
}
