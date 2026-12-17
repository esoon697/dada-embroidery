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
import { embroideryForObjects } from '../lib/starter';

export const ARTWORK_COMMIT_TOOL_VERSION = 'artwork-commit@0.3.0';

export type ArtworkCommitInput = {
  sourceId: string;
  sourceName: string;
  candidateRevisionId: string;
  objects: readonly PathObject[];
  mode: ArtworkCommitMode;
  /** Explicit confirmation required when manual edits are affected by an update. */
  confirmManual?: boolean;
  asset?: ProjectSnapshot['design']['assets'][string];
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
  manualAffected: number;
  manualObjectIds: string[];
  addedKeys: string[];
  updatedKeys: string[];
  removedObjectIds: string[];
  requiresManualConfirmation: boolean;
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

function isSameGeometry(a: PathObject, b: PathObject): boolean {
  return (
    a.fillColor.toLowerCase() === b.fillColor.toLowerCase() &&
    a.openContours === b.openContours &&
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

/**
 * Pure, side-effect-free preview of what adopting a source candidate will do.
 * Used by the adopt sheet, and by tests to verify manual-edit protection.
 */
export function previewArtworkCommit(
  project: ProjectSnapshot,
  input: Pick<ArtworkCommitInput, 'sourceId' | 'objects' | 'mode' | 'adoptedIdsFallback'> & { sourceId: string },
): ArtworkCommitPreview {
  const candidate = prepareCandidateObjects(input.objects, input.sourceId);
  const existing = adoptedPaths(project, input.sourceId, input.adoptedIdsFallback);
  const mode = input.mode;

  if (mode === 'replace') {
    return {
      mode,
      added: candidate.length,
      updated: 0,
      unchanged: 0,
      removed: project.design.objects.length,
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
      manualAffected: 0,
      manualObjectIds: [],
      addedKeys: candidate.map((object) => object.sourceRef.regionKey ?? object.id),
      updatedKeys: [],
      removedObjectIds: [],
      requiresManualConfirmation: false,
    };
  }

  // update: match by stable region key first, then by source-local order.
  const oldByKey = new Map<string, AdoptedPair>();
  for (const pair of existing) {
    const key = pair.design.sourceRef.regionKey;
    if (key) oldByKey.set(key, pair);
  }
  const used = new Set<string>();
  const oldAt = (index: number): AdoptedPair | undefined => {
    const direct = existing[index];
    return direct && !used.has(direct.design.id) ? direct : undefined;
  };
  let updated = 0;
  let unchanged = 0;
  const addedKeys: string[] = [];
  const updatedKeys: string[] = [];
  const manualObjectIds: string[] = [];
  candidate.forEach((object, index) => {
    const key = object.sourceRef.regionKey ?? `region_${index}`;
    let match = oldByKey.get(key);
    if (match && used.has(match.design.id)) match = undefined;
    if (!match) match = oldAt(index);
    if (!match) {
      addedKeys.push(key);
      return;
    }
    used.add(match.design.id);
    if (isSameGeometry(object, match.design) && object.name === match.design.name) {
      unchanged += 1;
    } else {
      updated += 1;
      updatedKeys.push(key);
      if (match.embroidery?.manuallyEdited) manualObjectIds.push(match.design.id);
    }
  });
  const removed = existing.filter((pair) => !used.has(pair.design.id));
  for (const pair of removed) {
    if (pair.embroidery?.manuallyEdited) manualObjectIds.push(pair.design.id);
  }
  return {
    mode: 'update',
    added: addedKeys.length,
    updated,
    unchanged,
    removed: removed.length,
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
  const preview = previewArtworkCommit(project, input);
  if (preview.requiresManualConfirmation && input.confirmManual !== true) {
    throw new Error('手动修改过的刺绣对象将受影响，需要先确认再更新。');
  }
  const candidate = prepareCandidateObjects(input.objects, input.sourceId);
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
    draft.stitches = applied.project.stitches;
    draft.colorBlocks = applied.project.colorBlocks;
    draft.reports = applied.project.reports;
    draft.runtime = applied.project.runtime;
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
    // update existing source adoption: match by region key, then order
    const existingPairs = adoptedPaths(project, input.sourceId, input.adoptedIdsFallback);
    const embByDesignId = new Map(draft.embroidery.objects.map((item) => [item.designObjectId, item]));
    const oldByKey = new Map<string, AdoptedPair>();
    for (const pair of existingPairs) {
      const key = pair.design.sourceRef.regionKey;
      if (key) oldByKey.set(key, pair);
    }
    const used = new Set<string>();
    const newDesignIds: string[] = [];
    const placedObjects: PathObject[] = [];
    const fallbackIndexUsed = new Set<number>();
    const nextZ = nextZOrder(draft.design);
    candidate.forEach((object, index) => {
      const key = object.sourceRef.regionKey ?? `region_${index}`;
      let match = oldByKey.get(key);
      if (match && used.has(match.design.id)) match = undefined;
      if (!match) {
        // Fallback to same source-local order; only for legacy/migrated sources where region keys differ.
        const byIndex = existingPairs[index];
        if (byIndex && !used.has(byIndex.design.id) && !fallbackIndexUsed.has(index) && !byIndex.design.sourceRef.regionKey) {
          match = byIndex;
          fallbackIndexUsed.add(index);
        }
      }
      if (match) {
        used.add(match.design.id);
        const target = draft.design.objects.find((item): item is PathObject => item.id === match!.design.id && item.type === 'path');
        if (target) {
          const changed = !isSameGeometry(object, target) || target.name !== object.name;
          target.rings = structuredClone(object.rings);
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
              // manual flag and all stitch settings stay intact
            }
          }
          newDesignIds.push(target.id);
          return;
        }
      }
      // genuinely new object for this source
      const id = draft.design.objects.some((item) => item.id === object.id) ? newId('obj') : object.id;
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
    const removedPairs = existingPairs.filter((pair) => !used.has(pair.design.id));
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
