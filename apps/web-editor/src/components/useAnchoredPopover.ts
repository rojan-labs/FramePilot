/**
 * Placement and dismissal for a popover portaled to `document.body`.
 *
 * Portaled so no ancestor's `overflow` or stacking context can clip or cover it, which means
 * the popover has to be positioned from the trigger's rect and an outside press has to be
 * tested against both elements.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/** Fixed-position coordinates for the portaled popover. */
export interface PopoverCoords {
  readonly top: number;
  readonly left: number;
  readonly minWidth: number;
  /** The side it ended up on, so it can grow from the edge nearest its trigger. */
  readonly side: 'top' | 'bottom';
}

/** Gap between trigger and popover, and the viewport safe margin (px). */
const POPOVER_GAP = 4;
const VIEWPORT_MARGIN = 8;

/**
 * Open on the preferred side, flip when that side lacks room and the other has more, then
 * clamp to the viewport.
 */
function positionPopover(
  trigger: DOMRect,
  popover: { width: number; height: number },
  prefer: 'down' | 'up',
): PopoverCoords {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const spaceBelow = vh - trigger.bottom;
  const spaceAbove = trigger.top;
  const needed = popover.height + POPOVER_GAP + VIEWPORT_MARGIN;

  let up = prefer === 'up';
  if (up && spaceAbove < needed && spaceBelow > spaceAbove) up = false;
  else if (!up && spaceBelow < needed && spaceAbove > spaceBelow) up = true;

  const rawTop = up ? trigger.top - POPOVER_GAP - popover.height : trigger.bottom + POPOVER_GAP;
  const maxTop = Math.max(VIEWPORT_MARGIN, vh - popover.height - VIEWPORT_MARGIN);
  const width = Math.max(popover.width, trigger.width);
  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN);
  return {
    top: Math.min(Math.max(rawTop, VIEWPORT_MARGIN), maxTop),
    left: Math.min(Math.max(trigger.left, VIEWPORT_MARGIN), maxLeft),
    minWidth: trigger.width,
    side: up ? 'top' : 'bottom',
  };
}

export interface AnchoredPopoverOptions {
  readonly open: boolean;
  readonly triggerRef: RefObject<HTMLElement | null>;
  readonly popoverRef: RefObject<HTMLElement | null>;
  readonly prefer: 'down' | 'up';
  /** Called for a press outside both the trigger and the popover. */
  readonly onDismiss: () => void;
  /** Changes when the content does, so a taller list is placed again. */
  readonly contentKey: string | number;
}

/**
 * Keep a portaled popover pinned to its trigger while open.
 *
 * @returns The coordinates, or `null` until the first measurement lands.
 */
export function useAnchoredPopover({
  open,
  triggerRef,
  popoverRef,
  prefer,
  onDismiss,
  contentKey,
}: AnchoredPopoverOptions): PopoverCoords | null {
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      onDismiss();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, onDismiss, popoverRef, triggerRef]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    const reposition = (): void => {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const size = { width: popover?.offsetWidth ?? rect.width, height: popover?.offsetHeight ?? 0 };
      setCoords(positionPopover(rect, size, prefer));
    };
    reposition();
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open, prefer, contentKey, popoverRef, triggerRef]);

  return coords;
}
