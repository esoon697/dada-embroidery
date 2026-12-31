import type { SVGProps } from 'react';

export type IconName =
  | 'menu' | 'link' | 'palette'
  | 'system' | 'light' | 'dark'
  | 'list' | 'spool' | 'hand' | 'help' | 'order'
  | 'settings' | 'arrowRight' | 'fabric'
  | 'home'
  | 'sparkles'
  | 'grid'
  | 'editor'
  | 'lettering'
  | 'play'
  | 'pause'
  | 'download'
  | 'undo'
  | 'redo'
  | 'save'
  | 'folder'
  | 'image'
  | 'plus'
  | 'minus'
  | 'eye'
  | 'eyeOff'
  | 'lock'
  | 'unlock'
  | 'trash'
  | 'copy'
  | 'chevronUp'
  | 'chevronDown'
  | 'check'
  | 'alert'
  | 'info'
  | 'cross'
  | 'needle'
  | 'layers'
  | 'zoomIn'
  | 'zoomOut'
  | 'nodes'
  | 'move'
  | 'file'
  | 'refresh'
  | 'cursor'
  | 'rotateCw'
  | 'rotateCcw'
  | 'flipH'
  | 'flipV'
  | 'target'
  | 'fit'
  | 'search'
  | 'pin'
  | 'pinOff'
  | 'chevronLeft'
  | 'chevronRight'
  | 'rect'
  | 'ellipse'
  | 'pen'
  | 'curve'
  | 'eyedropper'
  | 'round'
  | 'boolean'
  | 'direction'
  | 'machine'
  | 'stop';

const paths: Record<IconName, string> = {
  menu: 'M4 6h16M4 12h16M4 18h16',
  link: 'M10 13.5a4 4 0 0 0 5.7 0l4-4a4 4 0 0 0-5.7-5.7l-2 2M14 10.5a4 4 0 0 0-5.7 0l-4 4a4 4 0 0 0 5.7 5.7l2-2',
  palette: 'M4 3h6v15a3 3 0 0 1-6 0zM10 10l5-5 4 4-9 10M14 15h7v6H7M7 17v.2',
  system: 'M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 17v4M8 21h8',
  light: 'M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  dark: 'M20.8 14.2A9.1 9.1 0 0 1 9.8 3.2a9.1 9.1 0 1 0 11 11Z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
  spool: 'M4 3h16v3H4zM4 18h16v3H4zM6 6v12M18 6v12M6 10l12-4M6 14l12-4M6 18l12-4',
  hand: 'M5 12V7q1.5-2 3 0v4-8q2-2 4 0v7-6q2-2 4 0v7-4q2-2 4 0v7q0 8-7 8-5 0-7-4l-4-5q-1-3 3-1Z',
  help: 'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M9 9a3 3 0 1 1 4 2.8q-1 .4-1 2.2M12 17v.4',
  order: 'M7 3v18M3 7l4-4 4 4M17 3v18m-4-4 4 4 4-4',
  settings: 'M4 7h3m4 0h9M4 17h9m4 0h3M7 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M13 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  arrowRight: 'M4 12h16m-7-7 7 7-7 7',
  fabric: 'M5 3v18M12 3v18M19 3v18M3 5h18M3 12h18M3 19h18',
  home: 'M3 10.5 12 3l9 7.5M5.5 9v11h13V9',
  sparkles: 'M10 4C11.5 11 12 11.5 19 13 12 14.5 11.5 15 10 22 8.5 15 8 14.5 1 13 8 11.5 8.5 11 10 4ZM19 1v7m-3.5-3.5h7',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  editor: 'M4 20l4-1 10-10-3-3L5 16l-1 4zM14 6l3 3',
  lettering: 'M4 8V4h16v4M12 4v16M8 20h8M17 14h1M20 14h1M18 17h1',
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h3v14H7zM14 5h3v14h-3z',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 19h16',
  undo: 'M9 7 4 12l5 5M4 12h9a6 6 0 0 1 6 6',
  redo: 'M15 7l5 5-5 5M20 12h-9a6 6 0 0 0-6 6',
  save: 'M5 3h11l3 3v15H5zM8 3v6h8V3M8 14h8v7H8z',
  folder: 'M2 18V6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM2 10h20',
  image: 'M5 3h14q3 0 3 3v12q0 3-3 3H5q-3 0-3-3V6q0-3 3-3ZM2 18l5-4 4 3 6-6 5 5M7 9a1.6 1.6 0 1 0 3.2 0A1.6 1.6 0 1 0 7 9',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18M10.6 6.2A9.9 9.9 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.3 3.9M6.3 8.1A16.6 16.6 0 0 0 2 12s3.5 6 10 6a10 10 0 0 0 4-.8',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  unlock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2',
  trash: 'M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v5M14 11v5',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  chevronUp: 'M6 14l6-6 6 6',
  chevronDown: 'M6 10l6 6 6-6',
  check: 'M4 12.5 9 17.5 20 6.5',
  alert: 'M12 3 2.5 20h19zM12 9v5M12 17v.5',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8v.5',
  cross: 'M6 6l12 12M18 6 6 18',
  needle: 'M19 3l-9 9M8 10l-2 8 8-2M15 3h4v4',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5M8 11h6M11 8v6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5M8 11h6',
  nodes: 'M5 5h4v4H5zM15 5h4v4h-4zM10 15h4v4h-4zM9 7h6M7 9v4h6M17 9v4h-2',
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3',
  file: 'M6 3h8l4 4v14H6zM14 3v5h5',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.6M20 5v6h-6',
  cursor: 'M5 3l14 8-6 1.6L10 19z',
  rotateCw: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
  rotateCcw: 'M4 12a8 8 0 1 1 2.3 5.6M4 4v5h5',
  flipH: 'M12 3v18M8 7l-5 5 5 5M16 7l5 5-5 5',
  flipV: 'M3 12h18M7 8l5-5 5 5M7 16l5 5 5-5',
  target: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  search: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5',
  pin: 'M9 3h6l-1 7 3 3H7l3-3zM12 13v8',
  pinOff: 'M9 3h6l-1 7 3 3H7l3-3zM12 13v8M4 4l16 16',
  chevronLeft: 'M14 6l-6 6 6 6',
  chevronRight: 'M10 6l6 6-6 6',
  rect: 'M4 5h16v14H4z',
  ellipse: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7z',
  pen: 'M4 20l4-1L19 8l-3-3L5 16zM14 5l5 5',
  curve: 'M3 18c4-10 8-13 18-12M3 18h2M19 6h2',
  eyedropper: 'M15 4l5 5M13 6l5 5-8 8H5v-5z',
  round: 'M4 10V4h6M4 10c0 6 4 10 10 10h6v-6',
  boolean: 'M9 7a5 5 0 1 0 0 10M15 7a5 5 0 1 1 0 10',
  direction: 'M3 12h17M15 7l5 5-5 5',
  machine: 'M4 17h16v3H4zM6 17V8h12v9M9 8V4h6v4M2 12h2M20 12h2M9 12h6',
  stop: 'M6 6h12v12H6z',
};

export function Icon({ name, size = 16, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d={paths[name]} />
    </svg>
  );
}
