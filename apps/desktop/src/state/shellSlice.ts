export type AppScreen = 'launcher' | 'workbench';
export type WorkspaceArea = 'artwork' | 'embroidery';
export type EmbroideryPanel = 'properties' | 'stitch' | 'craft' | 'issues';
export type WorkbenchOverlay = null | 'export' | 'versions' | 'simplify';
export type CreationModule = 'ai' | 'import';

export type ShellState = {
  screen: AppScreen;
  workspace: WorkspaceArea;
  overlay: WorkbenchOverlay;
  embroideryPanel: EmbroideryPanel;
  /** Embedded “添加内容” task flow inside the editor. */
  creationOpen: boolean;
  creationModule: CreationModule;
};

export type ShellAction =
  | { type: 'show-launcher' }
  | { type: 'enter-workbench' }
  | { type: 'set-workspace'; workspace: WorkspaceArea }
  | { type: 'set-embroidery-panel'; panel: EmbroideryPanel }
  | { type: 'open-overlay'; overlay: Exclude<WorkbenchOverlay, null> }
  | { type: 'close-overlay' }
  | { type: 'set-overlay'; overlay: WorkbenchOverlay }
  | { type: 'open-creation'; module?: CreationModule }
  | { type: 'close-creation' }
  | { type: 'set-creation-module'; module: CreationModule };

export function createInitialShellState(overrides: Partial<ShellState> = {}): ShellState {
  return {
    screen: 'launcher',
    workspace: 'artwork',
    overlay: null,
    embroideryPanel: 'properties',
    creationOpen: false,
    creationModule: 'ai',
    ...overrides,
  };
}

/** Parse optional dev-only `?workspace=artwork|embroidery&panel=stitch|craft|issues`. */
export function shellStateFromSearch(search: string): ShellState {
  const params = new URLSearchParams(search);
  const workspaceParam = params.get('workspace') ?? params.get('mode');
  const panelParam = params.get('panel') ?? params.get('tab');
  const embroideryPanel: EmbroideryPanel =
    panelParam === 'craft' || panelParam === 'issues' || panelParam === 'stitch' || panelParam === 'properties'
      ? panelParam
      : 'properties';
  const workspace: WorkspaceArea =
    workspaceParam === 'embroidery' || workspaceParam === 'verify' || workspaceParam === 'edit'
      ? 'embroidery'
      : 'artwork';
  if (params.has('workspace') || params.has('mode')) {
    return createInitialShellState({ screen: 'workbench', workspace, embroideryPanel });
  }
  return createInitialShellState();
}

/**
 * Single-workbench shell reducer. No page/route id exists: the two workspaces
 * (artwork / embroidery), the embedded creation flow and modal overlays are UI
 * state only and never enter project freshness or export gates.
 */
export function shellReducer(state: ShellState, action: ShellAction): ShellState {
  switch (action.type) {
    case 'show-launcher':
      return { ...state, screen: 'launcher', overlay: null, creationOpen: false };
    case 'enter-workbench':
      return state.screen === 'workbench' ? state : { ...state, screen: 'workbench' };
    case 'set-workspace':
      return { ...state, workspace: action.workspace, overlay: null };
    case 'set-embroidery-panel':
      return { ...state, workspace: 'artwork', embroideryPanel: action.panel };
    case 'open-overlay':
      return { ...state, overlay: action.overlay };
    case 'set-overlay':
      return { ...state, overlay: action.overlay };
    case 'close-overlay':
      return { ...state, overlay: null };
    case 'open-creation':
      return {
        ...state,
        screen: 'workbench',
        overlay: null,
        creationOpen: true,
        creationModule: action.module ?? state.creationModule,
      };
    case 'close-creation':
      return { ...state, creationOpen: false, overlay: null };
    case 'set-creation-module':
      return { ...state, creationOpen: true, creationModule: action.module, overlay: null };
    default:
      return state;
  }
}
