(function (host) {
  "use strict";

  const UNICODE_ALNUM_RE = /^[\p{L}\p{N}]$/u;
  const UNICODE_ALPHA_RE = /^\p{L}$/u;

  // ASCII_CLASS bitmask: 1=digit, 2=upper, 4=lower, 8=email_punct, 16=card_sep, 32=passport_type
  const ASCII_CLASS = new Uint8Array(128);
  for (let c = 48; c <= 57; c += 1) ASCII_CLASS[c] |= 1;
  for (let c = 65; c <= 90; c += 1) ASCII_CLASS[c] |= 2;
  for (let c = 97; c <= 122; c += 1) ASCII_CLASS[c] |= 4;
  for (const ch of ["_", "%", "+", "-"]) ASCII_CLASS[ch.charCodeAt(0)] |= 8;
  for (const ch of ["-", " ", "\t", "\n", "\r", "\f"]) ASCII_CLASS[ch.charCodeAt(0)] |= 16;
  for (const ch of ["M", "S", "R", "O", "D", "G"]) ASCII_CLASS[ch.charCodeAt(0)] |= 32;

  function isAsciiDigitCode(c) {
    return c < 128 && (ASCII_CLASS[c] & 1) !== 0;
  }

  function isUnicodeAlnum(ch) {
    if (!ch) return false;
    const cp = ch.charCodeAt(0);
    if (cp < 128) return (ASCII_CLASS[cp] & 7) !== 0;
    return UNICODE_ALNUM_RE.test(ch);
  }

  function isUnicodeAlpha(ch) {
    return UNICODE_ALPHA_RE.test(ch);
  }

  function charAlphaScript(ch) {
    const code = ch.codePointAt(0);
    if (code < 128) return (ASCII_CLASS[code] & 6) !== 0 ? 1 : 0;
    if (isUnicodeAlpha(ch)) return 2;
    return 0;
  }

  function isEmailLocalNonDot(ch) {
    if (!ch) return false;
    const cp = ch.charCodeAt(0);
    if (cp < 128) return (ASCII_CLASS[cp] & 15) !== 0;
    return UNICODE_ALNUM_RE.test(ch);
  }

  function readCodePointAt(str, pos) {
    const cp = str.codePointAt(pos);
    const step = cp > 0xffff ? 2 : 1;
    return { ch: str.slice(pos, pos + step), step };
  }

  function readPrevCodePoint(str, pos) {
    if (pos <= 0) return null;
    // A code point above 0xFFFF at pos - 2 means chars pos-2..pos-1 form a surrogate pair.
    if (pos >= 2 && str.codePointAt(pos - 2) > 0xffff) return str.slice(pos - 2, pos);
    return str[pos - 1];
  }

  // One DNS label: alphanumerics (single script) and inner hyphens.
  function scanDomainLabelJs(str, labelStart) {
    let cursor = labelStart;
    let labelChars = 0;
    let allAlpha = true;
    let prevHyphen = false;
    let labelScript = 0;
    while (cursor < str.length) {
      const { ch, step } = readCodePointAt(str, cursor);
      if (ch === "-") {
        if (cursor === labelStart) break;
        allAlpha = false;
        prevHyphen = true;
        cursor += 1;
        labelChars += 1;
        continue;
      }
      if (!isUnicodeAlnum(ch)) break;
      const sc = charAlphaScript(ch);
      if (sc === 0) allAlpha = false;
      else if (labelScript !== 0 && labelScript !== sc) break;
      else labelScript = sc;
      prevHyphen = false;
      cursor += step;
      labelChars += 1;
    }
    return { endPos: cursor, allAlpha, labelChars, prevHyphen };
  }

  // Start of the next label when a dot is followed by an alphanumeric, otherwise -1.
  function nextDomainLabelStartJs(str, cursor) {
    const afterDot = cursor + 1;
    if (str[cursor] !== "." || afterDot >= str.length) return -1;
    return isUnicodeAlnum(readCodePointAt(str, afterDot).ch) ? afterDot : -1;
  }

  // The match ends at the last label that can be a TLD (all letters, 2+ chars) with a label before it.
  function domainEndFromLabelsJs(labels) {
    while (labels.length >= 2) {
      const last = labels.at(-1);
      if (last.allAlpha && last.labelChars >= 2) return last.endPos;
      labels.pop();
    }
    return -1;
  }

  function scanDomainAfterAtJs(str, domStart) {
    if (domStart >= str.length) return -1;
    let cursor = domStart;
    const labels = [];
    while (cursor < str.length) {
      const label = scanDomainLabelJs(str, cursor);
      if (label.endPos === cursor || label.prevHyphen) break;
      labels.push({ endPos: label.endPos, allAlpha: label.allAlpha, labelChars: label.labelChars });
      const nextStart = nextDomainLabelStartJs(str, label.endPos);
      if (nextStart < 0) break;
      cursor = nextStart;
    }
    return domainEndFromLabelsJs(labels);
  }

  const EMAIL_BLOCKING_PREV_CHARS = new Set([".", "_", "%", "+", "-"]);

  function emailMissJs(skipUntil) {
    return { matchedLen: 0, skipUntil };
  }

  // A local part cannot start right after these characters (or inside an alphanumeric run of one script).
  function isBlockedByPrevCodePointJs(prevCh, firstCh) {
    if (prevCh === null) return false;
    if (EMAIL_BLOCKING_PREV_CHARS.has(prevCh)) return true;
    if (!isUnicodeAlnum(prevCh)) return false;
    const prevScript = charAlphaScript(prevCh);
    const curScript = charAlphaScript(firstCh);
    return prevScript === 0 || curScript === 0 || prevScript === curScript;
  }

  // Scans the local part; returns { p, prevWasDot } or { abortAt } when the candidate is rejected.
  function scanEmailLocalPartJs(str, idx) {
    let p = idx;
    let prevWasDot = false;
    let atomScript = 0;
    while (p < str.length) {
      const { ch, step } = readCodePointAt(str, p);
      if (ch === ".") {
        if (prevWasDot) return { abortAt: p + 1 };
        prevWasDot = true;
        atomScript = 0;
        p += 1;
        continue;
      }
      if (!isEmailLocalNonDot(ch)) break;
      const sc = charAlphaScript(ch);
      if (sc !== 0) {
        if (atomScript !== 0 && atomScript !== sc) return { abortAt: p };
        atomScript = sc;
      }
      prevWasDot = false;
      p += step;
    }
    return { p, prevWasDot };
  }

  function scanEmailAtJs(str, idx) {
    if (idx >= str.length) return emailMissJs(str.length);
    const first = readCodePointAt(str, idx);
    const stepOne = idx + first.step;
    if (!isEmailLocalNonDot(first.ch)) return emailMissJs(stepOne);
    if (isBlockedByPrevCodePointJs(readPrevCodePoint(str, idx), first.ch)) return emailMissJs(stepOne);
    const local = scanEmailLocalPartJs(str, idx);
    if (local.abortAt !== undefined) return emailMissJs(local.abortAt);
    const { p, prevWasDot } = local;
    if (p >= str.length || str[p] !== "@") return emailMissJs(Math.max(p, stepOne));
    if (prevWasDot) return emailMissJs(p + 1);
    const endDom = scanDomainAfterAtJs(str, p + 1);
    if (endDom < 0) return emailMissJs(p + 1);
    return { matchedLen: endDom - idx, skipUntil: endDom };
  }

  function isValidRrnAtJs(str, idx, genderIdx) {
    const month = (str.charCodeAt(idx + 2) - 48) * 10 + (str.charCodeAt(idx + 3) - 48);
    const day = (str.charCodeAt(idx + 4) - 48) * 10 + (str.charCodeAt(idx + 5) - 48);
    const gender = str.charCodeAt(genderIdx) - 48;
    return month >= 1 && month <= 12 && day >= 1 && day <= 31 && gender >= 1 && gender <= 8;
  }

  function matchRrnAtJs(str, idx) {
    if (!allDigitsJs(str, idx, 6) || (idx > 0 && isAsciiDigitCode(str.charCodeAt(idx - 1)))) return null;
    if (
      idx + 14 <= str.length &&
      str.charCodeAt(idx + 6) === 45 &&
      allDigitsJs(str, idx + 7, 7) &&
      isValidRrnAtJs(str, idx, idx + 7) &&
      (idx + 14 === str.length || !isAsciiDigitCode(str.charCodeAt(idx + 14)))
    ) {
      return { len: 14, replacement: "******-*******" };
    }
    if (
      idx + 13 <= str.length &&
      allDigitsJs(str, idx + 6, 7) &&
      isValidRrnAtJs(str, idx, idx + 6) &&
      (idx + 13 === str.length || !isAsciiDigitCode(str.charCodeAt(idx + 13)))
    ) {
      return { len: 13, replacement: "******-*******" };
    }
    return null;
  }

  function consumeDigitsJs(str, pos, minLen, maxLen) {
    let end = pos;
    while (end < str.length && end - pos < maxLen && isAsciiDigitCode(str.charCodeAt(end))) {
      end += 1;
    }
    return end - pos >= minLen ? end : -1;
  }

  function isPhoneSepChar(ch) {
    return ch === "-" || ch === "." || ch === " ";
  }

  function skipPhoneSepJs(str, p) {
    return p < str.length && isPhoneSepChar(str[p]) ? p + 1 : p;
  }

  function endsDigitRunJs(str, pos) {
    return pos === str.length || !isAsciiDigitCode(str.charCodeAt(pos));
  }

  // +82 [sep] area(1-3) [sep] mid(3-4) [sep] last(4)
  function matchIntlPhoneJs(str, idx) {
    if (!str.startsWith("+82", idx)) return null;
    const pArea = consumeDigitsJs(str, skipPhoneSepJs(str, idx + 3), 1, 3);
    if (pArea <= 0) return null;
    const pMid = consumeDigitsJs(str, skipPhoneSepJs(str, pArea), 3, 4);
    if (pMid <= 0) return null;
    const pEnd = consumeDigitsJs(str, skipPhoneSepJs(str, pMid), 4, 4);
    if (pEnd > 0 && endsDigitRunJs(str, pEnd)) return { len: pEnd - idx, replacement: "+82-**-****-****" };
    return null;
  }

  // mid(3-4) sep last(4) starting at midStart; returns the end offset or -1.
  function matchSeparatedTailJs(str, midStart, sep) {
    const pMid = consumeDigitsJs(str, midStart, 3, 4);
    if (!(pMid > 0 && pMid < str.length && str[pMid] === sep)) return -1;
    const pEnd = consumeDigitsJs(str, pMid + 1, 4, 4);
    return pEnd > 0 && endsDigitRunJs(str, pEnd) ? pEnd : -1;
  }

  function matchMobilePhoneJs(str, idx) {
    if (idx + 10 > str.length || str.charCodeAt(idx) !== 48 || str.charCodeAt(idx + 1) !== 49) return null;
    const c2 = str.charCodeAt(idx + 2);
    if (c2 !== 48 && c2 !== 49 && (c2 < 54 || c2 > 57)) return null;
    const prefix3 = str.slice(idx, idx + 3);
    const replacement = prefix3 + "-****-****";
    const p = idx + 3;
    if (p < str.length && isPhoneSepChar(str[p])) {
      const pEnd = matchSeparatedTailJs(str, p + 1, str[p]);
      return pEnd > 0 ? { len: pEnd - idx, replacement } : null;
    }
    const compact = allDigitsJs(str, idx + 3, 8) && endsDigitRunJs(str, idx + 11);
    return compact ? { len: 11, replacement } : null;
  }

  function matchLandlinePhoneJs(str, idx) {
    if (idx + 9 > str.length || str.charCodeAt(idx) !== 48) return null;
    const c1 = str.charCodeAt(idx + 1);
    let areaLen = 0;
    if (c1 === 50) {
      areaLen = 2;
    } else if (c1 >= 51 && c1 <= 54) {
      const c2 = str.charCodeAt(idx + 2);
      if (c2 >= 49 && c2 <= 53) areaLen = 3;
    }
    if (areaLen === 0) return null;
    const sep = str[idx + areaLen];
    if (!isPhoneSepChar(sep)) return null;
    const pEnd = matchSeparatedTailJs(str, idx + areaLen + 1, sep);
    if (pEnd < 0) return null;
    return { len: pEnd - idx, replacement: areaLen === 2 ? "02-****-****" : "***-****-****" };
  }

  function matchPhoneAtJs(str, idx) {
    if (idx > 0 && (isAsciiDigitCode(str.charCodeAt(idx - 1)) || str.charCodeAt(idx - 1) === 43)) {
      return null;
    }
    return matchIntlPhoneJs(str, idx) ?? matchMobilePhoneJs(str, idx) ?? matchLandlinePhoneJs(str, idx);
  }

  // Card / bank account / passport / driver's licence / business registration numbers.
  // Mirrors crates/consorsoffice-app/src/pii_identifiers.rs.
  const BANK_ACCOUNT_GROUPS = [
    [3, 2, 6], [3, 3, 6], [3, 6, 3], [3, 6, 5], [4, 3, 6], [4, 2, 7], [6, 2, 6], [3, 4, 4, 2], [3, 6, 2, 3],
  ];
  const isHyphenChar = (ch) => ch === "-";
  const isCardSepChar = (ch) => {
    if (!ch) return false;
    const cp = ch.charCodeAt(0);
    return cp < 128 && (ASCII_CLASS[cp] & 16) !== 0;
  };
  const isAsciiUpperChar = (ch) => {
    if (!ch) return false;
    const cp = ch.charCodeAt(0);
    return cp < 128 && (ASCII_CLASS[cp] & 2) !== 0;
  };
  const isAsciiAlnumChar = (ch) => {
    if (!ch) return false;
    const cp = ch.charCodeAt(0);
    return cp < 128 && (ASCII_CLASS[cp] & 7) !== 0;
  };
  // Card 4-4-4-4, driver's licence 2-2-6-2, business registration 3-2-5, then bank accounts.
  const IDENTIFIER_DIGIT_LAYOUTS = [
    [[4, 4, 4, 4], isCardSepChar],
    [[2, 2, 6, 2], isHyphenChar],
    [[3, 2, 5], isHyphenChar],
    ...BANK_ACCOUNT_GROUPS.map((groups) => [groups, isHyphenChar]),
  ];

  function allDigitsJs(str, from, len) {
    if (from + len > str.length) return false;
    for (let i = from; i < from + len; i += 1) {
      if (!isAsciiDigitCode(str.charCodeAt(i))) return false;
    }
    return true;
  }

  function matchDigitGroupsJs(str, idx, groups, isSep) {
    let p = idx;
    for (let i = 0; i < groups.length; i += 1) {
      if (i > 0) {
        if (p >= str.length || !isSep(str[p])) return 0;
        p += 1;
      }
      if (!allDigitsJs(str, p, groups[i])) return 0;
      p += groups[i];
    }
    if (p < str.length && isAsciiDigitCode(str.charCodeAt(p))) return 0;
    return p - idx;
  }

  function passesLuhnJs(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i += 1) {
      let v = digits.charCodeAt(digits.length - 1 - i) - 48;
      if (i % 2 === 1) {
        v *= 2;
        if (v > 9) v -= 9;
      }
      sum += v;
    }
    return sum % 10 === 0;
  }

  function matchContiguousCardJs(str, idx) {
    const first = str.charCodeAt(idx);
    if (!((first >= 50 && first <= 54) || first === 57)) return 0;
    let end = idx;
    while (end < str.length && end - idx < 20 && isAsciiDigitCode(str.charCodeAt(end))) end += 1;
    const len = end - idx;
    if (len < 13 || len > 19 || (end < str.length && isAsciiDigitCode(str.charCodeAt(end)))) return 0;
    return passesLuhnJs(str.slice(idx, end)) ? len : 0;
  }

  function matchPassportJs(str, idx) {
    if ((idx > 0 && isAsciiAlnumChar(str[idx - 1])) || idx + 9 > str.length) return 0;
    const c0 = str.charCodeAt(idx);
    const isType = c0 < 128 && (ASCII_CLASS[c0] & 32) !== 0;
    const legacy = isType && allDigitsJs(str, idx + 1, 8);
    const newFormat =
      isType && allDigitsJs(str, idx + 1, 3) && isAsciiUpperChar(str[idx + 4]) && allDigitsJs(str, idx + 5, 4);
    const twoLetter = isAsciiUpperChar(str[idx]) && isAsciiUpperChar(str[idx + 1]) && allDigitsJs(str, idx + 2, 7);
    if (!(legacy || newFormat || twoLetter)) return 0;
    if (idx + 9 < str.length && isAsciiAlnumChar(str[idx + 9])) return 0;
    return 9;
  }

  function matchIdentifierAtJs(str, idx) {
    if (isAsciiUpperChar(str[idx])) return matchPassportJs(str, idx);
    if (!isAsciiDigitCode(str.charCodeAt(idx)) || (idx > 0 && isAsciiDigitCode(str.charCodeAt(idx - 1)))) {
      return 0;
    }
    for (const [groups, isSep] of IDENTIFIER_DIGIT_LAYOUTS) {
      const len = matchDigitGroupsJs(str, idx, groups, isSep);
      if (len > 0) return len;
    }
    return matchContiguousCardJs(str, idx);
  }

  function tryParseJsonEnvelope(rawText) {
    if (!rawText.trimStart().startsWith("{")) {
      return null;
    }
    try {
      const parsed = JSON.parse(rawText);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_err) {
      // Malformed JSON is treated as absent input.
      return null;
    }
  }

  function matchNonEmailPiiAtJs(text, idx) {
    const rrn = matchRrnAtJs(text, idx);
    if (rrn) return { kind: "resident", len: rrn.len, replacement: rrn.replacement };
    const ph = matchPhoneAtJs(text, idx);
    if (ph) return { kind: "phone", len: ph.len, replacement: ph.replacement };
    const idLen = matchIdentifierAtJs(text, idx);
    if (idLen <= 0) return null;
    return { kind: "identifier", len: idLen, replacement: text.slice(idx, idx + idLen).replace(/[A-Za-z0-9]/g, "*") };
  }

  function strippedMetadataFieldsJs(metaMap) {
    if (!metaMap) return [];
    return Object.keys(metaMap).filter((k) => {
      const val = metaMap[k];
      return k.trim() && val !== null && val !== undefined && String(val).trim() !== "";
    });
  }

  // Accepts either (text, metadata) or a JSON envelope { text, metadata } as the text argument.
  function resolveScrubInputJs(rawInput, metadataObj) {
    const text = String(rawInput ?? "");
    if (metadataObj && typeof metadataObj === "object") return { text, metaMap: metadataObj };
    const parsed = tryParseJsonEnvelope(text);
    if (!parsed || typeof parsed.text !== "string") return { text, metaMap: null };
    const hasMeta = parsed.metadata && typeof parsed.metadata === "object";
    return { text: parsed.text, metaMap: hasMeta ? parsed.metadata : null };
  }

  function localScrubPii(rawInput, metadataObj) {
    const { text, metaMap } = resolveScrubInputJs(rawInput, metadataObj);
    let scrubbedText = "";
    const counts = { resident: 0, phone: 0, email: 0, identifier: 0 };
    const spans = [];
    let idx = 0;
    let plainStart = 0;
    let emailFailedUntil = 0;

    while (idx < text.length) {
      let hit = null;
      if (idx >= emailFailedUntil) {
        const em = scanEmailAtJs(text, idx);
        if (em.matchedLen > 0) hit = { kind: "email", len: em.matchedLen, replacement: "***@***" };
        else emailFailedUntil = em.skipUntil;
      }
      hit ??= matchNonEmailPiiAtJs(text, idx);
      if (hit) {
        if (idx > plainStart) scrubbedText += text.slice(plainStart, idx);
        scrubbedText += hit.replacement;
        spans.push({ start: idx, end: idx + hit.len, replacement: hit.replacement });
        counts[hit.kind] += 1;
        idx += hit.len;
        plainStart = idx;
        continue;
      }
      idx += text.codePointAt(idx) > 0xffff ? 2 : 1;
    }
    if (plainStart === 0) scrubbedText = text;
    else if (plainStart < text.length) scrubbedText += text.slice(plainStart);

    return {
      scrubbedText,
      maskedResidentIds: counts.resident,
      maskedPhoneNumbers: counts.phone,
      maskedEmails: counts.email,
      maskedIdentifierNumbers: counts.identifier,
      totalMasked: counts.resident + counts.phone + counts.email + counts.identifier,
      spans,
      strippedMetadataFields: strippedMetadataFieldsJs(metaMap),
    };
  }

  host.__CONSORSOFFICE_LOCAL_SCRUB_PII__ = localScrubPii;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
