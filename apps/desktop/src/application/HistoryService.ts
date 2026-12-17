import {
  AssetStore,
  PROJECT_VERSION_SCHEMA_VERSION,
  mergeDesignAssetPayloads,
  newId,
  stripDesignAssetPayloads,
  type Asset,
  type DesignDocument,
  type EmbroideryDocument,
  type ProjectSnapshot,
  type ProjectVersion,
} from '@aemb/core';

export const MAX_HISTORY_VERSIONS = 60;

/** Clone project structure while reusing immutable asset payloads by reference. */
export function cloneProjectLight(project: ProjectSnapshot): ProjectSnapshot {
  const design: DesignDocument = {
    ...project.design,
    revision: project.design.revision ?? 0,
    canvas: { ...project.design.canvas },
    metadata: { ...project.design.metadata },
    objects: structuredClone(project.design.objects),
    // Asset objects are immutable in the AssetStore; never deep-clone base64 here.
    assets: { ...project.design.assets },
    ...(project.design.artworkCatalog
      ? { artworkCatalog: structuredClone(project.design.artworkCatalog) }
      : {}),
  };
  const embroidery: EmbroideryDocument = structuredClone(project.embroidery);
  return {
    ...project,
    manifest: { ...project.manifest },
    design,
    embroidery,
    stitches: structuredClone(project.stitches),
    colorBlocks: structuredClone(project.colorBlocks),
    reports: project.reports.map((entry) => ({ ...entry })),
    ...(project.versions ? { versions: project.versions.map((entry) => ({ ...entry })) } : {}),
    // Machine documents are immutable; share the document objects and only copy the id map.
    ...(project.machineDocuments ? { machineDocuments: { ...project.machineDocuments } } : {}),
    ...(project.stitchEditing ? { stitchEditing: structuredClone(project.stitchEditing) } : {}),
    ...(project.aiWorkspace ? { aiWorkspace: structuredClone(project.aiWorkspace) } : {}),
    ...(project.runtime
      ? {
          runtime: {
            ...project.runtime,
            validation: structuredClone(project.runtime.validation),
            warnings: [...project.runtime.warnings],
            exports: structuredClone(project.runtime.exports ?? []),
          },
        }
      : {}),
  };
}

/**
 * Lightweight undo snapshot: no `versions`, no base64 asset payloads, no
 * duplicated stitches beyond the current plan. Asset references are rehydrated
 * from the live AssetStore/project catalog on restore.
 */
export function createLightweightSnapshot(project: ProjectSnapshot): ProjectSnapshot {
  const design = stripDesignAssetPayloads(project.design);
  design.revision = project.design.revision ?? 0;
  return {
    manifest: { ...project.manifest },
    design,
    embroidery: structuredClone(project.embroidery),
    stitches: structuredClone(project.stitches),
    colorBlocks: structuredClone(project.colorBlocks),
    reports: project.reports.map((entry) => ({ ...entry })),
    ...(project.machineDocuments ? { machineDocuments: { ...project.machineDocuments } } : {}),
    ...(project.stitchEditing ? { stitchEditing: structuredClone(project.stitchEditing) } : {}),
    ...(project.aiWorkspace ? { aiWorkspace: structuredClone(project.aiWorkspace) } : {}),
    ...(project.runtime
      ? {
          runtime: {
            ...project.runtime,
            validation: structuredClone(project.runtime.validation),
            warnings: [...project.runtime.warnings],
            plan: project.runtime.plan ? { ...project.runtime.plan } : project.runtime.plan,
            exports: structuredClone(project.runtime.exports ?? []),
          },
        }
      : {}),
  };
}

/** Rehydrate asset payloads from the current project catalog (assets are never auto-deleted). */
export function restoreLightweightSnapshot(
  snapshot: ProjectSnapshot,
  currentAssets: AssetStore | Record<string, Asset>,
  options: { keepVersionsFrom?: ProjectSnapshot['versions'] } = {},
): { project: ProjectSnapshot; missingAssetIds: string[] } {
  const catalog = currentAssets instanceof AssetStore ? currentAssets.toDesignAssets() : currentAssets;
  const design = mergeDesignAssetPayloads(snapshot.design, catalog);
  const missingAssetIds = Object.keys(design.assets).filter((id) => design.assets[id]?.dataBase64 === undefined);
  return {
    project: {
      ...snapshot,
      design,
      embroidery: structuredClone(snapshot.embroidery),
      stitches: structuredClone(snapshot.stitches),
      colorBlocks: structuredClone(snapshot.colorBlocks),
      reports: snapshot.reports.map((entry) => ({ ...entry })),
      ...(options.keepVersionsFrom ? { versions: options.keepVersionsFrom } : {}),
      ...(snapshot.runtime ? { runtime: structuredClone(snapshot.runtime) } : {}),
    },
    missingAssetIds,
  };
}

export function createProjectVersion(input: {
  project: ProjectSnapshot;
  label: string;
  now?: string;
  id?: string;
}): ProjectVersion {
  const design = stripDesignAssetPayloads(input.project.design);
  design.revision = input.project.design.revision ?? 0;
  const assetRefs = Object.keys(design.assets).sort();
  return {
    schemaVersion: PROJECT_VERSION_SCHEMA_VERSION,
    id: input.id ?? newId('ver'),
    label: input.label.trim() || '编辑',
    createdAt: input.now ?? new Date().toISOString(),
    design,
    embroidery: structuredClone(input.project.embroidery),
    assetRefs,
    ...(input.project.machineDocuments
      ? { machineDocumentIds: Object.keys(input.project.machineDocuments).sort() }
      : {}),
  };
}

/** Restore a version snapshot with payloads from the current asset catalog. */
export function restoreProjectVersion(
  version: ProjectVersion,
  currentAssets: AssetStore | Record<string, Asset>,
): { design: DesignDocument; embroidery: EmbroideryDocument; missingAssetIds: string[] } {
  const catalog = currentAssets instanceof AssetStore ? currentAssets.toDesignAssets() : currentAssets;
  const design = mergeDesignAssetPayloads(version.design, catalog);
  const embroidery = structuredClone(version.embroidery);
  const missingAssetIds = Object.keys(design.assets).filter((id) => design.assets[id]?.dataBase64 === undefined);
  return { design, embroidery, missingAssetIds };
}

/** HistoryService facade used by state slices and tests. */
export class HistoryService {
  snapshot(project: ProjectSnapshot): ProjectSnapshot {
    return createLightweightSnapshot(project);
  }

  restore(
    snapshot: ProjectSnapshot,
    currentAssets: AssetStore | Record<string, Asset>,
    options: { keepVersionsFrom?: ProjectSnapshot['versions'] } = {},
  ): { project: ProjectSnapshot; missingAssetIds: string[] } {
    return restoreLightweightSnapshot(snapshot, currentAssets, options);
  }

  makeVersion(project: ProjectSnapshot, label: string, now?: string): ProjectVersion {
    return createProjectVersion({ project, label, now });
  }

  restoreVersion(version: ProjectVersion, currentAssets: AssetStore | Record<string, Asset>) {
    return restoreProjectVersion(version, currentAssets);
  }

  pushVersion(project: ProjectSnapshot, label: string, now?: string): ProjectSnapshot {
    const next = createProjectVersion({ project, label, now });
    return {
      ...project,
      versions: [...(project.versions ?? []), next].slice(-MAX_HISTORY_VERSIONS),
    };
  }
}

export const historyService = new HistoryService();

export function assetStoreOf(project: ProjectSnapshot): AssetStore {
  const store = new AssetStore();
  store.loadFromDesign(project.design);
  return store;
}
