import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type SelectHTMLAttributes } from 'react';
import { Fade, useLeaving } from './Motion';

/** Keep the real select for labels, forms, type-ahead and native change events. */
export function Select(props: SelectHTMLAttributes<HTMLSelectElement>): JSX.Element {
  const field = useRef<HTMLSelectElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const keyboard = useRef(true);
  const id = useId();
  const leaving = useLeaving();
  const [cursor, setCursor] = useState<number | null>(null);
  const open = cursor !== null && !props.disabled && !leaving;
  const options = open ? Array.from(field.current!.options) : [];
  const close = () => setCursor(null);
  const show = () => {
    const node = field.current!;
    if (node.disabled || !node.options.length) return;
    node.focus({ preventScroll: true });
    keyboard.current = true;
    setCursor(node.selectedIndex);
  };
  const select = (index: number) => {
    const node = field.current!;
    const option = node.options[index];
    if (!option || option.disabled || node.disabled) return;
    close();
    if (node.selectedIndex === index) return;
    node.selectedIndex = index;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };

  useLayoutEffect(() => {
    if (!open) return;
    const node = field.current!;
    const list = popup.current!;
    const rect = node.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    list.style.minWidth = Math.min(rect.width, innerWidth - 16) + 'px';
    const above = below < Math.min(300, list.scrollHeight + 14) && rect.top > below;
    list.style.maxHeight = Math.min(300, (above ? rect.top : below) - 14) + 'px';
    list.classList.toggle('is-scrollable', list.scrollHeight > list.clientHeight);
    list.style.left = Math.max(8, Math.min(rect.left, innerWidth - list.offsetWidth - 8)) + 'px';
    list.style.top = (above ? rect.top - list.offsetHeight - 5 : rect.bottom + 5) + 'px';
    list.style.transformOrigin = above ? 'bottom center' : 'top center';
    list.style.setProperty('--popup-offset', above ? '5px' : '-5px');

    const outside = (e: Event) => {
      if (e.target !== node && !list.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open && keyboard.current) popup.current?.children[cursor]?.scrollIntoView({ block: 'nearest' });
  }, [open, cursor]);

  const keyDown = (event: KeyboardEvent<HTMLSelectElement>) => {
    const { key } = event;
    if (!open) {
      if (key !== ' ' && key !== 'Enter' && key !== 'F4' && !(event.altKey && key === 'ArrowDown')) return;
      event.preventDefault();
      event.stopPropagation();
      show();
      return;
    }
    if (key === 'Tab') { close(); return; }
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (key === 'Escape' || key === 'F4' || (event.altKey && key === 'ArrowUp')) return close();
    if (key === 'Enter' || key === ' ') return select(cursor);
    const enabled = options.filter(option => !option.disabled);
    if (!enabled.length) return;
    keyboard.current = true;
    const index = enabled.findIndex(option => option.index === cursor);
    const targets: Record<string, number> = {
      ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: enabled.length - 1,
      PageDown: index + 8, PageUp: index - 8,
    };
    if (key in targets) setCursor(enabled[Math.min(enabled.length - 1, Math.max(0, targets[key]))].index);
    else if (key.length === 1) {
      const match = [...enabled.slice(index + 1), ...enabled.slice(0, index + 1)]
        .find(option => option.label.toLowerCase().startsWith(key.toLowerCase()));
      if (match) setCursor(match.index);
    }
  };

  return <>
    <select {...props} ref={field} aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open && cursor >= 0 ? id + '-' + cursor : undefined}
      onKeyDown={keyDown} onBlur={close}
      onMouseDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        if (open) close();
        else show();
      }}/>
    <Fade portal={document.body}>{open && (
      <div id={id} ref={popup} className="select-popup" role="listbox"
        aria-label={props['aria-label'] ?? field.current?.labels?.[0]?.querySelector('span')?.textContent ?? '选项'}
        onMouseDown={event => event.preventDefault()}>
        {options.map(option => (
          <div key={option.index} id={id + '-' + option.index} role="option"
            aria-selected={option.selected} aria-disabled={option.disabled}
            className={option.index === cursor ? 'is-highlighted' : ''}
            onPointerMove={() => {
              keyboard.current = false;
              if (!option.disabled) setCursor(option.index);
            }}
            onClick={() => select(option.index)}>
            <span>{option.label}</span>
          </div>
        ))}
      </div>
    )}</Fade>
  </>;
}
