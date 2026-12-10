export interface ScrollAnchorItem {
  key: string;
  size: number;
}

/**
 * Where to scroll so the row the person is reading stays put when the grouped
 * list changes above it (a group's rows arrive, a loading footer disappears).
 *
 * Every body item has a fixed, known size, so the row at the top of the
 * viewport can be found by key in both lists. `margin` is the distance from the
 * scroll container's top to the list's top. Returns `null` when the scroll
 * position should be left alone: the list is not scrolled into, nothing above
 * the anchor changed, or no item survives to anchor on.
 *
 * The result is not clamped. Assigning it to `scrollTop` lets the browser clamp
 * to the new scrollable range.
 */
export const anchoredScrollTop = ({
  previousItems,
  nextItems,
  previousMargin,
  nextMargin,
  scrollTop,
}: {
  previousItems: readonly ScrollAnchorItem[];
  nextItems: readonly ScrollAnchorItem[];
  previousMargin: number;
  nextMargin: number;
  scrollTop: number;
}): number | null => {
  const offset = scrollTop - previousMargin;
  if (offset <= 0) return null;

  const nextStarts = new Map<string, number>();
  let nextStart = 0;
  for (const item of nextItems) {
    nextStarts.set(item.key, nextStart);
    nextStart += item.size;
  }

  // The last surviving item that starts at or above the viewport's top edge. A
  // loading footer can vanish when its page arrives; the closest preceding item
  // that is still there then provides the anchor.
  let oldStart = 0;
  let anchor: { oldStart: number; newStart: number } | undefined;
  for (const item of previousItems) {
    if (oldStart > offset) break;
    const start = nextStarts.get(item.key);
    if (start !== undefined) anchor = { oldStart, newStart: start };
    oldStart += item.size;
  }
  if (!anchor || anchor.newStart === anchor.oldStart) return null;
  return nextMargin + anchor.newStart + (offset - anchor.oldStart);
};
