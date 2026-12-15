import type { SVGProps } from 'react';

export type IconName =
  | 'home'
  | 'sparkles'
  | 'grid'
  | 'editor'
  | 'play'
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
  | 'refresh';

const paths: Record<IconName, string> = {
  home: 'M3 10.5 12 3l9 7.5M5.5 9v11h13V9',
  sparkles: 'M12 3v4M12 17v4M3 12h4M17 12h4M6.2 6.2l2.6 2.6M15.2 15.2l2.6 2.6M17.8 6.2l-2.6 2.6M8.8 15.2l-2.6 2.6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  editor: 'M4 20l4-1 10-10-3-3L5 16l-1 4zM14 6l3 3',
  play: 'M8 5v14l11-7z',
  download: 'M12 3v12m0 0 4-4m-4 4-4-4M4 19h16',
  undo: 'M9 7 4 12l5 5M4 12h9a6 6 0 0 1 6 6',
  redo: 'M15 7l5 5-5 5M20 12h-9a6 6 0 0 0-6 6',
  save: 'M5 3h11l3 3v15H5zM8 3v6h8V3M8 14h8v7H8z',
  folder: 'M3 6h6l2 2h10v11H3z',
  image: 'M3 4h18v16H3zM3 15l5-5 4 4 3-3 6 6',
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
