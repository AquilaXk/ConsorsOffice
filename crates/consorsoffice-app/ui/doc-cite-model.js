(function (host) {
  "use strict";

  // The sources of the citations of the word processor window (PD-457): what a document keeps as `eoWordMeta.bibliography`
  // (`{ style, sources: [{ tag, type, authors: [{ last, first, middle }], corporate, fields: { Title: "…" } }] }`, the shape the
  // engine's `bibliography` payload has, `rich_bibliography.rs`). The bounds are the engine's: at most 500 sources of at most 20
  // authors with distinct tags, texts without control characters of at most 512 characters (a part of a name 128), only the
  // listed types and fields. The 원본 만들기 form, the author text (`성, 이름; 성, 이름`) and the tags are made here.

  const MAX_SOURCES = 500;
  const MAX_AUTHORS = 20;
  const MAX_FIELD_CHARS = 512;
  const MAX_NAME_CHARS = 128;
  const MAX_TAG_CHARS = 40;
  const STYLES = ["APA", "MLA", "Chicago", "IEEE", "GOST", "ISO690", "GB7714", "Harvard", "SIST02", "Turabian"];
  const DEFAULT_STYLE = "APA";
  const TAG_RE = /^[\p{L}\p{N}_-]{1,40}$/u;
  const CONTROL_RE = /\p{Cc}/u;
  // A page number of 인용 편집: letters, digits, dots and hyphens (`12`, `15-20`, `iv`).
  const PAGE_RE = /^[\p{L}\p{N}][\p{L}\p{N}.-]{0,15}$/u;
  const LANGUAGE_SWITCH = "\\l 1042";
  const CITATION_SWITCHES = { page: "\\p", hideAuthor: "\\s", hideTitle: "\\t", hideYear: "\\y" };

  // The labels of the fields of the 원본 만들기 form (the elements of the bibliography schema; confirmed Korean labels from official reference captures).
  const FIELD_LABELS = {
    Title: "제목", Year: "연도", Month: "월", Day: "일", Publisher: "출판사", City: "도시", StateProvince: "시/도", CountryRegion: "국가/지역",
    Edition: "판", Volume: "권", Issue: "호", Pages: "쪽", URL: "URL", JournalName: "저널 이름", PeriodicalTitle: "정기 간행물 제목",
    BookTitle: "책 제목", ConferenceName: "학술 대회 이름", Institution: "기관", ReportType: "보고서 종류", ProductionCompany: "제작사",
    InternetSiteTitle: "인터넷 사이트 제목", YearAccessed: "액세스한 연도", MonthAccessed: "액세스한 달", DayAccessed: "액세스한 날짜", Comments: "설명",
  };
  const GENERIC_FIELDS = ["Title", "Year", "Publisher", "City", "URL"];
  const ACCESSED = ["YearAccessed", "MonthAccessed", "DayAccessed"];

  // The 17 source types in the exact order of the reference Type of Source dropdown (officetooltips-en-source-types-list.png).
  const TYPES = [
    { id: "Book", label: "책", fields: ["Title", "Year", "City", "Publisher"] },
    { id: "BookSection", label: "책 섹션", fields: ["Title", "BookTitle", "Pages", "Year", "City", "Publisher"] },
    { id: "JournalArticle", label: "저널 기사", fields: ["Title", "JournalName", "Year", "Volume", "Issue", "Pages"] },
    { id: "ArticleInAPeriodical", label: "정기 간행물 기사", fields: ["Title", "PeriodicalTitle", "Year", "Month", "Day", "Pages"] },
    { id: "ConferenceProceedings", label: "학술 대회 자료", fields: ["Title", "ConferenceName", "Year", "City", "Publisher", "Pages"] },
    { id: "Report", label: "보고서", fields: ["Title", "Institution", "ReportType", "Year", "City"] },
    { id: "InternetSite", label: "웹 사이트", fields: ["Title", "InternetSiteTitle", "Year", "Month", "Day", "URL", ...ACCESSED] },
    { id: "DocumentFromInternetSite", label: "인터넷 사이트 문서", fields: ["Title", "InternetSiteTitle", "Year", "Month", "Day", "URL", ...ACCESSED] },
    { id: "ElectronicSource", label: "전자 원본", fields: GENERIC_FIELDS },
    { id: "Art", label: "예술 작품", fields: GENERIC_FIELDS },
    { id: "SoundRecording", label: "음향 녹음", fields: GENERIC_FIELDS },
    { id: "Performance", label: "공연", fields: GENERIC_FIELDS },
    { id: "Film", label: "영화", fields: ["Title", "ProductionCompany", "Year", "City"] },
    { id: "Interview", label: "인터뷰", fields: ["Title", "Year", "Month", "Day"] },
    { id: "Patent", label: "특허", fields: GENERIC_FIELDS },
    { id: "Case", label: "사례", fields: GENERIC_FIELDS },
    { id: "Misc", label: "기타", fields: GENERIC_FIELDS },
  ];
  const typeOf = (id) => TYPES.find((t) => t.id === id) ?? TYPES[TYPES.length - 1];

  const text = (value, max) => (typeof value === "string" && value.length > 0 && Array.from(value).length <= max && !CONTROL_RE.test(value) ? value : "");
  const trimmed = (value, max) => text(typeof value === "string" ? value.trim() : value, max);

  function cleanPerson(raw) {
    const person = { last: trimmed(raw?.last, MAX_NAME_CHARS), first: trimmed(raw?.first, MAX_NAME_CHARS), middle: trimmed(raw?.middle, MAX_NAME_CHARS) };
    return person.last || person.first ? person : null;
  }

  // A source as the engine keeps it, or null: the tag a word, the type one of the list (else 기타), the authors and the fields cut to
  // the listed ones.
  function cleanSource(raw) {
    if (!raw || typeof raw.tag !== "string" || !TAG_RE.test(raw.tag)) return null;
    const source = { tag: raw.tag, type: typeOf(raw.type).id, authors: [], fields: {} };
    if (Array.isArray(raw.authors)) {
      for (const person of raw.authors.slice(0, MAX_AUTHORS)) {
        const clean = cleanPerson(person);
        if (clean) source.authors.push(clean);
      }
    }
    const corporate = trimmed(raw.corporate, MAX_FIELD_CHARS);
    if (corporate && source.authors.length === 0) source.corporate = corporate;
    for (const name of Object.keys(FIELD_LABELS)) {
      const value = text(raw.fields?.[name]?.trim?.(), MAX_FIELD_CHARS);
      if (value) source.fields[name] = value;
    }
    return source;
  }

  // The list as the editor keeps it, or null when it has no sources and the default style (nothing to keep).
  function clean(raw) {
    if (!raw || typeof raw !== "object") return null;
    const style = STYLES.includes(raw.style) ? raw.style : DEFAULT_STYLE;
    const tags = new Set();
    const sources = [];
    for (const item of Array.isArray(raw.sources) ? raw.sources : []) {
      const source = cleanSource(item);
      if (!source || tags.has(source.tag) || sources.length >= MAX_SOURCES) continue;
      tags.add(source.tag);
      sources.push(source);
    }
    return sources.length === 0 && style === DEFAULT_STYLE ? null : { style, sources };
  }

  // ---- the author text of the form: `성, 이름 중간; 성, 이름`, a name without a comma is `이름 성` (a Latin name),
  // `성 이름` (a two-word Hangul personal name), or a whole name (PD-457, PD-1120).

  const HANGUL_RE = /[ᄀ-ᇿ㄰-㆏가-힯]/;
  const PURE_HANGUL_RE = /^[가-힣]+$/;
  const isHangul = (value) => HANGUL_RE.test(value);
  const isKoreanPerson = (person) => Boolean(person && isHangul(String(person.last ?? "") + String(person.first ?? "") + String(person.middle ?? "")));
  const isKoreanSource = (source) => Boolean(source && !source.corporate && Array.isArray(source.authors) && source.authors.length > 0 && source.authors.every(isKoreanPerson));

  function personFromText(entry) {
    const comma = entry.indexOf(",");
    const split = (rest) => {
      const words = rest.split(/\s+/).filter(Boolean);
      return { first: words[0] ?? "", middle: words.slice(1).join(" ") };
    };
    if (comma >= 0) return { last: entry.slice(0, comma).trim(), ...split(entry.slice(comma + 1)) };
    const words = entry.split(/\s+/).filter(Boolean);
    if (words.length < 2) return { last: entry, first: "", middle: "" };
    if (isHangul(entry)) {
      // Korean personal name separated by a space: 1-2 char surname + 1-3 char given name (`홍 길동`, `남궁 민수`).
      if (words.length === 2 && PURE_HANGUL_RE.test(words[0]) && PURE_HANGUL_RE.test(words[1]) && words[0].length <= 2 && words[1].length <= 3) {
        return { last: words[0], first: words[1], middle: "" };
      }
      return { last: entry, first: "", middle: "" };
    }
    return { last: words[words.length - 1], ...split(words.slice(0, -1).join(" ")) };
  }

  // The people of an author text (at most MAX_AUTHORS), each cleaned.
  function authorsFromText(value) {
    return String(value ?? "")
      .split(/[;；]/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, MAX_AUTHORS)
      .map(personFromText)
      .map(cleanPerson)
      .filter(Boolean);
  }

  function authorsToText(source) {
    if (source.corporate) return source.corporate;
    return source.authors.map((p) => [p.last, [p.first, p.middle].filter(Boolean).join(" ")].filter(Boolean).join(", ")).join("; ");
  }

  // ---- tags

  // A tag for `source` that no tag of `taken` (a Set) has: three letters of the first author or of the title and the last two digits
  // of the year (`Kim20`), a number added when the tag is taken.
  function makeTag(source, taken) {
    const lead = source.authors[0]?.last || source.corporate || source.fields.Title || "";
    const letters = Array.from(lead).filter((c) => /[\p{L}\p{N}]/u.test(c)).slice(0, 3).join("") || "Src";
    const year = /\d{4}/.exec(source.fields.Year ?? "")?.[0].slice(2) ?? "";
    const base = (letters + year).slice(0, MAX_TAG_CHARS - 3);
    let tag = base;
    for (let n = 2; taken.has(tag); n += 1) tag = base + n;
    return tag;
  }

  function makePlaceholderTag(taken) {
    let n = 1;
    while (taken && taken.has("Placeholder" + n)) n += 1;
    return "Placeholder" + n;
  }

  // ---- citations: the field code `CITATION <tag> \l 1042` with the switches of 인용 편집 (PD-457, PD-560): `\p <page>` (쪽 번호),
  // `\s` (저자 숨기기), `\t` (제목 숨기기) and `\y` (연도 숨기기). The reading takes the switches in any order and leaves what
  // it does not know alone; the writing puts them in this order after the language switch.

  function parseCitationCode(code) {
    const tokens = String(code ?? "").trim().split(/\s+/);
    if (tokens.length < 2 || tokens[0].toUpperCase() !== "CITATION" || !TAG_RE.test(tokens[1])) return null;
    const out = { tag: tokens[1], page: "", hideAuthor: false, hideTitle: false, hideYear: false };
    for (let i = 2; i < tokens.length; i += 1) {
      const sw = tokens[i].toLowerCase();
      if (sw === CITATION_SWITCHES.page && PAGE_RE.test(tokens[i + 1] ?? "")) out.page = tokens[(i += 1)];
      else if (sw === CITATION_SWITCHES.hideAuthor) out.hideAuthor = true;
      else if (sw === CITATION_SWITCHES.hideTitle) out.hideTitle = true;
      else if (sw === CITATION_SWITCHES.hideYear) out.hideYear = true;
      else if (sw === "\\l") i += 1;
      else if (!sw.startsWith("\\")) return null;
    }
    return out;
  }

  // A page number as the dialog takes it: trimmed, or "" when it is not one.
  function cleanPage(value) {
    const page = String(value ?? "").trim();
    return PAGE_RE.test(page) ? page : "";
  }

  function formatCitationCode(citation = {}) {
    const { tag } = citation;
    if (!TAG_RE.test(String(tag ?? ""))) return "";
    const page = cleanPage(citation.page);
    let code = `CITATION ${tag} ${LANGUAGE_SWITCH}`;
    if (page) code += ` ${CITATION_SWITCHES.page} ${page}`;
    if (citation.hideAuthor === true) code += ` ${CITATION_SWITCHES.hideAuthor}`;
    if (citation.hideTitle === true) code += ` ${CITATION_SWITCHES.hideTitle}`;
    if (citation.hideYear === true) code += ` ${CITATION_SWITCHES.hideYear}`;
    return code;
  }

  // ---- the lists of the 원본 관리자: the label of a source in a list, the sort keys, the search and the sort.

  // The sort keys of the 원본 관리자 (the official names): 작성자, 제목, 인용 태그 이름, 연도.
  const SORT_KEYS = Object.freeze([
    Object.freeze({ id: "author", label: "작성자" }),
    Object.freeze({ id: "title", label: "제목" }),
    Object.freeze({ id: "tag", label: "인용 태그 이름" }),
    Object.freeze({ id: "year", label: "연도" }),
  ]);

  // One line of a source in a list: `김철수, 2020, 책 이름`.
  const labelOf = (source) => [authorsToText(source), source?.fields?.Year, source?.fields?.Title].filter(Boolean).join(", ") || source?.tag || "";

  // The text of a source the search looks in: author, tag, title and year.
  const searchText = (source) => [authorsToText(source), source?.tag, source?.fields?.Title, source?.fields?.Year].filter(Boolean).join(" ").toLowerCase();

  function matchesQuery(source, query) {
    const needle = String(query ?? "").trim().toLowerCase();
    return needle === "" || searchText(source).includes(needle);
  }

  const KO_COLLATOR = new Intl.Collator("ko");
  const KO_NUMBER_COLLATOR = new Intl.Collator("ko", { numeric: true });
  const SORT_VALUE = {
    author: (source) => authorsToText(source),
    title: (source) => source?.fields?.Title ?? "",
    tag: (source) => source?.tag ?? "",
    year: (source) => source?.fields?.Year ?? "",
  };

  // The sources `by` (one of SORT_KEYS; 작성자 when not one) puts in order, the label and then the tag breaking ties.
  function sortSources(sources, by = "author") {
    const key = Object.hasOwn(SORT_VALUE, by) ? by : "author";
    const value = SORT_VALUE[key];
    const collator = key === "year" ? KO_NUMBER_COLLATOR : KO_COLLATOR;
    return [...(sources ?? [])].sort(
      (a, b) => collator.compare(value(a), value(b)) || KO_COLLATOR.compare(labelOf(a), labelOf(b)) || KO_COLLATOR.compare(a.tag, b.tag)
    );
  }

  function listSources(sources, { sort = "author", query = "" } = {}) {
    return sortSources((sources ?? []).filter((source) => matchesQuery(source, query)), sort);
  }

  // Built-in bibliography gallery items (PD-1120): the three titled content-control styles plus plain insertion.
  const BIBLIOGRAPHY_GALLERY = Object.freeze([
    Object.freeze({ id: "bibliography", label: "참고 문헌", title: "참고 문헌", sdt: true }),
    Object.freeze({ id: "references", label: "참고 자료", title: "참고 자료", sdt: true }),
    Object.freeze({ id: "works-cited", label: "인용된 저작", title: "인용된 저작", sdt: true }),
    Object.freeze({ id: "plain", label: "참고 문헌 삽입", title: "", sdt: false }),
  ]);

  host.__CONSORSOFFICE_DOC_CITE_MODEL__ = {
    MAX_SOURCES, MAX_AUTHORS, MAX_FIELD_CHARS, MAX_NAME_CHARS, MAX_TAG_CHARS, STYLES, DEFAULT_STYLE, TYPES, FIELD_LABELS,
    SORT_KEYS, LANGUAGE_SWITCH, CITATION_SWITCHES, BIBLIOGRAPHY_GALLERY,
    typeOf, clean, cleanSource, personFromText, authorsFromText, authorsToText, makeTag, makePlaceholderTag, isHangul, isKoreanPerson, isKoreanSource, isTag: (tag) => TAG_RE.test(String(tag)),
    parseCitationCode, formatCitationCode, cleanPage, isPage: (value) => PAGE_RE.test(String(value ?? "").trim()),
    labelOf, matchesQuery, sortSources, listSources,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
