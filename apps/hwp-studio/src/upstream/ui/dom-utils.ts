const SVG_ROOT = 'svg';
const MAX_SVG_MARKUP_CHARS = 2 * 1024 * 1024;
const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'audio',
  'video',
  'handler',
  'listener',
  'set',
  'animate',
  'animatemotion',
  'animatetransform',
]);

function sanitizeSvgNode(el: Element): void {
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    const val = attr.value.trim();
    if (name.startsWith('on')) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action' || name === 'formaction') {
      if (!val.startsWith('#') || /[\s\x00-\x1f\x7f]/.test(val)) {
        el.removeAttribute(attr.name);
      }
      continue;
    }
    if (name === 'style' && /(?:javascript:|expression\s*\(|url\s*\()/i.test(val)) {
      el.removeAttribute(attr.name);
    }
  }
  for (const child of Array.from(el.children)) {
    if (FORBIDDEN_SVG_TAGS.has(child.localName.toLowerCase())) {
      child.remove();
    } else {
      sanitizeSvgNode(child);
    }
  }
}

/** SVG XML 문자열을 안전하게 검증·정화해 대상 요소에 추가한다. */
export function appendSvgMarkup(parent: Element, svgMarkup: string): void {
  if (typeof svgMarkup !== 'string' || svgMarkup.length === 0 || svgMarkup.length > MAX_SVG_MARKUP_CHARS) return;
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(svgMarkup)) return;
  const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return;

  const root = parsed.documentElement;
  if (root.localName.toLowerCase() !== SVG_ROOT) return;

  sanitizeSvgNode(root);
  parent.appendChild(document.importNode(root, true));
}

export function makeOption(value: string, label: string): HTMLOptionElement {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  return option;
}
