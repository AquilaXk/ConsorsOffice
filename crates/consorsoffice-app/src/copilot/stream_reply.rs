//! 스트림으로 들어오는 JSON(`emit_copilot_turn` 인자 및 비네이티브 평문 `{"reply":...}`)에서
//! `operations`·`toolCalls` JSON 원문을 숨기고 `"reply"` 문자열 값만 서로게이트 안전하게 증분 추출한다.

fn parse_hex4(bytes: &[u8]) -> Option<u16> {
    if bytes.len() < 4 {
        return None;
    }
    let s = std::str::from_utf8(&bytes[..4]).ok()?;
    u16::from_str_radix(s, 16).ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StringRole {
    Key,
    ReplyValue,
    Skip,
}

#[derive(Debug, Default)]
enum ScanPhase {
    #[default]
    Leading,
    Top,
    InString(StringRole),
    Done,
}

enum EscapeStep {
    Done(usize),
    NeedMore,
    Stop,
}

/// JSON 객체에서 최상위 `"reply"` 문자열 값을 바이트당 한 번만 훑어 증분 출력한다.
#[derive(Debug, Default)]
pub(super) struct ReplyPrefixScanner {
    phase: ScanPhase,
    depth: usize,
    expecting_key: bool,
    saw_reply_key: bool,
    key_matches: bool,
    key_len: usize,
    pending: Vec<u8>,
    #[cfg(test)]
    examined: usize,
}

impl ReplyPrefixScanner {
    #[cfg(test)]
    pub(super) fn examined(&self) -> usize {
        self.examined
    }

    fn emit_char(&mut self, role: StringRole, ch: char, out: &mut String) {
        match role {
            StringRole::Key => {
                const REPLY: [char; 5] = ['r', 'e', 'p', 'l', 'y'];
                if self.key_len >= REPLY.len() || ch != REPLY[self.key_len] {
                    self.key_matches = false;
                }
                self.key_len = self.key_len.saturating_add(1);
            }
            StringRole::ReplyValue => out.push(ch),
            StringRole::Skip => {}
        }
    }

    fn decode_escape(
        &mut self,
        bytes: &[u8],
        start: usize,
        role: StringRole,
        out: &mut String,
    ) -> EscapeStep {
        if start + 1 >= bytes.len() {
            return EscapeStep::NeedMore;
        }
        let simple = match bytes[start + 1] {
            b'"' => Some('"'),
            b'\\' => Some('\\'),
            b'/' => Some('/'),
            b'n' => Some('\n'),
            b'r' => Some('\r'),
            b't' => Some('\t'),
            b'b' => Some('\x08'),
            b'f' => Some('\x0c'),
            _ => None,
        };
        if let Some(ch) = simple {
            self.emit_char(role, ch, out);
            return EscapeStep::Done(start + 2);
        }
        let esc = bytes[start + 1];
        if esc != b'u' {
            if esc.is_ascii() {
                self.emit_char(role, char::from(esc), out);
                return EscapeStep::Done(start + 2);
            }
            return EscapeStep::Stop;
        }
        if start + 6 > bytes.len() {
            return EscapeStep::NeedMore;
        }
        let Some(hi) = parse_hex4(&bytes[start + 2..start + 6]) else {
            return EscapeStep::Stop;
        };
        if !(0xD800..=0xDBFF).contains(&hi) {
            self.emit_char(
                role,
                char::from_u32(u32::from(hi)).unwrap_or('\u{FFFD}'),
                out,
            );
            return EscapeStep::Done(start + 6);
        }
        let len = bytes.len();
        if start + 6 == len
            || (start + 7 == len && bytes[start + 6] == b'\\')
            || (start + 12 > len
                && start + 8 <= len
                && bytes[start + 6] == b'\\'
                && bytes[start + 7] == b'u')
        {
            return EscapeStep::NeedMore;
        }
        if start + 12 <= len && bytes[start + 6] == b'\\' && bytes[start + 7] == b'u' {
            if let Some(lo) = parse_hex4(&bytes[start + 8..start + 12])
                .filter(|lo| (0xDC00..=0xDFFF).contains(lo))
            {
                let cp = 0x10000 + ((u32::from(hi) - 0xD800) << 10) + (u32::from(lo) - 0xDC00);
                self.emit_char(role, char::from_u32(cp).unwrap_or('\u{FFFD}'), out);
                return EscapeStep::Done(start + 12);
            }
        }
        self.emit_char(role, '\u{FFFD}', out);
        EscapeStep::Done(start + 6)
    }

    fn process_bytes(&mut self, bytes: &[u8], out: &mut String) {
        #[cfg(test)]
        {
            self.examined = self.examined.saturating_add(bytes.len());
        }
        let mut i = 0usize;
        while i < bytes.len() {
            match self.phase {
                ScanPhase::Done => return,
                ScanPhase::Leading => {
                    let b = bytes[i];
                    if b.is_ascii_whitespace() {
                        i += 1;
                        continue;
                    }
                    if b == b'{' {
                        i += 1;
                        self.phase = ScanPhase::Top;
                        self.depth = 1;
                        self.expecting_key = true;
                        self.saw_reply_key = false;
                    } else {
                        self.phase = ScanPhase::Done;
                        return;
                    }
                }
                ScanPhase::Top => {
                    let b = bytes[i];
                    if b == b'"' {
                        i += 1;
                        if self.depth == 1 {
                            if self.expecting_key {
                                self.key_matches = true;
                                self.key_len = 0;
                                self.phase = ScanPhase::InString(StringRole::Key);
                            } else if self.saw_reply_key {
                                self.phase = ScanPhase::InString(StringRole::ReplyValue);
                            } else {
                                self.phase = ScanPhase::InString(StringRole::Skip);
                            }
                            continue;
                        }
                        self.phase = ScanPhase::InString(StringRole::Skip);
                        continue;
                    }
                    i += 1;
                    match b {
                        b'{' | b'[' => {
                            self.depth += 1;
                            self.saw_reply_key = false;
                        }
                        b'}' | b']' => {
                            self.depth = self.depth.saturating_sub(1);
                            if self.depth == 0 {
                                self.phase = ScanPhase::Done;
                                return;
                            }
                        }
                        b',' if self.depth == 1 => {
                            self.expecting_key = true;
                            self.saw_reply_key = false;
                        }
                        _ => {}
                    }
                }
                ScanPhase::InString(role) => {
                    let b = bytes[i];
                    if b == b'"' {
                        i += 1;
                        if role == StringRole::Key {
                            self.saw_reply_key = self.key_matches && self.key_len == 5;
                            self.expecting_key = false;
                        } else if role == StringRole::ReplyValue {
                            self.phase = ScanPhase::Done;
                            return;
                        }
                        self.phase = ScanPhase::Top;
                        continue;
                    }
                    if b == b'\\' {
                        match self.decode_escape(bytes, i, role, out) {
                            EscapeStep::Done(next) => {
                                i = next;
                                continue;
                            }
                            EscapeStep::NeedMore => {
                                self.pending.extend_from_slice(&bytes[i..]);
                                return;
                            }
                            EscapeStep::Stop => {
                                self.phase = ScanPhase::Done;
                                return;
                            }
                        }
                    }
                    let Some(s) = std::str::from_utf8(&bytes[i..]).ok() else {
                        self.phase = ScanPhase::Done;
                        return;
                    };
                    let Some(ch) = s.chars().next() else {
                        self.phase = ScanPhase::Done;
                        return;
                    };
                    self.emit_char(role, ch, out);
                    i += ch.len_utf8();
                }
            }
        }
    }

    pub(super) fn feed(&mut self, chunk: &str, out: &mut String) {
        if matches!(self.phase, ScanPhase::Done) {
            return;
        }
        if self.pending.is_empty() {
            self.process_bytes(chunk.as_bytes(), out);
        } else {
            self.pending.extend_from_slice(chunk.as_bytes());
            let buffered = std::mem::take(&mut self.pending);
            self.process_bytes(&buffered, out);
        }
    }
}

/// JSON 객체 버퍼에서 최상위 `"reply":"..."` 완성 접두사를 추출한다.
#[cfg(test)]
pub(super) fn extract_emit_reply_prefix(json_buf: &str) -> String {
    let mut out = String::new();
    let mut scanner = ReplyPrefixScanner::default();
    scanner.feed(json_buf, &mut out);
    out
}

#[derive(Debug, Default)]
enum UndecidedStage {
    #[default]
    Leading,
    FenceStart {
        start: usize,
    },
    FenceAfter {
        after_start: usize,
    },
    FenceInner {
        next: usize,
    },
}

#[derive(Debug, Default)]
pub(super) struct UndecidedScan {
    stage: UndecidedStage,
}

impl UndecidedScan {
    fn advance(
        &mut self,
        full_text: &str,
        new_delta: &str,
        added: &mut String,
    ) -> Option<PlainJsonGuard> {
        loop {
            match &mut self.stage {
                UndecidedStage::Leading => {
                    let old_len = full_text.len().saturating_sub(new_delta.len());
                    let (rel, ch) = new_delta
                        .char_indices()
                        .find(|(_, ch)| !ch.is_whitespace())?;
                    let start = old_len + rel;
                    match ch {
                        '{' => {
                            let mut scanner = ReplyPrefixScanner::default();
                            scanner.feed(&full_text[start..], added);
                            return Some(PlainJsonGuard::JsonReply(scanner));
                        }
                        '`' => self.stage = UndecidedStage::FenceStart { start },
                        _ => {
                            added.push_str(full_text);
                            return Some(PlainJsonGuard::Prose);
                        }
                    }
                }
                UndecidedStage::FenceStart { start } => {
                    let start = *start;
                    let tail = &full_text[start..];
                    if tail.len() < 3 {
                        if "```".starts_with(tail) {
                            return None;
                        }
                        added.push_str(full_text);
                        return Some(PlainJsonGuard::Prose);
                    }
                    if !tail.starts_with("```") {
                        added.push_str(full_text);
                        return Some(PlainJsonGuard::Prose);
                    }
                    self.stage = UndecidedStage::FenceAfter {
                        after_start: start + 3,
                    };
                }
                UndecidedStage::FenceAfter { after_start } => {
                    let after_start = *after_start;
                    let after = &full_text[after_start..];
                    let Some(nl) = after.find('\n') else {
                        if after.len() <= 16 {
                            return None;
                        }
                        added.push_str(full_text);
                        return Some(PlainJsonGuard::Prose);
                    };
                    self.stage = UndecidedStage::FenceInner {
                        next: after_start + nl + 1,
                    };
                }
                UndecidedStage::FenceInner { next } => {
                    let mut at = *next;
                    while at < full_text.len() {
                        let b = full_text.as_bytes()[at];
                        if b.is_ascii() && (b as char).is_whitespace() {
                            at += 1;
                            continue;
                        }
                        let ch = full_text[at..].chars().next().unwrap_or(' ');
                        if ch.is_whitespace() {
                            at += ch.len_utf8();
                            continue;
                        }
                        *next = at;
                        if ch == '{' {
                            let mut scanner = ReplyPrefixScanner::default();
                            scanner.feed(&full_text[at..], added);
                            return Some(PlainJsonGuard::JsonReply(scanner));
                        }
                        added.push_str(full_text);
                        return Some(PlainJsonGuard::Prose);
                    }
                    *next = at;
                    return None;
                }
            }
        }
    }
}

#[derive(Debug)]
pub(super) enum PlainJsonGuard {
    Undecided(UndecidedScan),
    JsonReply(ReplyPrefixScanner),
    Prose,
}

impl Default for PlainJsonGuard {
    fn default() -> Self {
        Self::Undecided(UndecidedScan::default())
    }
}

impl PlainJsonGuard {
    pub fn advance(&mut self, full_text: &str, new_delta: &str, added: &mut String) {
        match self {
            Self::Prose => added.push_str(new_delta),
            Self::Undecided(scan) => {
                if let Some(next) = scan.advance(full_text, new_delta, added) {
                    *self = next;
                }
            }
            Self::JsonReply(scanner) => {
                if !new_delta.is_empty() {
                    scanner.feed(new_delta, added);
                }
            }
        }
    }
}
