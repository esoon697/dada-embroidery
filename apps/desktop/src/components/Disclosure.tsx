import { useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';

/** A native details element stays open while its contents collapse. */
export function Disclosure(props: ComponentPropsWithoutRef<'details'>): JSX.Element {
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => () => running.current?.cancel(), []);

  return <details {...props} onClick={event => {
    const node = event.currentTarget;
    if ((event.target as Element).closest('summary') !== node.firstElementChild) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    event.preventDefault();
    const from = node.getBoundingClientRect().height;
    const opening = !node.open || node.dataset.collapsing === 'true';
    running.current?.cancel();
    // Read the intrinsic end size, then keep the contents visible until the last frame.
    node.open = opening;
    const to = node.getBoundingClientRect().height;
    node.open = true;
    node.dataset.collapsing = String(!opening);
    const animation = node.animate(
      [{ height: from + 'px', overflow: 'clip' }, { height: to + 'px', overflow: 'clip' }],
      { duration: 280, easing: 'cubic-bezier(.25, .65, .25, 1)' },
    );
    running.current = animation;
    animation.onfinish = () => {
      if (animation !== running.current) return;
      running.current = null;
      delete node.dataset.collapsing;
      node.open = opening;
    };
  }}/>;
}
