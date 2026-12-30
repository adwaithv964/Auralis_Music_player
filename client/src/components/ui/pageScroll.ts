import { useLayoutEffect, useState, type RefObject } from 'react';

/** The element that scrolls every page (see AppShell). */
export const pageScroller = (): HTMLElement | null => document.getElementById('main-content');

/** Distance from the top of the page to the list, which the virtualizer needs when the page itself scrolls. */
export function usePageScrollMargin(list: RefObject<HTMLElement | null>): number {
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const page = pageScroller();
    if (!page || typeof ResizeObserver === 'undefined') return;
    // Runs once at the start and again when anything above the list, or the list itself, changes height
    const observer = new ResizeObserver(() => {
      if (!list.current) return;
      setMargin(Math.round(list.current.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop));
    });
    for (const child of page.children) observer.observe(child);
    return () => observer.disconnect();
  }, [list]);
  return margin;
}
