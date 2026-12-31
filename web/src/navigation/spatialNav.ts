export type NavDirection = 'up' | 'down' | 'left' | 'right';

export interface SpatialCandidate {
  id: string;
  rect: DOMRect;
  element: HTMLElement;
}

export function getFocusableElements(root: ParentNode = document): HTMLElement[] {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-focusable="true"]'));
  return nodes.filter((el) => {
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (el.hasAttribute('disabled')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
}

function getCenter(rect: DOMRect): { x: number; y: number } {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

export function findNextFocusTarget(
  current: HTMLElement,
  direction: NavDirection,
  candidates: HTMLElement[],
): HTMLElement | null {
  const overrideAttr = `data-focus-${direction}`;
  const overrideId = current.getAttribute(overrideAttr);
  if (overrideId) {
    const explicit = candidates.find(
      (el) => el.id === overrideId || el.getAttribute('data-focus-key') === overrideId,
    );
    if (explicit) return explicit;
  }

  const originRect = current.getBoundingClientRect();
  const origin = getCenter(originRect);

  let best: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const el of candidates) {
    if (el === current) continue;
    const rect = el.getBoundingClientRect();
    const target = getCenter(rect);

    const dx = target.x - origin.x;
    const dy = target.y - origin.y;

    let primary = 0;
    let secondary = 0;
    let overlapsAxis = false;

    switch (direction) {
      case 'left':
        if (dx >= -2) continue;
        primary = originRect.left - rect.right;
        if (primary < -originRect.width * 0.35) {
          primary = -dx;
        }
        overlapsAxis = rect.bottom > originRect.top + 4 && rect.top < originRect.bottom - 4;
        secondary = overlapsAxis ? 0 : Math.abs(dy);
        break;
      case 'right':
        if (dx <= 2) continue;
        primary = rect.left - originRect.right;
        if (primary < -originRect.width * 0.35) {
          primary = dx;
        }
        overlapsAxis = rect.bottom > originRect.top + 4 && rect.top < originRect.bottom - 4;
        secondary = overlapsAxis ? 0 : Math.abs(dy);
        break;
      case 'up':
        if (dy >= -2) continue;
        primary = originRect.top - rect.bottom;
        if (primary < -originRect.height * 0.35) {
          primary = -dy;
        }
        overlapsAxis = rect.right > originRect.left + 4 && rect.left < originRect.right - 4;
        secondary = overlapsAxis ? 0 : Math.abs(dx);
        break;
      case 'down':
        if (dy <= 2) continue;
        primary = rect.top - originRect.bottom;
        if (primary < -originRect.height * 0.35) {
          primary = dy;
        }
        overlapsAxis = rect.right > originRect.left + 4 && rect.left < originRect.right - 4;
        secondary = overlapsAxis ? 0 : Math.abs(dx);
        break;
    }

    const safePrimary = Math.max(0, primary);
    const axisPenalty = overlapsAxis ? 0.85 : 2.35;
    const score = safePrimary + secondary * axisPenalty + (Math.hypot(dx, dy) * 0.05);

    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

export function focusElement(el: HTMLElement | null): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  } catch {
    el.scrollIntoView();
  }
  return true;
}

export function pickInitialFocus(root: ParentNode = document): HTMLElement | null {
  const preferred = root.querySelector<HTMLElement>('[data-focus-initial="true"][data-focusable="true"]');
  if (preferred) return preferred;
  const all = getFocusableElements(root);
  return all[0] ?? null;
}

export function isTextInputFocused(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || (el as HTMLElement).isContentEditable) return true;
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return type !== 'button' && type !== 'submit' && type !== 'checkbox';
  }
  return false;
}
