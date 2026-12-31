// Dialog footer button order standard (PD-999, PD-1000): every footer puts cancel/dismiss before
// the confirm/primary action, and the DOM order matches the visual left-to-right order and Tab order.
// The finding/replace window is non-modal and has no confirm pair; its footer keeps the DOM, visual
// and Tab order equal for each reference layout (PD-596). Shared by the static guard
// (test-webui-footer-order.mjs) and the WebKit dialog audit (dialog-layout.mjs).

const CONFIRM_LABELS = new Set([
  "확인", "예", "삽입", "넣기", "열기", "실행", "저장", "만들기", "지움", "마침", "설치",
  "내보내기", "가져오기", "문서에 추가", "병합", "바꾸기", "보호 적용 시작",
]);

/** Strips surrounding whitespace and a trailing access-key marker such as `(A)`. */
export function normalizeFooterLabel(text) {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*\([A-Z]\)$/i, "")
    .trim();
}

const finite = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * Visual order of the visible footer buttons against their DOM order.
 * Horizontal rows go left to right (x); a button stacked under the previous one (same x) goes top to
 * bottom (y), which covers the vertical slide button column.
 */
export function footerVisualOrderViolations(buttons, rule = "footer-visual-order") {
  const list = Array.isArray(buttons) ? buttons.map((button) => ({ ...button, label: normalizeFooterLabel(button.text) })) : [];
  const out = [];
  let previous = null;
  for (const button of list) {
    const visible = button.visible ?? !button.hidden;
    if (!visible || !finite(button.x)) continue;
    const y = finite(button.y) ? button.y : null;
    if (previous) {
      const stacked = previous.y !== null && y !== null && Math.abs(button.x - previous.x) <= 0.5;
      const backwards = stacked ? y + 0.5 < previous.y : button.x + 0.5 < previous.x;
      if (backwards) {
        const name = button.id || button.label || "footer";
        out.push({
          rule,
          element: name,
          message: stacked
            ? `DOM order "${previous.label}" y=${Math.round(previous.y)} is not the visual top-to-bottom order with "${button.label}" y=${Math.round(y)}`
            : `DOM order "${previous.label}" x=${Math.round(previous.x)} is not the visual left-to-right order with "${button.label}" x=${Math.round(button.x)}`,
        });
      }
    }
    previous = { x: button.x, y, label: button.label || button.id || "footer" };
  }
  return out;
}

/**
 * Violations of one footer's button list.
 * Each button: `{ text, id?, primary?, close?, hidden?, visible?, x?, y? }`.
 * `visible` defaults to `!hidden`; `x` and `y` are only read for the visual-order check.
 */
export function footerOrderViolations(buttons) {
  const list = Array.isArray(buttons) ? buttons.map((button) => ({ ...button, label: normalizeFooterLabel(button.text) })) : [];
  const out = [];
  const hasConfirmLabel = list.some((button) => button.label === "확인");
  const isCancelLike = (button) => button.label === "취소"
    || button.label === "아니요"
    || button.label === "거부"
    || (button.label === "닫기" && !button.primary && hasConfirmLabel);

  let confirmIndex = list.findIndex((button) => button.label === "확인");
  if (confirmIndex < 0) confirmIndex = list.findIndex((button) => button.label === "예");
  if (confirmIndex < 0) confirmIndex = list.findIndex((button) => button.primary);
  if (confirmIndex < 0) confirmIndex = list.findIndex((button) => CONFIRM_LABELS.has(button.label));

  if (confirmIndex >= 0) {
    for (let index = confirmIndex + 1; index < list.length; index += 1) {
      const button = list[index];
      if (!isCancelLike(button)) continue;
      const confirm = list[confirmIndex];
      const name = button.id || button.label || `#${index}`;
      out.push({
        rule: "footer-order",
        element: name,
        message: `${button.label || name} at #${index} follows ${confirm.label || confirm.id || "confirm"} at #${confirmIndex}`,
      });
    }
  }

  out.push(...footerVisualOrderViolations(list));
  return out;
}

/** Extracts footer button records (the kit buttons, not menus nested in a footer) from a static HTML fragment. */
export function footerButtonsFromHtml(fragment) {
  return [...String(fragment).matchAll(/<(?:button|a)\b[\s\S]*?<\/(?:button|a)>/g)].flatMap((match) => {
    const raw = match[0];
    const open = raw.slice(0, raw.indexOf(">") + 1);
    const kitButton = /class="[^"]*\bdialog-btn\b/.test(open) || /\bdata-dialog-close\b/.test(open);
    if (!kitButton) return [];
    const text = raw
      .replace(/<[^>]*>/g, "")
      .replace(/&times;/g, "×")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim();
    return [{
      id: (open.match(/\bid="([^"]+)"/) || [])[1] || "",
      text,
      primary: /class="[^"]*\bdialog-btn-primary\b/.test(open),
      close: /\bdata-dialog-close\b/.test(open),
      hidden: /\bhidden\b/.test(open),
    }];
  });
}
