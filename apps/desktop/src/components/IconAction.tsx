import { useEffect, useState, type ButtonHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icons';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: number };

/** Place the hint outside the scrolling inspector so its edges cannot clip it. */
export function IconAction({ icon, label, size = 16, className = 'icon-btn', children, ...props }: Props) {
  const [anchor, setAnchor] = useState<DOMRect>();
  const hide = () => setAnchor(undefined);
  useEffect(() => {
    if (!anchor) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };
    window.addEventListener('keydown', escape);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [anchor]);
  return <>
    <button type="button" className={className} aria-label={label} {...props}
      onPointerEnter={event => setAnchor(event.currentTarget.getBoundingClientRect())}
      onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setAnchor(event.currentTarget.getBoundingClientRect()); }}
      onPointerLeave={hide} onBlur={hide} onPointerDown={hide}>
      <Icon name={icon} size={size}/>{children}
    </button>
    {anchor && createPortal(<span className="action-hint" aria-hidden="true" style={{
      left: Math.max(84, Math.min(window.innerWidth - 84, anchor.x + anchor.width / 2)),
      ...(anchor.top > 48 ? { bottom: window.innerHeight - anchor.top + 6 } : { top: anchor.bottom + 6 })
    }}>{label}</span>, document.body)}
  </>;
}
