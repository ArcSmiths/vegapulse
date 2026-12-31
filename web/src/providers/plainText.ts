const BLOCK_END = /<\/(?:p|div|li|h[1-6]|tr|blockquote)\s*>|<br\s*\/?>/gi;

/**
 * Converts feed markup to plain text. Parsing happens in a detached document that never runs scripts
 * or loads resources.
 */
export function toPlainText(markup: string | null | undefined, maxLength = 4000): string {
  if (!markup) return '';
  let text = markup;
  if (/[<&]/.test(markup)) {
    const source = markup.slice(0, maxLength * 5).replace(BLOCK_END, '$&\n');
    const body = new DOMParser().parseFromString(source, 'text/html').body;
    body.querySelectorAll('script,style,template').forEach((node) => node.remove());
    text = body.textContent ?? '';
  }
  return text
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLength);
}
/** Single-line variant for titles and names. */
export function toPlainLine(markup: string | null | undefined, maxLength = 300): string {
  return toPlainText(markup, maxLength).replace(/\s+/g, ' ').trim();
}
