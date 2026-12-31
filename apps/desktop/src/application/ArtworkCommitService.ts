import {
  MACHINE_CONVERSION_METHOD,
  appendConversionRecord,
  createEmptyArtworkCatalog,
  fnv1a64,
  newId,
  nextZOrder,
  type ArtworkCommitMode,
  type ConversionRecord,
  type EmbroideryFileFormat,
  type EmbroideryObject,
  type MachineConversionLoss,
  type PathObject,
  type ProjectSnapshot,
} from '@aemb/core';
import { cloneProjectLight } from './HistoryService';
import { applyDesignObjects } from './DesignImportService';
import { clearRawMachinePlanForVectorDesign } from './RawMachineService';
import { matchRasterRegions } from './RasterRegionMatcher';
import { StitchPlanService } from './StitchPlanService';
import { embroideryForObjects, nearestThreadId } from '../lib/starter';

export const ARTWORK_COMMIT_TOOL_VERSION = 'artwork-commit@0.3.0';

export type RegionLink = { priorId: string; candidateId: string };
export type ArtworkReviewOptions = { confirmManual?: boolean; regionLinks?: readonly RegionLink[] };

export type ArtworkCommitInput = ArtworkReviewOptions & {
  sourceId: string;
  sourceName: string;
  candidateRevisionId: string;
  objects: readonly PathObject[];
  mode: ArtworkCommitMode;
  asset?: ProjectSnapshot['design']['assets'][string];
  draftCanvas?: ProjectSnapshot['design']['canvas'];
  /** Keep sampled thread colors exact, without changing existing catalog entries. */
  sampledColors?: readonly string[];
  /** Previously adopted ids kept for sources adopted before sourceRef links existed. */
  adoptedIdsFallback?: readonly string[];
  /** Machine-source provenance copied into the ConversionRecord. */
  machine?: {
    documentId: string;
    sourceAssetId: string;
    sourceFileName: string;
    format: EmbroideryFileFormat;
    conversionMethod?: string;
    lossInfo?: MachineConversionLoss[];
  };
};

export type ArtworkCommitPreview = {
  mode: ArtworkCommitMode;
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  lockedAffected: number;
  manualAffected: number;
  manualObjectIds: string[];
  addedKeys: string[];
  updatedKeys: string[];
  removedObjectIds: string[];
  requiresManualConfirmation: boolean;
  /** Unmatched raster regions before manual choices, scoped to this source. */
  pairing?: { priorIds: string[]; candidateIds: string[] };
};

export type ArtworkCommitResult = {
  project: ProjectSnapshot;
  preview: ArtworkCommitPreview;
  conversion: ConversionRecord;
  adoptedObjectIds: string[];
};

export function candidateDigestOf(objects: readonly PathObject[], extra = ''): string {
  const canonical = objects.map((object) => ({
    name: object.name,
    fillColor: object.fillColor,
    rings: object.rings,
    openContours: object.openContours === true,
    recipe: object.sourceRef.rasterRecipe,
  }));
  return fnv1a64(JSON.stringify({ objects: canonical, extra }));
}

/** Clone candidate objects, stamp stable source links and region keys, and clear placement fields. */
export function prepareCandidateObjects(objects: readonly PathObject[], sourceId: string): PathObject[] {
  return objects.map((object, index) => ({
    ...structuredClone(object),
    visible: true,
    locked: false,
    sourceRef: {
      ...structuredClone(object.sourceRef),
      artworkSourceId: sourceId,
      regionKey: `region_${index}`,
    },
  }));
}

// Face indices and measured centerlines describe the source segmentation.
// Renumbering neighbors after a split must not trigger a manual/locked edit
// on an unchanged region. Compare only settings that can alter its stitch-out.
function processSettings(object: PathObject) {
  const recipe=object.sourceRef.rasterRecipe;
  if (!recipe) return undefined;
  const {mode,version,technique,angleDeg,spacingMm,flowBendDeg}=recipe;
  return JSON.stringify([mode,version,technique,angleDeg,spacingMm,flowBendDeg??0]);
}

function isSameGeometry(a: PathObject, b: PathObject): boolean {
  return (
    a.fillColor.toLowerCase() === b.fillColor.toLowerCase() &&
    a.openContours === b.openContours &&
    processSettings(a) === processSettings(b) &&
    JSON.stringify(a.rings) === JSON.stringify(b.rings)
  );
}

type AdoptedPair = {
  design: PathObject;
  embroidery: EmbroideryObject | undefined;
};

function adoptedPaths(project: ProjectSnapshot, sourceId: string, fallbackIds: readonly string[] = []): AdoptedPair[] {
  const fallback = new Set(fallbackIds);
  const byId = new Map(project.embroidery.objects.map((item) => [item.designObjectId, item]));
  return [...project.design.objects]
    .filter(
      (object): object is PathObject =>
        object.type === 'path' &&
        object.rings.length > 0 &&
        (object.sourceRef.artworkSourceId === sourceId || (!object.sourceRef.artworkSourceId && fallback.has(object.id))),
    )
    .sort((a, b) => a.zOrder - b.zOrder)
    .map((design) => ({ design, embroidery: byId.get(design.id) }));
}

type CommitPreviewInput = Pick<ArtworkCommitInput, 'sourceId' | 'objects' | 'mode' | 'adoptedIdsFallback' | 'regionLinks'>;

function planRegions(project: ProjectSnapshot, input: CommitPreviewInput) {
  const candidate = prepareCandidateObjects(input.objects, input.sourceId);
  const existing = adoptedPaths(project, input.sourceId, input.adoptedIdsFallback);
  const matches = new Map<PathObject, AdoptedPair>();
  const used = new Set<string>();
  const reserved = new Set(existing.map(pair => pair.design.sourceRef.regionKey));
  const byKey = new Map(existing.map(pair => [pair.design.sourceRef.regionKey, pair]));
  const byPath = new Map(existing.map(pair => [pair.design, pair]));
  const raster = (o: PathObject) => o.sourceRef.kind === 'raster-trace';
  const regions = input.mode === 'update'
    ? matchRasterRegions(existing.map(pair => pair.design).filter(raster), candidate.filter(raster))
    : new Map<PathObject, PathObject>();
  const claimed = new Set(regions.values());
  const available = new Map(existing.filter(({ design }) => raster(design) && !claimed.has(design))
    .map(({ design }) => [design.id, design]));
  const incoming = new Map(candidate.filter(path => raster(path) && !regions.has(path)).map(path => [path.id, path]));
  const pairing = input.mode === 'update' && available.size && incoming.size
    ? { priorIds: [...available.keys()], candidateIds: [...incoming.keys()] } : undefined;
  for (const link of input.regionLinks ?? []) {
    const prior = available.get(link.priorId);
    const target = incoming.get(link.candidateId);
    if (!pairing || !prior || !target) throw new Error('区域对应已失效或重复，请重新核对分区。');
    if (prior.locked) throw new Error('请先解锁要更新的对象。');
    regions.set(target, prior);
    available.delete(link.priorId);
    incoming.delete(link.candidateId);
  }
  let nextKey = 0;
  candidate.forEach((object, index) => {
    if (input.mode === 'replace') return;
    let match: AdoptedPair | undefined;
    if (input.mode === 'update') {
      if (raster(object)) {
        const path = regions.get(object);
        if (path) match = byPath.get(path);
      } else {
        const legacy = existing[index];
        match = byKey.get(object.sourceRef.regionKey) ?? (!legacy?.design.sourceRef.regionKey ? legacy : undefined);
        if (match && raster(match.design)) match = undefined;
      }
    }
    if (match && !used.has(match.design.id)) {
      matches.set(object, match);
      used.add(match.design.id);
      if (raster(object)) object.name = match.design.name;
      if (match.embroidery?.manuallyEdited) object.fillColor = match.design.fillColor;
      if (match.design.sourceRef.regionKey) {
        object.sourceRef.regionKey = match.design.sourceRef.regionKey;
        return;
      }
    }
    while (reserved.has('region_' + nextKey)) nextKey++;
    object.sourceRef.regionKey = 'region_' + nextKey++;
    reserved.add(object.sourceRef.regionKey);
  });
  const removed = existing.filter(pair => !used.has(pair.design.id));
  return { candidate, matches, removed, pairing };
}

export function previewArtworkCommit(project: ProjectSnapshot, input: CommitPreviewInput): ArtworkCommitPreview {
  return summarizeRegions(project, input.mode, planRegions(project, input));
}

function summarizeRegions(
  project: ProjectSnapshot,
  mode: ArtworkCommitMode,
  { candidate, matches, removed, pairing }: ReturnType<typeof planRegions>,
): ArtworkCommitPreview {
  if (mode === 'replace') {
    return {
      mode,
      added: candidate.length,
      updated: 0,
      unchanged: 0,
      removed: project.design.objects.length,
      lockedAffected: project.design.objects.filter(o=>o.locked).length,
      manualAffected: project.embroidery.objects.filter((item) => item.manuallyEdited).length,
      manualObjectIds: project.embroidery.objects.filter((item) => item.manuallyEdited).map((item) => item.designObjectId),
      addedKeys: candidate.map((object) => object.sourceRef.regionKey ?? object.id),
      updatedKeys: [],
      removedObjectIds: project.design.objects.map((object) => object.id),
      requiresManualConfirmation: project.embroidery.objects.some((item) => item.manuallyEdited),
    };
  }

  if (mode === 'append') {
    return {
      mode,
      added: candidate.length,
      updated: 0,
      unchanged: 0,
      removed: 0,
      lockedAffected: 0,
      manualAffected: 0,
      manualObjectIds: [],
      addedKeys: candidate.map((object) => object.sourceRef.regionKey ?? object.id),
      updatedKeys: [],
      removedObjectIds: [],
      requiresManualConfirmation: false,
    };
  }

  let lockedAffected = 0;
  let updated = 0;
  let unchanged = 0;
  const addedKeys: string[] = [];
  const updatedKeys: string[] = [];
  const manualObjectIds: string[] = [];
  candidate.forEach((object) => {
    const key = object.sourceRef.regionKey!;
    const match = matches.get(object);
    if (!match) {
      addedKeys.push(key);
      return;
    }
    if (isSameGeometry(object, match.design) && object.name === match.design.name) {
      unchanged += 1;
    } else {
      updated += 1;
      if (match.design.locked) lockedAffected++;
      updatedKeys.push(key);
      if (match.embroidery?.manuallyEdited) manualObjectIds.push(match.design.id);
    }
  });
  for (const pair of removed) {
    if (pair.design.locked) lockedAffected++;
    if (pair.embroidery?.manuallyEdited) manualObjectIds.push(pair.design.id);
  }
  return {
    mode: 'update',
    ...(pairing ? { pairing } : {}),
    added: addedKeys.length,
    updated,
    unchanged,
    removed: removed.length,
    lockedAffected,
    manualAffected: manualObjectIds.length,
    manualObjectIds,
    addedKeys,
    updatedKeys,
    removedObjectIds: removed.map((pair) => pair.design.id),
    requiresManualConfirmation: manualObjectIds.length > 0,
  };
}

/**
 * Single deterministic commit path for all artwork sources:
 * create/append/replace go through DesignImportService; update preserves manual
 * embroidery settings and only re-links objects whose geometry came from this source.
 */
export function applyArtworkCommit(project: ProjectSnapshot, input: ArtworkCommitInput): ArtworkCommitResult {
  const regions = planRegions(project, input);
  const preview = summarizeRegions(project, input.mode, regions);
  if (preview.lockedAffected) throw new Error('更新会修改或移除锁定对象。请先解锁，或取消本次更新。');
  if (preview.requiresManualConfirmation && input.confirmManual !== true) {
    throw new Error('手动修改过的刺绣对象将受影响，需要先确认再更新。');
  }
  const { candidate, matches, removed: removedPairs } = regions;
  if (candidate.length === 0) throw new Error('候选里没有可采用的矢量对象。');
  const machineFromObject = candidate.find((object) => object.machineConversion)?.machineConversion;
  const machineMeta =
    input.machine ??
    (machineFromObject
      ? {
          documentId: machineFromObject.documentId,
          sourceAssetId: machineFromObject.sourceAssetId,
          sourceFileName: machineFromObject.sourceFileName,
          format: machineFromObject.sourceFormat,
          conversionMethod: machineFromObject.method,
          lossInfo: machineFromObject.lossInfo,
        }
      : undefined);

  const draft = cloneProjectLight(project);
  if (input.draftCanvas) {
    if (project.design.objects.length || project.stitches.length) throw new Error('画布已有内容，请按当前尺寸重新预览。');
    const { widthMm, heightMm } = input.draftCanvas;
    if (![widthMm, heightMm].every(value => Number.isFinite(value) && value >= 20 && value <= 600)) {
      throw new Error('画布尺寸需在 20 到 600 mm 之间。');
    }
    draft.design.canvas = { widthMm, heightMm };
  }
  for (const color of input.sampledColors ?? []) {
    const hex = color.toLowerCase();
    const palette = draft.embroidery.threadPalette;
    if (!/^#[a-f0-9]{6}$/.test(hex) || palette.some(thread => thread.hex.toLowerCase() === hex)) continue;
    const baseId = 'th_rgb_' + hex.slice(1);
    let id = baseId;
    for (let n = 1; palette.some(thread => thread.id === id); n++) id = baseId + '_' + n;
    palette.push({ id, hex, name:'取色 ' + hex.toUpperCase(), catalog:'' });
  }
  let createdObjectIds: string[] = [];
  let updatedObjectIds: string[] = [];
  let removedObjectIds: string[] = [];
  let adoptedObjectIds: string[] = [];

  if (input.mode === 'append' || input.mode === 'replace') {
    const existingIds = new Set(draft.design.objects.map((object) => object.id));
    const unique = candidate.map((object) =>
      existingIds.has(object.id) ? { ...object, id: newId('obj') } : object,
    );
    const applied = applyDesignObjects(draft, unique, {
      strategy: input.mode === 'replace' ? 'replace' : 'append',
      ...(input.asset ? { asset: input.asset } : {}),
    });
    draft.design = applied.project.design;
    draft.embroidery = applied.project.embroidery;
    // Keep an edited plan intact and stale until the explicit regeneration decision.
    if (!StitchPlanService.hasManualStitchEdits(draft)) {
      draft.stitchEditing = applied.project.stitchEditing;
      draft.stitches = applied.project.stitches;
      draft.colorBlocks = applied.project.colorBlocks;
      draft.reports = applied.project.reports;
      draft.runtime = applied.project.runtime;
    }
    createdObjectIds = applied.placedIds;
    if (input.mode === 'replace') {
      removedObjectIds = project.design.objects.map((object) => object.id);
      adoptedObjectIds = [...createdObjectIds];
    } else {
      adoptedObjectIds = [
        ...adoptedPaths(project, input.sourceId, input.adoptedIdsFallback).map((pair) => pair.design.id),
        ...createdObjectIds,
      ];
    }
  } else {
    const embByDesignId = new Map(draft.embroidery.objects.map((item) => [item.designObjectId, item]));
    const targets = new Map(draft.design.objects.map(object => [object.id, object]));
    const newDesignIds: string[] = [];
    const placedObjects: PathObject[] = [];
    const nextZ = nextZOrder(draft.design);
    candidate.forEach((object) => {
      const key = object.sourceRef.regionKey!;
      const match = matches.get(object);
      if (match) {
        const target = targets.get(match.design.id);
        if (target?.type === 'path') {
          if (target.locked) {
            newDesignIds.push(target.id);
            return;
          }
          const changed = !isSameGeometry(object, target) || target.name !== object.name;
          const updateRecipe = !!(target.sourceRef.rasterRecipe || object.sourceRef.rasterRecipe);
          const colorChanged = target.fillColor.toLowerCase() !== object.fillColor.toLowerCase();
          target.rings = object.rings;
          target.fillColor = object.fillColor;
          target.name = object.name;
          target.updatedAt = new Date().toISOString();
          target.sourceRef = { ...object.sourceRef, artworkSourceId: input.sourceId, regionKey: key };
          if (object.openContours) target.openContours = true;
          else delete target.openContours;
          if (object.machineConversion) target.machineConversion = structuredClone(object.machineConversion);
          else delete target.machineConversion;
          if (changed) {
            updatedObjectIds.push(target.id);
            const emb = embByDesignId.get(target.id);
            if (emb) {
              emb.status = 'stale';
              if (updateRecipe && !emb.manuallyEdited) {
                const [fresh] = embroideryForObjects([target], [], draft.embroidery.threadPalette, emb.sequence);
                emb.stitchType = fresh!.stitchType;
                emb.parameters = fresh!.parameters;
              }
              if (colorChanged && !emb.manuallyEdited) {
                emb.threadColorId = nearestThreadId(object.fillColor, draft.embroidery.threadPalette);
              }
            }
          }
          newDesignIds.push(target.id);
          return;
        }
      }
      // genuinely new object for this source
      const id = targets.has(object.id) ? newId('obj') : object.id;
      const placed: PathObject = {
        ...structuredClone(object),
        id,
        zOrder: nextZ + placedObjects.length,
        visible: true,
        locked: false,
        sourceRef: { ...object.sourceRef, artworkSourceId: input.sourceId, regionKey: key },
      };
      placedObjects.push(placed);
      newDesignIds.push(placed.id);
    });

    // remove outdated objects from this source only
    const removedSet = new Set(removedPairs.map((pair) => pair.design.id));
    draft.design.objects = draft.design.objects.filter((object) => !removedSet.has(object.id));
    draft.embroidery.objects = draft.embroidery.objects.filter((object) => !removedSet.has(object.designObjectId));
    if (placedObjects.length > 0) {
      draft.design.objects.push(...placedObjects);
      const nextSequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
      const created = embroideryForObjects(placedObjects, draft.embroidery.objects, draft.embroidery.threadPalette, nextSequence);
      draft.embroidery.objects.push(...created);
      createdObjectIds = created.map((item) => item.designObjectId);
    }
    removedObjectIds = removedPairs.map((pair) => pair.design.id);
    adoptedObjectIds = newDesignIds;
    // keep embroidery order dense after removals
    draft.embroidery.objects.sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
    draft.embroidery.objects.forEach((object, sequence) => {
      object.sequence = sequence;
    });
  }

  if (input.asset) draft.design.assets[input.asset.id] = input.asset;
  draft.design.revision = (draft.design.revision ?? 0) + 1;
  draft.design.metadata.modifiedAt = new Date().toISOString();

  const baseCatalog = draft.design.artworkCatalog ?? createEmptyArtworkCatalog();
  const { catalog, record } = appendConversionRecord(baseCatalog, {
    sourceId: input.sourceId,
    sourceName: input.sourceName,
    sourceRevisionId: input.candidateRevisionId,
    mode: input.mode,
    createdObjectIds,
    updatedObjectIds,
    removedObjectIds,
    manualAffectedObjectIds: preview.manualObjectIds,
    toolVersion: ARTWORK_COMMIT_TOOL_VERSION,
    ...(machineMeta
      ? {
          machineDocumentId: machineMeta.documentId,
          sourceAssetId: machineMeta.sourceAssetId,
          sourceFormat: machineMeta.format,
          conversionMethod: machineMeta.conversionMethod ?? machineFromObject?.method ?? MACHINE_CONVERSION_METHOD,
          ...((machineMeta.lossInfo ?? machineFromObject?.lossInfo)
            ? { lossInfo: (machineMeta.lossInfo ?? machineFromObject?.lossInfo ?? []).map((item) => ({ ...item })) }
            : {}),
        }
      : {}),
  });
  draft.design.artworkCatalog = catalog;
  if (machineMeta) {
    // Link converted objects back to this exact conversion record; raw machine
    // documents/assets remain untouched and independent of object lifetime.
    for (const object of draft.design.objects) {
      if (object.type !== 'path') continue;
      if (object.sourceRef.artworkSourceId !== input.sourceId) continue;
      if (!object.machineConversion) continue;
      object.machineConversion.conversionRecordId = record.id;
    }
  }

  clearRawMachinePlanForVectorDesign(draft);
  return {
    project: draft,
    preview,
    conversion: record,
    adoptedObjectIds: [...new Set(adoptedObjectIds)],
  };
}

/** Source-linked object ids currently present in the project (for previews and cleanup). */
export function linkedObjectIdsForSource(project: ProjectSnapshot, sourceId: string): string[] {
  return project.design.objects
    .filter((object) => object.sourceRef.artworkSourceId === sourceId)
    .map((object) => object.id);
}
