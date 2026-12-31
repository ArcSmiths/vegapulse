const centre = ({ left, top, width, height }: DOMRect) => [left + width / 2, top + height / 2];

/** The element closest to a place on screen. Picks up the D-pad focus after its button went away. */
export function nearestTo(place: DOMRect, elements: HTMLElement[]): HTMLElement | null {
  const [x, y] = centre(place);
  let nearest: HTMLElement | null = null;
  let shortest = Number.POSITIVE_INFINITY;
  for (const element of elements) {
    const [ex, ey] = centre(element.getBoundingClientRect());
    const distance = Math.hypot(ex - x, ey - y);
    if (distance >= shortest) continue;
    shortest = distance;
    nearest = element;
  }
  return nearest;
}
