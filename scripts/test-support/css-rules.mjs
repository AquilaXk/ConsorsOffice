// Stylesheet helpers for the WebUI contract tests (no declaration parsing by regex).

const HEX_DIGITS = "0123456789abcdefABCDEF";
const MIN_HEX_COLOR_DIGITS = 3;
const COLOR_FUNCTIONS = ["rgb(", "rgba(", "hsl(", "hsla("];

export function hasColorLiteral(text) {
  if (COLOR_FUNCTIONS.some((fn) => text.includes(fn))) return true;
  for (let at = text.indexOf("#"); at >= 0; at = text.indexOf("#", at + 1)) {
    let digits = 0;
    while (HEX_DIGITS.includes(text[at + 1 + digits] ?? "x")) digits += 1;
    if (digits >= MIN_HEX_COLOR_DIGITS) return true;
  }
  return false;
}

function stripComments(css) {
  return css.split("*/").map((part) => part.slice(0, part.includes("/*") ? part.indexOf("/*") : part.length)).join("");
}

/** Index of the `}` that closes the `{` at `open`, or `limit` when the block never closes. */
function matchingBrace(css, open, limit) {
  let depth = 0;
  for (let i = open; i < limit; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return limit;
}

/** Rule blocks (`selector { body }`) of a stylesheet whose selector mentions one of `needles`. At-rule blocks (`@media`) are unwrapped so their inner rules carry the real selector. */
export function rulesFor(css, needles) {
  const rules = [];
  const stripped = stripComments(css);
  const visit = (start, end) => {
    let selectorStart = start;
    for (let i = start; i < end; i += 1) {
      if (stripped[i] === ";") {
        selectorStart = i + 1;
      } else if (stripped[i] === "{") {
        const selector = stripped.slice(selectorStart, i).trim();
        const close = matchingBrace(stripped, i, end);
        if (selector.startsWith("@")) visit(i + 1, close);
        else if (needles.some((needle) => selector.includes(needle))) rules.push({ selector, body: stripped.slice(i + 1, close) });
        i = close;
        selectorStart = close + 1;
      }
    }
  };
  visit(0, stripped.length);
  return rules;
}

/** Stylesheet with comments removed and at-rule blocks (`@media`, `@supports`, …) dropped, for reading theme token blocks. */
export function withoutAtRuleBlocks(css) {
  const stripped = stripComments(css);
  let out = "";
  for (let i = 0; i < stripped.length; i += 1) {
    const startsAtRule = stripped[i] === "@" && (i === 0 || /[\s;{}]/.test(stripped[i - 1]));
    if (!startsAtRule) {
      out += stripped[i];
      continue;
    }
    let next = i + 1;
    while (next < stripped.length && stripped[next] !== ";" && stripped[next] !== "{") next += 1;
    if (next >= stripped.length || stripped[next] === ";") {
      i = next;
      out += " ";
      continue;
    }
    i = matchingBrace(stripped, next, stripped.length);
    out += " ";
  }
  return out;
}

/** The rule block whose selector list (`a, b`) contains exactly `selector`. */
export function ruleWithSelector(css, selector) {
  return rulesFor(css, [selector]).find((rule) => rule.selector.split(",").some((part) => part.trim() === selector));
}
