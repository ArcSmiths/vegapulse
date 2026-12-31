import { describe, expect, it } from 'vitest';
import { findNextFocusTarget } from './spatialNav';

function createBox(id: string, left: number, top: number, width: number, height: number): HTMLElement {
  const el = document.createElement('button');
  el.id = id;
  el.setAttribute('data-focusable', 'true');
  el.getBoundingClientRect = () =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;
  return el;
}

describe('Spatial navigation', () => {
  it('picks nearest aligned element in requested direction', () => {
    const a = createBox('a', 100, 100, 200, 100);
    const b = createBox('b', 340, 100, 200, 100);
    const c = createBox('c', 100, 240, 200, 100);
    const d = createBox('d', 340, 240, 200, 100);
    const all = [a, b, c, d];

    expect(findNextFocusTarget(a, 'right', all)).toBe(b);
    expect(findNextFocusTarget(a, 'down', all)).toBe(c);
    expect(findNextFocusTarget(d, 'left', all)).toBe(c);
    expect(findNextFocusTarget(d, 'up', all)).toBe(b);
  });

  it('honors explicit data-focus-* overrides', () => {
    const rail = createBox('nav-home', 20, 200, 80, 70);
    const card = createBox('card-1', 200, 180, 240, 240);
    card.setAttribute('data-focus-left', 'nav-home');

    expect(findNextFocusTarget(card, 'left', [rail, card])).toBe(rail);
  });
});
