// ConsorsOffice 코파일럿 편집 리비전(사람/AI 행위자 구분 append-only 기록, "바뀐 곳 N" 목록 UI,
// AI 편집 한 번에 되돌리기 + 후속 수동 편집 확인, 과거 리비전 복제 방식) (PD-540, PD-691).

(function (host) {
  "use strict";

  const MAX_REVISIONS = 64;
  const MAX_REVISION_BYTES = 64 * 1024 * 1024;
  const BASE_SNAPSHOT_BYTES = 16 * 1024;
  const MAX_DERIVED_LOCATIONS = 32;
  const DOC_BLOCK_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "table", "ul", "ol", "blockquote", "pre", "div"]);
  const MODULE_LABELS = Object.freeze({
    DOC: "문서",
    HWP: "HWP",
    SHEET: "시트",
    SLIDE: "슬라이드",
    BASE: "베이스",
    BOARD: "보드",
    PDF: "PDF",
  });

  function cloneSnapshot(snap) {
    if (!snap || typeof snap !== "object") return null;
    if (typeof structuredClone === "function") {
      try {
        return structuredClone(snap);
      } catch {
        // Fallback for non-cloneable test doubles.
      }
    }
    return JSON.parse(JSON.stringify(snap));
  }

  const snapshotBytesOf =
    host.__CONSORSOFFICE_HISTORY_LIMITS__?.estimateSnapshotBytes ||
    ((value) => {
      try {
        const text = JSON.stringify(value);
        return typeof text === "string" ? text.length * 2 : 0;
      } catch {
        return 0;
      }
    });

  function estimateSnapshotBytes(snap) {
    if (!snap || typeof snap !== "object") return 0;
    let bytes = BASE_SNAPSHOT_BYTES;
    if (snap.sheets && typeof snap.sheets === "object") {
      for (const sheet of Object.values(snap.sheets)) {
        if (sheet && typeof sheet === "object") bytes += Object.keys(sheet).length * 96;
      }
    }
    if (Array.isArray(snap.slides)) bytes += snap.slides.length * 1024;
    return Math.max(bytes, snapshotBytesOf(snap));
  }

  function snapshotKey(value) {
    if (value === undefined) return "";
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  function valuesEqual(a, b, depth = 0) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a !== "object" || typeof b !== "object") return false;
    if (depth > 8) return snapshotKey(a) === snapshotKey(b);
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (!valuesEqual(a[i], b[i], depth + 1)) return false;
      }
      return true;
    }
    if (Array.isArray(b)) return false;
    if ("value" in a || "formula" in a || "value" in b || "formula" in b) {
      if (a.value !== b.value || a.formula !== b.formula) return false;
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i += 1) {
      const k = keysA[i];
      if (!Object.hasOwn(b, k)) return false;
      if (!valuesEqual(a[k], b[k], depth + 1)) return false;
    }
    return true;
  }

  function isSheetDeltaRecord(record) {
    return Boolean(record && typeof record === "object" && record.kind === "delta" && Array.isArray(record.sheets));
  }

  function isFloat64View(v) {
    return ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === "[object Float64Array]";
  }

  function isUint8View(v) {
    return ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === "[object Uint8Array]";
  }

  function hasSheetDeltaPayload(record) {
    if (!isSheetDeltaRecord(record) || record.sheets.length === 0) return false;
    return record.sheets.some((s) => Boolean(
      s && typeof s === "object" && s.delta && (
        isFloat64View(s.delta.packed)
        || Array.isArray(s.delta.refs)
        || Number.isFinite(s.delta.n)
      ),
    ));
  }

  function isDocBlockDelta(delta) {
    return Boolean(
      delta
      && typeof delta === "object"
      && (Array.isArray(delta.beforeBlocks) || Array.isArray(delta.afterBlocks)),
    );
  }

  function estimateDeltaBytes(record) {
    if (!isSheetDeltaRecord(record)) return 0;
    if (Number.isFinite(record.bytes) && record.bytes > 0) return record.bytes;
    let bytes = 256;
    for (const sheet of record.sheets) {
      if (!sheet || typeof sheet !== "object") continue;
      const d = sheet.delta;
      if (!d) continue;
      if (Number.isFinite(d.bytes) && d.bytes > 0) bytes += d.bytes;
      else if (Number.isFinite(d.n)) bytes += Math.max(0, d.n) * 64;
      else if (Array.isArray(d.refs)) bytes += d.refs.length * 64;
    }
    return bytes;
  }

  function estimateDocBlockDeltaBytes(docDelta) {
    if (!isDocBlockDelta(docDelta)) return 0;
    let bytes = 256;
    const weigh = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        bytes += 32 + snapshotBytesOf(item.node);
      }
    };
    weigh(docDelta.beforeBlocks);
    weigh(docDelta.afterBlocks);
    return bytes;
  }

  function cloneSheetDelta(delta) {
    if (!delta || typeof delta !== "object") return null;
    if (isFloat64View(delta.packed) && isUint8View(delta.flags)) {
      return {
        n: delta.n,
        packed: delta.packed.slice(),
        flags: delta.flags.slice(),
        values: Array.isArray(delta.values) ? delta.values.slice() : [],
        formulas: Array.isArray(delta.formulas) ? delta.formulas.slice() : [],
        styles: Array.isArray(delta.styles) ? delta.styles.slice() : null,
        links: Array.isArray(delta.links) ? delta.links.slice() : null,
        extras: Array.isArray(delta.extras) ? delta.extras.map((e) => (e ? { ...e } : e)) : null,
        odd: Array.isArray(delta.odd) ? delta.odd.slice() : null,
        bytes: Number.isFinite(delta.bytes) ? delta.bytes : 0,
      };
    }
    if (Array.isArray(delta.refs)) {
      return { refs: delta.refs.slice(), bytes: Number.isFinite(delta.bytes) ? delta.bytes : delta.refs.length * 64 };
    }
    return cloneSnapshot(delta);
  }

  function cloneSheetDeltaRecord(record) {
    if (!isSheetDeltaRecord(record)) return null;
    const sheets = [];
    for (const sheet of record.sheets) {
      if (!sheet || typeof sheet !== "object") continue;
      sheets.push({
        name: String(sheet.name || ""),
        ...(sheet.alias ? { alias: String(sheet.alias) } : {}),
        ...(sheet.absent ? { absent: true } : {}),
        delta: cloneSheetDelta(sheet.delta),
      });
    }
    return {
      kind: "delta",
      ...(record.view ? { view: { ...record.view } } : {}),
      sheets,
      ...(record.parts ? { parts: cloneSnapshot(record.parts) } : {}),
      ...(record.shift ? { shift: { ...record.shift } } : {}),
      bytes: estimateDeltaBytes(record),
    };
  }

  function captureAfterSheetDelta(beforeRecord, sheetDataStore) {
    if (!isSheetDeltaRecord(beforeRecord) || !sheetDataStore || typeof sheetDataStore !== "object") return null;
    const deltaApi = host.__CONSORSOFFICE_SHEET_DELTA__;
    if (!deltaApi || typeof deltaApi.captureRefs !== "function" || typeof deltaApi.refsOf !== "function") return null;
    const sheets = [];
    let bytes = 256;
    for (const sheet of beforeRecord.sheets) {
      if (!sheet || typeof sheet !== "object" || sheet.absent || !sheet.delta) continue;
      if (!isFloat64View(sheet.delta.packed) || !Number.isFinite(sheet.delta.n)) continue;
      const liveName = sheet.alias ?? sheet.name;
      const refs = deltaApi.refsOf(sheet.delta);
      const afterDelta = deltaApi.captureRefs(sheetDataStore[liveName], refs);
      sheets.push({
        name: sheet.name,
        ...(sheet.alias ? { alias: sheet.alias } : {}),
        delta: afterDelta,
      });
      bytes += afterDelta.bytes || 0;
    }
    return sheets.length > 0 ? { kind: "delta", sheets, bytes } : null;
  }

  function cloneDocBlockDelta(docDelta) {
    if (!isDocBlockDelta(docDelta)) return null;
    const cloneList = (list) => {
      if (!Array.isArray(list)) return [];
      const out = [];
      for (const item of list) {
        if (!item || typeof item !== "object" || !Number.isInteger(item.index) || item.index < 0) continue;
        out.push({
          index: item.index,
          node: item.node === undefined || item.node === null ? item.node : cloneSnapshot(item.node),
        });
      }
      return out;
    };
    return {
      module: String(docDelta.module || "DOC"),
      beforeBlocks: cloneList(docDelta.beforeBlocks),
      afterBlocks: cloneList(docDelta.afterBlocks),
    };
  }

  function locationsFromDocBlockDelta(docDelta, fallbackModule) {
    if (!isDocBlockDelta(docDelta)) return null;
    const mod = String(docDelta.module || fallbackModule || "DOC");
    const indexSet = new Set();
    const collect = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (item && Number.isInteger(item.index) && item.index >= 0) indexSet.add(item.index);
      }
    };
    collect(docDelta.beforeBlocks);
    collect(docDelta.afterBlocks);
    const indices = Array.from(indexSet).sort((a, b) => a - b);
    const locations = [];
    let total = 0;
    for (const idx of indices) {
      total += 1;
      if (locations.length < MAX_DERIVED_LOCATIONS) {
        if (mod === "SLIDE") {
          locations.push({ module: "SLIDE", label: `슬라이드 ${idx + 1}`, slideIndex: idx });
        } else {
          locations.push({ module: mod, label: `문단 ${idx + 1}`, paragraphIndex: idx });
        }
      }
    }
    return total > 0 ? { locations, total } : null;
  }

  function deltaWouldChangeProtected(sheets, store) {
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    if (!guard || !store || typeof guard.isOn !== "function") return false;
    const parseRef = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef || host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.parseRef;
    const deltaApi = host.__CONSORSOFFICE_SHEET_DELTA__;
    const rawOf = (e) => e?.formula || e?.value || "";
    for (const entry of sheets) {
      if (!entry || typeof entry !== "object") continue;
      const name = entry.alias ?? entry.name;
      if (entry.absent || !guard.isOn(name)) continue;
      const map = store[name] || {};
      if (entry.delta && deltaApi && typeof deltaApi.cells === "function") {
        for (const [ref, then] of deltaApi.cells(entry.delta)) {
          const now = map[ref];
          if (rawOf(now) === rawOf(then)) continue;
          if (typeof parseRef === "function" && typeof guard.cellEditable === "function") {
            const at = parseRef(ref);
            if (at && !guard.cellEditable(name, at.row, at.col, now?.style)) return true;
          } else {
            return true;
          }
        }
      }
    }
    return false;
  }

  function docBlocks(tab) {
    if (!tab || typeof tab !== "object") return null;
    if (typeof tab.text === "string") return [tab.text];
    if (Array.isArray(tab.editorNodes)) {
      return tab.editorNodes.filter((node) => {
        if (!node || node.t !== "el") return false;
        return DOC_BLOCK_TAGS.has(String(node.tag || "").toLowerCase());
      });
    }
    return null;
  }

  // 이전/이후 작업공간 스냅숏에서 바뀐 문단·셀·슬라이드를 찾아 "바뀐 곳" 목록의 재료로 쓴다.
  // 목록 칩은 상한 안에서만 만들고, 전체 개수는 changeCount에 그대로 남긴다.
  function deriveChangedLocations(beforeSnap, afterSnap) {
    const locations = [];
    let total = 0;
    const push = (loc) => {
      total += 1;
      if (locations.length < MAX_DERIVED_LOCATIONS) locations.push(loc);
    };
    if (!beforeSnap || !afterSnap || typeof beforeSnap !== "object" || typeof afterSnap !== "object") {
      return { locations, total };
    }
    const beforeDoc = beforeSnap.docTabs?.DOC;
    const afterDoc = afterSnap.docTabs?.DOC;
    if (beforeDoc || afterDoc) {
      const beforeBlocks = docBlocks(beforeDoc) || [];
      const afterBlocks = docBlocks(afterDoc) || [];
      const count = Math.max(beforeBlocks.length, afterBlocks.length);
      for (let i = 0; i < count; i += 1) {
        if (!valuesEqual(beforeBlocks[i], afterBlocks[i])) {
          push({ module: "DOC", label: `문단 ${i + 1}`, paragraphIndex: i });
        }
      }
    }
    const beforeSheets = beforeSnap.sheets;
    const afterSheets = afterSnap.sheets;
    if (beforeSheets || afterSheets) {
      const sheetNames = new Set([...Object.keys(beforeSheets || {}), ...Object.keys(afterSheets || {})]);
      for (const sheet of sheetNames) {
        const beforeMap = beforeSheets?.[sheet] || {};
        const afterMap = afterSheets?.[sheet] || {};
        if (beforeMap === afterMap) continue;
        for (const ref of Object.keys(beforeMap)) {
          if (!valuesEqual(beforeMap[ref], afterMap[ref])) {
            push({ module: "SHEET", label: ref, sheet, range: ref });
          }
        }
        for (const ref of Object.keys(afterMap)) {
          if (!Object.hasOwn(beforeMap, ref) && afterMap[ref] !== undefined) {
            push({ module: "SHEET", label: ref, sheet, range: ref });
          }
        }
      }
    }
    if (Array.isArray(beforeSnap.slides) || Array.isArray(afterSnap.slides)) {
      const beforeSlides = Array.isArray(beforeSnap.slides) ? beforeSnap.slides : [];
      const afterSlides = Array.isArray(afterSnap.slides) ? afterSnap.slides : [];
      const count = Math.max(beforeSlides.length, afterSlides.length);
      for (let i = 0; i < count; i += 1) {
        if (!valuesEqual(beforeSlides[i], afterSlides[i])) {
          push({ module: "SLIDE", label: `슬라이드 ${i + 1}`, slideIndex: i });
        }
      }
    }
    return { locations, total };
  }

  function locationsFromSheetDeltaRecord(record) {
    if (!record || record.kind !== "delta" || !Array.isArray(record.sheets)) return null;
    const deltaApi = host.__CONSORSOFFICE_SHEET_DELTA__;
    const locations = [];
    let total = 0;
    const push = (loc) => {
      total += 1;
      if (locations.length < MAX_DERIVED_LOCATIONS) locations.push(loc);
    };
    for (const sheet of record.sheets) {
      if (!sheet || typeof sheet !== "object") continue;
      const name = String(sheet.alias || sheet.name || "");
      if (sheet.absent) {
        push({ module: "SHEET", label: name || "시트", ...(name ? { sheet: name } : {}) });
        continue;
      }
      const delta = sheet.delta;
      if (delta && deltaApi && typeof deltaApi.cells === "function") {
        for (const [ref] of deltaApi.cells(delta)) {
          push({ module: "SHEET", label: ref, ...(name ? { sheet: name } : {}), range: ref });
        }
      } else if (delta && Number.isFinite(delta.n)) {
        total += Math.max(0, delta.n);
      }
    }
    return total > 0 ? { locations, total } : null;
  }

  function normalizeLocations(raw, fallbackModule) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const mod = String(item.module || fallbackModule || "DOC");
      const label = String(item.label || "").trim();
      if (!label) continue;
      const key = `${mod}:${label}:${item.paragraphIndex ?? ""}:${item.sheet ?? ""}:${item.range ?? ""}:${item.slideIndex ?? ""}:${item.page ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const loc = { module: mod, label };
      if (typeof item.sheet === "string" && item.sheet) loc.sheet = item.sheet;
      if (typeof item.range === "string" && item.range) loc.range = item.range;
      if (Number.isInteger(item.paragraphIndex)) loc.paragraphIndex = item.paragraphIndex;
      if (Number.isInteger(item.slideIndex)) loc.slideIndex = item.slideIndex;
      if (Number.isInteger(item.page)) loc.page = item.page;
      out.push(loc);
    }
    return out;
  }

  function defaultHumanLabel(mod, record) {
    if (record?.kind === "delta") {
      const sheetName = record.sheets?.[0]?.name;
      return sheetName ? `${sheetName} 셀 편집` : "시트 편집";
    }
    if (record?.kind === "base-cells") return "베이스 셀 편집";
    const modName = MODULE_LABELS[mod] || "문서";
    return `${modName} 수동 편집`;
  }

  function defaultAiLabel(mod, locations) {
    if (locations.length === 1) return `${locations[0].label} AI 편집`;
    if (locations.length > 1) return `${locations[0].label} 외 ${locations.length - 1}곳 AI 편집`;
    return `${MODULE_LABELS[mod] || "문서"} AI 편집`;
  }

  function isFullWorkspaceSnapshot(record) {
    return Boolean(
      record
      && typeof record === "object"
      && record.kind === undefined
      && typeof record.activeModule === "string"
    );
  }

  /**
   * Append-only 편집 리비전 저장소.
   * 되돌리기/복원은 과거 리비전을 파괴하거나 잘라내지 않고 과거 스냅숏을 깊은 복제해 새 리비전으로 추가한다.
   */
  function createRevisionStore(deps = {}) {
    const {
      document: hostDoc,
      docTabStore,
      sheetDataStore,
      captureSnapshot,
      restoreSnapshot,
      applySheetDelta,
      applyDocBlockDelta,
      revertHwpEdit,
      canRestoreSnapshot,
      commitDeferredUndoSnapshot,
      getHistoryMutationEpoch,
      getActiveModule,
      syncAfterRestore,
      onChange,
    } = deps;

    const entries = [];
    let nextSeq = 1;
    let totalBytes = 0;
    let lastRecordedEpoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0;

    function publicView(entry) {
      return Object.freeze({
        id: entry.id,
        seq: entry.seq,
        actor: entry.actor,
        kind: entry.kind,
        module: entry.module,
        label: entry.label,
        turnId: entry.turnId,
        locations: entry.locations.map((loc) => Object.freeze({ ...loc })),
        changeCount: entry.changeCount,
        at: entry.at,
        epochAfter: entry.epochAfter,
        hasBeforeSnapshot: Boolean(entry.beforeSnapshot || entry.sheetDeltaRecord || entry.docBlockDelta || entry.hwpEmbed),
        hasAfterSnapshot: Boolean(entry.afterSnapshot || entry.sheetDeltaAfter || entry.sheetDeltaRecord || entry.docBlockDelta),
        storageKind: entry.sheetDeltaRecord ? "sheet-delta" : entry.docBlockDelta ? "doc-delta" : entry.hwpEmbed ? "hwp-embed" : "snapshot",
        revertedRevisionId: entry.revertedRevisionId,
        clonedFromRevisionId: entry.clonedFromRevisionId,
        revertedById: entry.revertedById,
        includedHumanIds: Object.freeze([...entry.includedHumanIds]),
      });
    }

    function enforceCaps() {
      while (entries.length > MAX_REVISIONS || (totalBytes > MAX_REVISION_BYTES && entries.length > 1)) {
        const dropped = entries.shift();
        totalBytes = Math.max(0, totalBytes - (dropped?.bytes || 0));
      }
    }

    function backfillTailAfter(snapshot) {
      const tail = entries.at(-1);
      if (!tail || tail.afterSnapshot || tail.sheetDeltaRecord || tail.docBlockDelta || !snapshot) return;
      const cloned = cloneSnapshot(snapshot);
      if (!cloned) return;
      tail.afterSnapshot = cloned;
      const added = estimateSnapshotBytes(cloned);
      tail.bytes += added;
      totalBytes += added;
      if (tail.derivedLocations && tail.beforeSnapshot) {
        const diff = deriveChangedLocations(tail.beforeSnapshot, cloned);
        if (diff.total > 0) {
          tail.locations = normalizeLocations(diff.locations, tail.module);
          tail.changeCount = Math.max(1, diff.total);
        }
      }
      enforceCaps();
    }

    function finalizeTailSnapshot() {
      const tail = entries.at(-1);
      if (!tail || tail.afterSnapshot || tail.sheetDeltaRecord || tail.docBlockDelta || typeof captureSnapshot !== "function") return;
      const live = captureSnapshot(false);
      if (live) backfillTailAfter(live);
    }

    function appendEntry(entry) {
      entries.push(entry);
      totalBytes += entry.bytes;
      lastRecordedEpoch = Number.isInteger(entry.epochAfter)
        ? entry.epochAfter
        : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch);
      enforceCaps();
      onChange?.();
      return publicView(entry);
    }

    function recordHumanEdit({ module, label, locations, beforeSnapshot, afterSnapshot, record, sheetDeltaRecord, afterSheetDeltaRecord, docBlockDelta, epochAfter } = {}) {
      const rawSheetDelta = hasSheetDeltaPayload(sheetDeltaRecord)
        ? sheetDeltaRecord
        : (hasSheetDeltaPayload(record) ? record : null);
      const rawDocDelta = isDocBlockDelta(docBlockDelta) ? docBlockDelta : null;
      const mod = String(module || rawDocDelta?.module || rawSheetDelta?.view?.activeModule || record?.activeModule || record?.view?.activeModule || getActiveModule?.() || "DOC");

      if (rawSheetDelta) {
        const explicitLocs = normalizeLocations(locations, mod);
        let locs = explicitLocs;
        let changeTotal = explicitLocs.length;
        if (!locs.length) {
          const deltaLocs = locationsFromSheetDeltaRecord(rawSheetDelta);
          if (deltaLocs) {
            locs = normalizeLocations(deltaLocs.locations, mod);
            changeTotal = deltaLocs.total;
          }
        }
        const storedDelta = cloneSheetDeltaRecord(rawSheetDelta);
        const storedAfterDelta = isSheetDeltaRecord(afterSheetDeltaRecord)
          ? cloneSheetDeltaRecord(afterSheetDeltaRecord)
          : captureAfterSheetDelta(rawSheetDelta, sheetDataStore);
        const seq = nextSeq++;
        const bytes = estimateDeltaBytes(storedDelta) + (storedAfterDelta ? estimateDeltaBytes(storedAfterDelta) : 0);
        const epoch = Number.isInteger(epochAfter)
          ? epochAfter
          : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
        return appendEntry({
          id: "rev-" + seq,
          seq,
          actor: "human",
          kind: "edit",
          module: mod,
          label: String(label || defaultHumanLabel(mod, rawSheetDelta)),
          turnId: null,
          locations: locs,
          changeCount: Math.max(1, changeTotal || locs.length),
          at: Date.now(),
          epochAfter: epoch,
          beforeSnapshot: null,
          afterSnapshot: null,
          sheetDeltaRecord: storedDelta,
          sheetDeltaAfter: storedAfterDelta,
          docBlockDelta: null,
          revertedRevisionId: null,
          clonedFromRevisionId: null,
          revertedById: null,
          includedHumanIds: [],
          derivedLocations: false,
          sourceRecord: record || rawSheetDelta,
          bytes,
        });
      }

      const canStoreDocDeltaOnly = Boolean(
        rawDocDelta
        && isDocBlockDeltaCollapsible(rawDocDelta)
      );
      if (canStoreDocDeltaOnly) {
        const explicitLocs = normalizeLocations(locations, mod);
        let locs = explicitLocs;
        let changeTotal = explicitLocs.length;
        if (!locs.length) {
          const docLocs = locationsFromDocBlockDelta(rawDocDelta, mod);
          if (docLocs) {
            locs = normalizeLocations(docLocs.locations, mod);
            changeTotal = docLocs.total;
          }
        }
        const storedDocDelta = cloneDocBlockDelta(rawDocDelta);
        const seq = nextSeq++;
        const bytes = estimateDocBlockDeltaBytes(storedDocDelta);
        const epoch = Number.isInteger(epochAfter)
          ? epochAfter
          : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
        return appendEntry({
          id: "rev-" + seq,
          seq,
          actor: "human",
          kind: "edit",
          module: mod,
          label: String(label || defaultHumanLabel(mod, record)),
          turnId: null,
          locations: locs,
          changeCount: Math.max(1, changeTotal || locs.length),
          at: Date.now(),
          epochAfter: epoch,
          beforeSnapshot: null,
          afterSnapshot: null,
          sheetDeltaRecord: null,
          sheetDeltaAfter: null,
          docBlockDelta: storedDocDelta,
          revertedRevisionId: null,
          clonedFromRevisionId: null,
          revertedById: null,
          includedHumanIds: [],
          derivedLocations: false,
          sourceRecord: record || rawDocDelta,
          bytes,
        });
      }

      const rawBefore = beforeSnapshot || (isFullWorkspaceSnapshot(record) ? record : null);
      if (rawBefore) backfillTailAfter(rawBefore);
      const explicitLocs = normalizeLocations(locations, mod);
      let locs = explicitLocs;
      let changeTotal = explicitLocs.length;
      let derivedLocations = false;
      if (!locs.length) {
        derivedLocations = true;
      }
      const clonedBefore = cloneSnapshot(rawBefore);
      const resolvedAfter = afterSnapshot
        || (!rawBefore && (record?.kind === "delta" || record?.kind === "base-cells") && typeof captureSnapshot === "function"
          ? captureSnapshot(false, false, { syncDom: false })
          : null);
      const clonedAfter = cloneSnapshot(resolvedAfter);
      if (derivedLocations && clonedBefore && clonedAfter) {
        const diff = deriveChangedLocations(clonedBefore, clonedAfter);
        if (diff.total > 0) {
          locs = normalizeLocations(diff.locations, mod);
          changeTotal = diff.total;
        }
      }
      const seq = nextSeq++;
      const bytes = estimateSnapshotBytes(clonedBefore) + estimateSnapshotBytes(clonedAfter);
      const epoch = Number.isInteger(epochAfter)
        ? epochAfter
        : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
      return appendEntry({
        id: "rev-" + seq,
        seq,
        actor: "human",
        kind: "edit",
        module: mod,
        label: String(label || defaultHumanLabel(mod, record)),
        turnId: null,
        locations: locs,
        changeCount: Math.max(1, changeTotal || locs.length),
        at: Date.now(),
        epochAfter: epoch,
        beforeSnapshot: clonedBefore,
        afterSnapshot: clonedAfter,
        sheetDeltaRecord: null,
        sheetDeltaAfter: null,
        docBlockDelta: null,
        revertedRevisionId: null,
        clonedFromRevisionId: null,
        revertedById: null,
        includedHumanIds: [],
        derivedLocations,
        sourceRecord: record || null,
        bytes,
      });
    }

    function retractHumanEdit(record, epochAfter) {
      if (!record) return false;
      const tail = entries.at(-1);
      if (!tail || tail.actor !== "human" || tail.kind !== "edit" || tail.sourceRecord !== record) {
        return false;
      }
      entries.pop();
      totalBytes = Math.max(0, totalBytes - (tail.bytes || 0));
      if (Number.isInteger(epochAfter)) {
        lastRecordedEpoch = epochAfter;
      } else if (typeof getHistoryMutationEpoch === "function") {
        lastRecordedEpoch = getHistoryMutationEpoch();
      }
      onChange?.();
      return true;
    }

    function recordAiEdit({ module, label, turnId, locations, beforeSnapshot, afterSnapshot, record, sheetDeltaRecord, afterSheetDeltaRecord, docBlockDelta, hwpEmbed, afterGeneration, undoSteps, epochAfter } = {}) {
      const rawSheetDelta = hasSheetDeltaPayload(sheetDeltaRecord)
        ? sheetDeltaRecord
        : (hasSheetDeltaPayload(record) ? record : null);
      const rawDocDelta = isDocBlockDelta(docBlockDelta) ? docBlockDelta : null;
      const mod = String(module || rawDocDelta?.module || rawSheetDelta?.view?.activeModule || getActiveModule?.() || "DOC");

      if (hwpEmbed === true) {
        const locs = normalizeLocations(locations, "HWP");
        const seq = nextSeq++;
        const epoch = Number.isInteger(epochAfter)
          ? epochAfter
          : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
        return appendEntry({
          id: "rev-" + seq,
          seq,
          actor: "ai",
          kind: "edit",
          module: "HWP",
          label: String(label || defaultAiLabel("HWP", locs)),
          turnId: turnId ? String(turnId) : null,
          locations: locs,
          changeCount: Math.max(1, locs.length),
          at: Date.now(),
          epochAfter: epoch,
          beforeSnapshot: null,
          afterSnapshot: null,
          sheetDeltaRecord: null,
          sheetDeltaAfter: null,
          docBlockDelta: null,
          hwpEmbed: true,
          hwpAfterGeneration: Number.isFinite(Number(afterGeneration)) ? Number(afterGeneration) : null,
          hwpUndoSteps: Number.isInteger(Number(undoSteps)) && Number(undoSteps) > 0 ? Number(undoSteps) : 1,
          revertedRevisionId: null,
          clonedFromRevisionId: null,
          revertedById: null,
          includedHumanIds: [],
          bytes: 512,
        });
      }

      if (rawSheetDelta) {
        let locs = normalizeLocations(locations, mod);
        let changeTotal = locs.length;
        if (!locs.length) {
          const deltaLocs = locationsFromSheetDeltaRecord(rawSheetDelta);
          if (deltaLocs) {
            locs = normalizeLocations(deltaLocs.locations, mod);
            changeTotal = deltaLocs.total;
          }
        }
        const storedDelta = cloneSheetDeltaRecord(rawSheetDelta);
        const storedAfterDelta = isSheetDeltaRecord(afterSheetDeltaRecord)
          ? cloneSheetDeltaRecord(afterSheetDeltaRecord)
          : captureAfterSheetDelta(rawSheetDelta, sheetDataStore);
        const seq = nextSeq++;
        const bytes = estimateDeltaBytes(storedDelta) + (storedAfterDelta ? estimateDeltaBytes(storedAfterDelta) : 0);
        const epoch = Number.isInteger(epochAfter)
          ? epochAfter
          : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
        return appendEntry({
          id: "rev-" + seq,
          seq,
          actor: "ai",
          kind: "edit",
          module: mod,
          label: String(label || defaultAiLabel(mod, locs)),
          turnId: turnId ? String(turnId) : null,
          locations: locs,
          changeCount: Math.max(1, changeTotal || locs.length),
          at: Date.now(),
          epochAfter: epoch,
          beforeSnapshot: null,
          afterSnapshot: null,
          sheetDeltaRecord: storedDelta,
          sheetDeltaAfter: storedAfterDelta,
          docBlockDelta: null,
          revertedRevisionId: null,
          clonedFromRevisionId: null,
          revertedById: null,
          includedHumanIds: [],
          bytes,
        });
      }

      const canStoreDocDeltaOnly = Boolean(
        rawDocDelta
        && isDocBlockDeltaCollapsible(rawDocDelta)
      );
      if (canStoreDocDeltaOnly) {
        let locs = normalizeLocations(locations, mod);
        let changeTotal = locs.length;
        if (!locs.length) {
          const docLocs = locationsFromDocBlockDelta(rawDocDelta, mod);
          if (docLocs) {
            locs = normalizeLocations(docLocs.locations, mod);
            changeTotal = docLocs.total;
          }
        }
        const storedDocDelta = cloneDocBlockDelta(rawDocDelta);
        const seq = nextSeq++;
        const bytes = estimateDocBlockDeltaBytes(storedDocDelta);
        const epoch = Number.isInteger(epochAfter)
          ? epochAfter
          : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
        return appendEntry({
          id: "rev-" + seq,
          seq,
          actor: "ai",
          kind: "edit",
          module: mod,
          label: String(label || defaultAiLabel(mod, locs)),
          turnId: turnId ? String(turnId) : null,
          locations: locs,
          changeCount: Math.max(1, changeTotal || locs.length),
          at: Date.now(),
          epochAfter: epoch,
          beforeSnapshot: null,
          afterSnapshot: null,
          sheetDeltaRecord: null,
          sheetDeltaAfter: null,
          docBlockDelta: storedDocDelta,
          revertedRevisionId: null,
          clonedFromRevisionId: null,
          revertedById: null,
          includedHumanIds: [],
          bytes,
        });
      }

      if (beforeSnapshot) backfillTailAfter(beforeSnapshot);
      let locs = normalizeLocations(locations, mod);
      let changeTotal = locs.length;
      const clonedBefore = cloneSnapshot(beforeSnapshot);
      const resolvedAfter = afterSnapshot || (typeof captureSnapshot === "function" ? captureSnapshot(false) : null);
      const clonedAfter = cloneSnapshot(resolvedAfter);
      if (!locs.length && clonedBefore && clonedAfter) {
        const diff = deriveChangedLocations(clonedBefore, clonedAfter);
        if (diff.total > 0) {
          locs = normalizeLocations(diff.locations, mod);
          changeTotal = diff.total;
        }
      }
      const seq = nextSeq++;
      const bytes = estimateSnapshotBytes(clonedBefore) + estimateSnapshotBytes(clonedAfter);
      const epoch = Number.isInteger(epochAfter)
        ? epochAfter
        : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0);
      return appendEntry({
        id: "rev-" + seq,
        seq,
        actor: "ai",
        kind: "edit",
        module: mod,
        label: String(label || defaultAiLabel(mod, locs)),
        turnId: turnId ? String(turnId) : null,
        locations: locs,
        changeCount: Math.max(1, changeTotal || locs.length),
        at: Date.now(),
        epochAfter: epoch,
        beforeSnapshot: clonedBefore,
        afterSnapshot: clonedAfter,
        sheetDeltaRecord: null,
        sheetDeltaAfter: null,
        docBlockDelta: null,
        revertedRevisionId: null,
        clonedFromRevisionId: null,
        revertedById: null,
        includedHumanIds: [],
        bytes,
      });
    }

    function findIndexById(id) {
      return entries.findIndex((e) => e.id === id);
    }

    function inspectRevertAi(revisionId) {
      const idx = findIndexById(revisionId);
      if (idx < 0) return { ok: false, reason: "편집 기록을 찾을 수 없습니다." };
      const rev = entries[idx];
      if (rev.actor !== "ai" || rev.kind !== "edit") {
        return { ok: false, reason: "AI 편집 기록만 이 방식으로 되돌릴 수 있습니다." };
      }
      if (rev.revertedById) {
        return { ok: false, reason: "이미 되돌린 AI 편집입니다." };
      }
      if (!rev.beforeSnapshot && !rev.sheetDeltaRecord && !rev.docBlockDelta && !rev.hwpEmbed) {
        return { ok: false, reason: "되돌릴 이전 시점이 없습니다." };
      }
      const subsequentHuman = entries
        .slice(idx + 1)
        .filter((e) => e.actor === "human" && e.kind === "edit");
      const curEpoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch;
      const unrecordedManual = curEpoch !== lastRecordedEpoch;
      const subsequentHumanCount = subsequentHuman.length + (unrecordedManual && subsequentHuman.length === 0 ? 1 : 0);
      return {
        ok: true,
        revision: publicView(rev),
        hasSubsequentHumanEdits: subsequentHumanCount > 0,
        subsequentHumanCount,
        subsequentHumanIds: subsequentHuman.map((e) => e.id),
      };
    }

    function collapseSheetDeltaChain(targetIdx, targetMode) {
      const deltaApi = host.__CONSORSOFFICE_SHEET_DELTA__;
      if (!deltaApi || typeof deltaApi.cells !== "function" || typeof deltaApi.captureRefs !== "function") return null;
      const perSheet = new Map();
      const mergeRecord = (rec) => {
        if (!isSheetDeltaRecord(rec) || rec.shift) return false;
        for (const sheet of rec.sheets) {
          if (!sheet || sheet.absent || sheet.alias || !sheet.delta) return false;
          if (!isFloat64View(sheet.delta.packed)) return false;
          let cellMap = perSheet.get(sheet.name);
          if (!cellMap) {
            cellMap = new Map();
            perSheet.set(sheet.name, cellMap);
          }
          for (const [ref, entry] of deltaApi.cells(sheet.delta)) {
            cellMap.set(ref, entry);
          }
        }
        return true;
      };
      if (targetMode === "before") {
        for (let i = entries.length - 1; i >= targetIdx; i -= 1) {
          if (!mergeRecord(entries[i].sheetDeltaRecord)) return null;
        }
      } else {
        if (entries[targetIdx].sheetDeltaAfter) {
          if (!mergeRecord(entries[targetIdx].sheetDeltaAfter)) return null;
        } else if (targetIdx === entries.length - 1) {
          return null;
        }
        for (let i = entries.length - 1; i > targetIdx; i -= 1) {
          if (!mergeRecord(entries[i].sheetDeltaRecord)) return null;
        }
      }
      const sheets = [];
      let bytes = 256;
      for (const [sheetName, cellMap] of perSheet.entries()) {
        const tempMap = Object.create(null);
        const refs = [];
        for (const [ref, entry] of cellMap.entries()) {
          refs.push(ref);
          if (entry !== undefined) tempMap[ref] = entry;
        }
        const delta = deltaApi.captureRefs(tempMap, refs);
        sheets.push({ name: sheetName, delta });
        bytes += delta.bytes || 0;
      }
      return { kind: "delta", sheets, bytes };
    }

    async function applySheetDeltaTransition({ targetIdx, targetMode, module, label, turnId, locations, revertedRevisionId, clonedFromRevisionId, includedHumanIds }) {
      const deltaApi = host.__CONSORSOFFICE_SHEET_DELTA__;
      const targetRecord = collapseSheetDeltaChain(targetIdx, targetMode);
      if (!targetRecord) return null;
      if (sheetDataStore && deltaWouldChangeProtected(targetRecord.sheets, sheetDataStore)) {
        host.__CONSORSOFFICE_SHEET_PROTECT__?.alertBlocked?.();
        return { ok: false, reason: "보호된 시트는 복원할 수 없습니다." };
      }

      let inverseRecord = null;
      if (typeof applySheetDelta === "function") {
        const preApplySnapshotDelta = sheetDataStore ? captureAfterSheetDelta(targetRecord, sheetDataStore) : null;
        const applied = await applySheetDelta(targetRecord, {
          direction: targetMode,
          module,
          label,
          clonedFromRevisionId,
        });
        if (applied && applied.ok === false) {
          return { ok: false, reason: applied.reason || "시트 델타를 복원할 수 없습니다." };
        }
        inverseRecord = isSheetDeltaRecord(applied?.inverse)
          ? cloneSheetDeltaRecord(applied.inverse)
          : preApplySnapshotDelta;
      } else if (sheetDataStore && deltaApi && typeof deltaApi.apply === "function") {
        const inverseSheets = [];
        let invBytes = 256;
        for (const sheet of targetRecord.sheets) {
          if (!sheetDataStore[sheet.name]) sheetDataStore[sheet.name] = {};
          const undone = deltaApi.apply(sheetDataStore[sheet.name], sheet.delta);
          inverseSheets.push({ name: sheet.name, delta: undone });
          invBytes += undone.bytes || 0;
        }
        inverseRecord = { kind: "delta", sheets: inverseSheets, bytes: invBytes };
      } else {
        return null;
      }

      syncAfterRestore?.(module);
      const seq = nextSeq++;
      const storedBefore = inverseRecord || cloneSheetDeltaRecord(targetRecord);
      const storedAfter = cloneSheetDeltaRecord(targetRecord);
      const bytes = estimateDeltaBytes(storedBefore) + estimateDeltaBytes(storedAfter);
      const epoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch;
      const appended = appendEntry({
        id: "rev-" + seq,
        seq,
        actor: "human",
        kind: "revert",
        module: String(module || getActiveModule?.() || "SHEET"),
        label,
        turnId: turnId || null,
        locations: normalizeLocations(locations, module),
        changeCount: Math.max(1, Array.isArray(locations) ? locations.length : 1),
        at: Date.now(),
        epochAfter: epoch,
        beforeSnapshot: null,
        afterSnapshot: null,
        sheetDeltaRecord: storedBefore,
        sheetDeltaAfter: storedAfter,
        docBlockDelta: null,
        revertedRevisionId: revertedRevisionId || null,
        clonedFromRevisionId: clonedFromRevisionId || null,
        revertedById: null,
        includedHumanIds: Array.isArray(includedHumanIds) ? [...includedHumanIds] : [],
        bytes,
      });
      return { ok: true, revision: appended };
    }

    function isCollapsibleDocDeltaMap(targetByIndex) {
      // Fail-closed: mixed deletions at indices <= any written/retained index (or non-contiguous delete holes)
      // would cause index-shift corruption in `applyDocBlockDelta`; return false to force full snapshot fallback.
      const nullIndices = [];
      let maxWriteIdx = -1;
      for (const [index, node] of targetByIndex.entries()) {
        if (node === null || node === undefined) nullIndices.push(index);
        else if (index > maxWriteIdx) maxWriteIdx = index;
      }
      if (nullIndices.length === 0) return true;
      nullIndices.sort((a, b) => a - b);
      if (nullIndices[0] <= maxWriteIdx) return false;
      for (let i = 1; i < nullIndices.length; i += 1) {
        if (nullIndices[i] !== nullIndices[i - 1] + 1) return false;
      }
      return true;
    }

    function isDocBlockDeltaListCollapsible(list) {
      if (!Array.isArray(list)) return false;
      const map = new Map();
      for (const item of list) {
        if (!item || !Number.isInteger(item.index) || item.index < 0) return false;
        map.set(item.index, item.node);
      }
      return isCollapsibleDocDeltaMap(map);
    }

    function isDocBlockDeltaCollapsible(delta) {
      if (!delta || typeof delta !== "object") return false;
      return isDocBlockDeltaListCollapsible(delta.beforeBlocks) && isDocBlockDeltaListCollapsible(delta.afterBlocks);
    }

    function collapseDocBlockDeltaChain(targetIdx, targetMode) {
      const targetMod = entries[targetIdx]?.docBlockDelta?.module || entries[targetIdx]?.module || "DOC";
      const targetByIndex = new Map();
      let baseSnapshotToRestore = null;
      let sawStructuralDeleteInChain = false;
      const applyList = (list) => {
        if (!Array.isArray(list)) return false;
        let maxIdxInStep = -1;
        let minNullInStep = Infinity;
        for (const item of list) {
          if (!item || !Number.isInteger(item.index) || item.index < 0) return false;
          if (item.index > maxIdxInStep) maxIdxInStep = item.index;
          if (item.node === null || item.node === undefined) {
            if (item.index < minNullInStep) minNullInStep = item.index;
          }
          targetByIndex.set(item.index, item.node);
        }
        if (minNullInStep < Infinity && minNullInStep < maxIdxInStep) {
          sawStructuralDeleteInChain = true;
        }
        return true;
      };
      if (targetMode === "before") {
        // If any subsequent entry stored a full beforeSnapshot, restore the earliest one first
        // (it captures the exact state after targetIdx and before all subsequent full-snapshot edits),
        // then apply remaining docBlockDeltas from that point down to targetIdx.
        let earliestFullSnapIdx = -1;
        for (let i = targetIdx + 1; i < entries.length; i += 1) {
          if (!entries[i].docBlockDelta && entries[i].beforeSnapshot) {
            earliestFullSnapIdx = i;
            break;
          }
        }
        const startIdx = earliestFullSnapIdx >= 0 ? earliestFullSnapIdx - 1 : entries.length - 1;
        if (earliestFullSnapIdx >= 0) {
          baseSnapshotToRestore = entries[earliestFullSnapIdx].beforeSnapshot;
        }
        for (let i = startIdx; i >= targetIdx; i -= 1) {
          const delta = entries[i].docBlockDelta;
          if (!delta || (delta.module && delta.module !== targetMod)) return null;
          if (!applyList(delta.beforeBlocks)) return null;
        }
      } else if (targetIdx < entries.length - 1) {
        let earliestFullSnapIdx = -1;
        for (let i = targetIdx + 1; i < entries.length; i += 1) {
          if (!entries[i].docBlockDelta && entries[i].beforeSnapshot) {
            earliestFullSnapIdx = i;
            break;
          }
        }
        const startIdx = earliestFullSnapIdx >= 0 ? earliestFullSnapIdx - 1 : entries.length - 1;
        if (earliestFullSnapIdx >= 0) {
          baseSnapshotToRestore = entries[earliestFullSnapIdx].beforeSnapshot;
        }
        for (let i = startIdx; i > targetIdx; i -= 1) {
          const delta = entries[i].docBlockDelta;
          if (!delta || (delta.module && delta.module !== targetMod)) return null;
          if (!applyList(delta.beforeBlocks)) return null;
        }
      } else if (entries[targetIdx].docBlockDelta) {
        if (!applyList(entries[targetIdx].docBlockDelta.afterBlocks)) return null;
      } else {
        return null;
      }
      if (sawStructuralDeleteInChain || !isCollapsibleDocDeltaMap(targetByIndex)) {
        return null;
      }
      const indices = Array.from(targetByIndex.keys()).sort((a, b) => a - b);
      return {
        module: targetMod,
        baseSnapshotToRestore,
        afterBlocks: indices.map((index) => ({
          index,
          node: targetByIndex.get(index) === undefined || targetByIndex.get(index) === null
            ? targetByIndex.get(index)
            : cloneSnapshot(targetByIndex.get(index)),
        })),
      };
    }

    async function applyDocBlockDeltaTransition({ targetIdx, targetMode, module, label, turnId, locations, revertedRevisionId, clonedFromRevisionId, includedHumanIds }) {
      finalizeTailSnapshot();
      const targetPatch = collapseDocBlockDeltaChain(targetIdx, targetMode);
      if (!targetPatch) return null;
      if (targetPatch.baseSnapshotToRestore && typeof restoreSnapshot === "function") {
        await restoreSnapshot(cloneSnapshot(targetPatch.baseSnapshotToRestore), undefined, { keepProtections: true, source: "undo" });
      }
      let beforeBlocks = [];
      if (targetPatch.afterBlocks.length === 0) {
        beforeBlocks = [];
      } else if (typeof applyDocBlockDelta === "function") {
        const res = await applyDocBlockDelta(targetPatch, {
          direction: targetMode,
          module,
          label,
          clonedFromRevisionId,
        });
        if (res && res.ok === false) {
          return { ok: false, reason: res.reason || "문서 블록 델타를 복원할 수 없습니다." };
        }
        beforeBlocks = Array.isArray(res?.beforeBlocks) ? res.beforeBlocks : [];
      } else if (docTabStore && docTabStore[targetPatch.module] && Array.isArray(docTabStore[targetPatch.module].editorNodes)) {
        const nodes = docTabStore[targetPatch.module].editorNodes;
        const origLen = nodes.length;
        const inPlaceWrites = [];
        const toRemove = [];
        const appendWrites = [];
        for (const item of targetPatch.afterBlocks) {
          if (!Number.isInteger(item?.index) || item.index < 0) return null;
          if (item.node === undefined || item.node === null) {
            toRemove.push(item);
          } else if (item.index < origLen) {
            inPlaceWrites.push(item);
          } else {
            appendWrites.push(item);
          }
        }
        toRemove.sort((a, b) => b.index - a.index);
        appendWrites.sort((a, b) => a.index - b.index);
        const postRemoveLen = origLen - toRemove.filter((it) => it.index < origLen).length;
        let expectedIdx = postRemoveLen;
        let wouldCreateHole = false;
        for (const item of appendWrites) {
          if (item.index > expectedIdx) {
            wouldCreateHole = true;
            break;
          }
          expectedIdx += 1;
        }
        if (wouldCreateHole) {
          const rev = entries[targetIdx];
          const hasFallbackSnap = targetMode === "before" ? Boolean(rev?.beforeSnapshot) : Boolean(rev?.afterSnapshot);
          if (hasFallbackSnap) return null;
        }
        for (const item of targetPatch.afterBlocks) {
          const prevNode = item.index < origLen ? nodes[item.index] : undefined;
          beforeBlocks.push({
            index: item.index,
            node: prevNode === undefined || prevNode === null ? prevNode : cloneSnapshot(prevNode),
          });
        }
        for (const item of inPlaceWrites) {
          nodes[item.index] = cloneSnapshot(item.node);
        }
        for (const item of toRemove) {
          if (item.index < nodes.length) nodes.splice(item.index, 1);
        }
        for (const item of appendWrites) {
          const cloned = cloneSnapshot(item.node);
          if (item.index < nodes.length) nodes[item.index] = cloned;
          else nodes.push(cloned);
        }
      } else {
        return null;
      }
      syncAfterRestore?.(module);
      const storedDelta = cloneDocBlockDelta({
        module: targetPatch.module,
        beforeBlocks,
        afterBlocks: targetPatch.afterBlocks,
      });
      const seq = nextSeq++;
      const bytes = estimateDocBlockDeltaBytes(storedDelta);
      const epoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch;
      const appended = appendEntry({
        id: "rev-" + seq,
        seq,
        actor: "human",
        kind: "revert",
        module: String(module || targetPatch.module || "DOC"),
        label,
        turnId: turnId || null,
        locations: normalizeLocations(locations, module),
        changeCount: Math.max(1, Array.isArray(locations) ? locations.length : 1),
        at: Date.now(),
        epochAfter: epoch,
        beforeSnapshot: null,
        afterSnapshot: null,
        sheetDeltaRecord: null,
        sheetDeltaAfter: null,
        docBlockDelta: storedDelta,
        revertedRevisionId: revertedRevisionId || null,
        clonedFromRevisionId: clonedFromRevisionId || null,
        revertedById: null,
        includedHumanIds: Array.isArray(includedHumanIds) ? [...includedHumanIds] : [],
        bytes,
      });
      return { ok: true, revision: appended };
    }

    async function applyClonedSnapshot({ targetSnapshot, module, label, turnId, locations, revertedRevisionId, clonedFromRevisionId, includedHumanIds }) {
      if (typeof restoreSnapshot !== "function" || typeof captureSnapshot !== "function") {
        return { ok: false, reason: "작업공간 복원 경로를 사용할 수 없습니다." };
      }
      finalizeTailSnapshot();
      const currentSnap = captureSnapshot(false);
      const clonedTarget = cloneSnapshot(targetSnapshot);
      if (!clonedTarget) return { ok: false, reason: "복원할 시점이 없습니다." };
      if (typeof canRestoreSnapshot === "function") {
        const guard = canRestoreSnapshot(clonedTarget);
        if (guard && guard.ok === false) {
          return { ok: false, reason: guard.reason || "보호된 문서는 복원할 수 없습니다." };
        }
      }
      if (sheetDataStore && host.__CONSORSOFFICE_SHEET_PROTECT__?.restoreWouldChange?.(clonedTarget, sheetDataStore)) {
        host.__CONSORSOFFICE_SHEET_PROTECT__.alertBlocked?.();
        return { ok: false, reason: "보호된 시트는 복원할 수 없습니다." };
      }
      if (hostDoc && host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isUndoBlocked?.(hostDoc, clonedTarget, docTabStore)) {
        return { ok: false, reason: "편집 제한이 적용된 문서입니다" };
      }
      await restoreSnapshot(clonedTarget, undefined, { keepProtections: true, source: "undo" });
      syncAfterRestore?.(module);
      commitDeferredUndoSnapshot?.(currentSnap, { actor: "revert", clonedFromRevisionId });
      const seq = nextSeq++;
      const storedBefore = cloneSnapshot(currentSnap);
      const storedAfter = cloneSnapshot(clonedTarget);
      const bytes = estimateSnapshotBytes(storedBefore) + estimateSnapshotBytes(storedAfter);
      const epoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch;
      const appended = appendEntry({
        id: "rev-" + seq,
        seq,
        actor: "human",
        kind: "revert",
        module: String(module || getActiveModule?.() || "DOC"),
        label,
        turnId: turnId || null,
        locations: normalizeLocations(locations, module),
        changeCount: Math.max(1, Array.isArray(locations) ? locations.length : 1),
        at: Date.now(),
        epochAfter: epoch,
        beforeSnapshot: storedBefore,
        afterSnapshot: storedAfter,
        revertedRevisionId: revertedRevisionId || null,
        clonedFromRevisionId: clonedFromRevisionId || null,
        revertedById: null,
        includedHumanIds: Array.isArray(includedHumanIds) ? [...includedHumanIds] : [],
        bytes,
      });
      return { ok: true, revision: appended };
    }

    async function revertAiRevision(revisionId, { includeSubsequentHuman = false } = {}) {
      const info = inspectRevertAi(revisionId);
      if (!info.ok) return info;
      if (info.hasSubsequentHumanEdits && !includeSubsequentHuman) {
        return {
          ...info,
          ok: false,
          needsConfirmation: true,
        };
      }
      const idx = findIndexById(revisionId);
      const rev = entries[idx];
      let res = null;
      if (rev.hwpEmbed) {
        if (typeof revertHwpEdit !== "function") {
          return { ok: false, reason: "HWP 편집기 되돌리기 경로를 사용할 수 없습니다." };
        }
        const reverted = await revertHwpEdit({
          turnId: rev.turnId,
          afterGeneration: rev.hwpAfterGeneration,
          undoSteps: rev.hwpUndoSteps || 1,
        });
        if (!reverted) {
          return { ok: false, reason: "HWP 문서가 변경되어 되돌릴 수 없습니다." };
        }
        const seq = nextSeq++;
        const epoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch;
        const appended = appendEntry({
          id: "rev-" + seq,
          seq,
          actor: "human",
          kind: "revert",
          module: "HWP",
          label: `AI 편집 되돌리기 (#${rev.seq})`,
          turnId: rev.turnId || null,
          locations: normalizeLocations(rev.locations, "HWP"),
          changeCount: Math.max(1, rev.locations.length),
          at: Date.now(),
          epochAfter: epoch,
          beforeSnapshot: null,
          afterSnapshot: null,
          sheetDeltaRecord: null,
          sheetDeltaAfter: null,
          docBlockDelta: null,
          hwpEmbed: false,
          revertedRevisionId: rev.id,
          clonedFromRevisionId: rev.id,
          revertedById: null,
          includedHumanIds: Array.isArray(info.subsequentHumanIds) ? [...info.subsequentHumanIds] : [],
          bytes: 512,
        });
        res = { ok: true, revision: appended };
      } else if (rev.sheetDeltaRecord) {
        res = await applySheetDeltaTransition({
          targetIdx: idx,
          targetMode: "before",
          module: rev.module,
          label: `AI 편집 되돌리기 (#${rev.seq})`,
          turnId: rev.turnId,
          locations: rev.locations,
          revertedRevisionId: rev.id,
          clonedFromRevisionId: rev.id,
          includedHumanIds: info.subsequentHumanIds,
        });
      } else if (rev.docBlockDelta) {
        res = await applyDocBlockDeltaTransition({
          targetIdx: idx,
          targetMode: "before",
          module: rev.module,
          label: `AI 편집 되돌리기 (#${rev.seq})`,
          turnId: rev.turnId,
          locations: rev.locations,
          revertedRevisionId: rev.id,
          clonedFromRevisionId: rev.id,
          includedHumanIds: info.subsequentHumanIds,
        });
      }
      if (!res) {
        res = await applyClonedSnapshot({
          targetSnapshot: rev.beforeSnapshot,
          module: rev.module,
          label: `AI 편집 되돌리기 (#${rev.seq})`,
          turnId: rev.turnId,
          locations: rev.locations,
          revertedRevisionId: rev.id,
          clonedFromRevisionId: rev.id,
          includedHumanIds: info.subsequentHumanIds,
        });
      }
      if (res.ok) {
        const revertId = res.revision.id;
        rev.revertedById = revertId;
        for (let j = idx + 1; j < entries.length; j += 1) {
          const later = entries[j];
          if (later.id === revertId) break;
          if (later.actor === "ai" && later.kind === "edit" && !later.revertedById) {
            later.revertedById = revertId;
          }
        }
        onChange?.();
        return {
          ...res,
          revertedRevisionId: rev.id,
          includedHumanCount: info.subsequentHumanCount,
        };
      }
      return res;
    }

    function recordExternalAiRevert({ turnId, beforeSnapshot, afterSnapshot, epochAfter } = {}) {
      let targetIdx = -1;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const e = entries[i];
        if (e.actor === "ai" && e.kind === "edit" && !e.revertedById && (!turnId || e.turnId === String(turnId))) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx < 0) return null;
      const rev = entries[targetIdx];
      const storedBefore = cloneSnapshot(beforeSnapshot);
      const storedAfter = cloneSnapshot(afterSnapshot || rev.beforeSnapshot);
      const seq = nextSeq++;
      const bytes = estimateSnapshotBytes(storedBefore) + estimateSnapshotBytes(storedAfter);
      const epoch = Number.isInteger(epochAfter)
        ? epochAfter
        : (typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : lastRecordedEpoch);
      const appended = appendEntry({
        id: "rev-" + seq,
        seq,
        actor: "human",
        kind: "revert",
        module: rev.module,
        label: `AI 편집 되돌리기 (#${rev.seq})`,
        turnId: rev.turnId,
        locations: normalizeLocations(rev.locations, rev.module),
        changeCount: Math.max(1, rev.locations.length),
        at: Date.now(),
        epochAfter: epoch,
        beforeSnapshot: storedBefore,
        afterSnapshot: storedAfter,
        revertedRevisionId: rev.id,
        clonedFromRevisionId: rev.id,
        revertedById: null,
        includedHumanIds: [],
        bytes,
      });
      rev.revertedById = appended.id;
      for (let j = targetIdx + 1; j < entries.length; j += 1) {
        const later = entries[j];
        if (later.id === appended.id) break;
        if (later.actor === "ai" && later.kind === "edit" && !later.revertedById) {
          later.revertedById = appended.id;
        }
      }
      onChange?.();
      return appended;
    }

    async function restoreRevision(revisionId) {
      finalizeTailSnapshot();
      const idx = findIndexById(revisionId);
      if (idx < 0) return { ok: false, reason: "편집 기록을 찾을 수 없습니다." };
      const rev = entries[idx];
      if (rev.sheetDeltaRecord || rev.sheetDeltaAfter) {
        const deltaRes = await applySheetDeltaTransition({
          targetIdx: idx,
          targetMode: "after",
          module: rev.module,
          label: `편집 기록 #${rev.seq} 복원`,
          turnId: rev.turnId,
          locations: rev.locations,
          revertedRevisionId: null,
          clonedFromRevisionId: rev.id,
          includedHumanIds: [],
        });
        if (deltaRes) return deltaRes;
      }
      if (rev.docBlockDelta) {
        const docRes = await applyDocBlockDeltaTransition({
          targetIdx: idx,
          targetMode: "after",
          module: rev.module,
          label: `편집 기록 #${rev.seq} 복원`,
          turnId: rev.turnId,
          locations: rev.locations,
          revertedRevisionId: null,
          clonedFromRevisionId: rev.id,
          includedHumanIds: [],
        });
        if (docRes) return docRes;
      }
      if (!rev.afterSnapshot) return { ok: false, reason: "복원할 시점이 없습니다." };
      return applyClonedSnapshot({
        targetSnapshot: rev.afterSnapshot,
        module: rev.module,
        label: `편집 기록 #${rev.seq} 복원`,
        turnId: rev.turnId,
        locations: rev.locations,
        revertedRevisionId: null,
        clonedFromRevisionId: rev.id,
        includedHumanIds: [],
      });
    }

    function latestRevertibleAiRevision() {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const e = entries[i];
        if (e.actor === "ai" && e.kind === "edit" && !e.revertedById && (e.beforeSnapshot || e.sheetDeltaRecord || e.docBlockDelta || e.hwpEmbed)) {
          return publicView(e);
        }
      }
      return null;
    }

    function changedCount() {
      let count = 0;
      for (const e of entries) {
        if (e.kind === "edit") count += e.changeCount;
      }
      return count;
    }

    function reset() {
      entries.length = 0;
      totalBytes = 0;
      lastRecordedEpoch = typeof getHistoryMutationEpoch === "function" ? getHistoryMutationEpoch() : 0;
      onChange?.();
    }

    return {
      MAX_REVISIONS,
      MAX_REVISION_BYTES,
      recordHumanEdit,
      retractHumanEdit,
      recordAiEdit,
      recordExternalAiRevert,
      inspectRevertAi,
      revertAiRevision,
      restoreRevision,
      latestRevertibleAiRevision,
      changedCount,
      list: () => entries.map(publicView),
      size: () => entries.length,
      reset,
    };
  }

  /**
   * 코파일럿 패널 내부 "바뀐 곳 N" 막대 및 append-only 리비전 목록 서랍 UI 제어기.
   */
  function createRevisionsPanel({ document, store, onLocate, onNotify, isBusy }) {
    const byId = (id) => document.getElementById(id);
    const icons = host.__CONSORSOFFICE_ICONS__;
    const relativeTime = host.__CONSORSOFFICE_COPILOT_THREAD_VIEW__?.relativeTime;
    let isOpen = false;
    let pendingConfirm = null;
    let working = false;

    const mkEl = (tag, cls, txt) => {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (txt !== undefined) el.textContent = txt;
      return el;
    };

    function actorLabel(rev) {
      if (rev.kind === "revert") return "복원";
      return rev.actor === "ai" ? "AI" : "사람";
    }

    function closeConfirm() {
      pendingConfirm = null;
      renderConfirm();
    }

    function renderConfirm() {
      const box = byId("copilot-revisions-confirm");
      const textEl = byId("copilot-revisions-confirm-text");
      if (!box || !textEl) return;
      if (!pendingConfirm) {
        box.hidden = true;
        textEl.textContent = "";
        return;
      }
      box.hidden = false;
      const n = pendingConfirm.subsequentHumanCount;
      textEl.textContent = n > 0
        ? `이 AI 편집 이후에 수동 편집 ${n}건이 있습니다. 함께 되돌릴까요?`
        : "이 AI 편집 이후에 수동 편집이 있습니다. 함께 되돌릴까요?";
    }

    async function requestRevertAi(revisionId, includeSubsequentHuman = false) {
      if (working || isBusy?.()) return;
      working = true;
      render();
      try {
        const res = await store.revertAiRevision(revisionId, { includeSubsequentHuman });
        if (res.needsConfirmation) {
          pendingConfirm = {
            revisionId,
            subsequentHumanCount: res.subsequentHumanCount,
          };
          isOpen = true;
          render();
          byId("btn-copilot-revisions-confirm-ok")?.focus?.();
          return;
        }
        pendingConfirm = null;
        if (res.ok) {
          const msg = res.includedHumanCount > 0
            ? `AI 편집과 후속 수동 편집 ${res.includedHumanCount}건을 함께 되돌렸습니다`
            : "AI 편집을 되돌렸습니다";
          onNotify?.(msg);
        } else if (res.reason) {
          onNotify?.(res.reason);
        }
      } catch (err) {
        onNotify?.(String(err?.message || "편집을 되돌리지 못했습니다"));
      } finally {
        working = false;
        render();
      }
    }

    async function requestRestore(revisionId) {
      if (working || isBusy?.()) return;
      working = true;
      render();
      try {
        const res = await store.restoreRevision(revisionId);
        pendingConfirm = null;
        if (res.ok) onNotify?.("선택한 시점으로 복원했습니다");
        else if (res.reason) onNotify?.(res.reason);
      } catch (err) {
        onNotify?.(String(err?.message || "선택한 시점으로 복원하지 못했습니다"));
      } finally {
        working = false;
        render();
      }
    }

    function renderList() {
      const listEl = byId("copilot-revisions-list");
      if (!listEl) return;
      const revs = store.list();
      if (revs.length === 0) {
        listEl.replaceChildren(mkEl("div", "eo-copilot-rev-empty", "기록된 편집이 없습니다."));
        return;
      }
      const busy = working || Boolean(isBusy?.());
      const rows = [];
      for (let i = revs.length - 1; i >= 0; i -= 1) {
        const rev = revs[i];
        const row = mkEl("div", "eo-copilot-rev-item");
        row.setAttribute("role", "listitem");
        row.dataset.revisionId = rev.id;
        row.dataset.actor = rev.actor;
        row.dataset.kind = rev.kind;

        const top = mkEl("div", "eo-copilot-rev-item-top");
        const badgeCls = rev.kind === "revert"
          ? "eo-copilot-rev-badge eo-copilot-rev-badge--revert"
          : rev.actor === "ai"
            ? "eo-copilot-rev-badge eo-copilot-rev-badge--ai"
            : "eo-copilot-rev-badge eo-copilot-rev-badge--human";
        top.appendChild(mkEl("span", badgeCls, actorLabel(rev)));
        top.appendChild(mkEl("span", "eo-copilot-rev-seq", `#${rev.seq}`));
        top.appendChild(mkEl("span", "eo-copilot-rev-title", rev.label));
        if (rev.revertedById) {
          top.appendChild(mkEl("span", "eo-copilot-rev-tag", "되돌림"));
        }
        const timeText = typeof relativeTime === "function" ? relativeTime(rev.at) : "";
        if (timeText) top.appendChild(mkEl("span", "eo-copilot-rev-time", timeText));
        row.appendChild(top);

        const bottom = mkEl("div", "eo-copilot-rev-item-foot");
        const locsWrap = mkEl("div", "eo-copilot-rev-locs");
        for (const loc of rev.locations) {
          const locBtn = mkEl("button", "eo-copilot-rev-loc", loc.label);
          locBtn.type = "button";
          locBtn.addEventListener("click", () => onLocate?.(loc));
          locsWrap.appendChild(locBtn);
        }
        bottom.appendChild(locsWrap);

        const acts = mkEl("div", "eo-copilot-rev-actions");
        if (rev.actor === "ai" && rev.kind === "edit" && !rev.revertedById && rev.hasBeforeSnapshot) {
          const revertBtn = mkEl("button", "eo-copilot-rev-act", "되돌리기");
          revertBtn.type = "button";
          revertBtn.dataset.revAction = "revert-ai";
          revertBtn.dataset.revisionId = rev.id;
          revertBtn.disabled = busy;
          revertBtn.addEventListener("click", () => void requestRevertAi(rev.id, false));
          acts.appendChild(revertBtn);
        }
        if (rev.hasAfterSnapshot && i < revs.length - 1) {
          const restoreBtn = mkEl("button", "eo-copilot-rev-act", "이 시점으로 복원");
          restoreBtn.type = "button";
          restoreBtn.dataset.revAction = "restore";
          restoreBtn.dataset.revisionId = rev.id;
          restoreBtn.disabled = busy;
          restoreBtn.addEventListener("click", () => void requestRestore(rev.id));
          acts.appendChild(restoreBtn);
        }
        bottom.appendChild(acts);
        row.appendChild(bottom);
        rows.push(row);
      }
      listEl.replaceChildren(...rows);
    }

    function render() {
      const bar = byId("copilot-revisions-bar");
      const toggleBtn = byId("btn-copilot-revisions");
      const toggleLabel = byId("copilot-revisions-count");
      const revertLatestBtn = byId("btn-copilot-revert-ai");
      const drawer = byId("copilot-revisions-drawer");
      if (!bar || !toggleBtn || !drawer) return;

      const totalRevs = store.size();
      const changed = store.changedCount();
      const latestAi = store.latestRevertibleAiRevision();
      const busy = working || Boolean(isBusy?.());

      bar.hidden = totalRevs === 0;
      if (toggleLabel) toggleLabel.textContent = `바뀐 곳 ${changed}`;
      toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      toggleBtn.disabled = totalRevs === 0;

      if (revertLatestBtn) {
        revertLatestBtn.hidden = !latestAi;
        revertLatestBtn.disabled = busy || !latestAi;
      }

      drawer.hidden = !isOpen || totalRevs === 0;
      renderConfirm();
      if (!drawer.hidden) renderList();
    }

    function bind() {
      const toggleBtn = byId("btn-copilot-revisions");
      const closeBtn = byId("btn-copilot-revisions-close");
      const revertLatestBtn = byId("btn-copilot-revert-ai");
      const confirmOk = byId("btn-copilot-revisions-confirm-ok");
      const confirmCancel = byId("btn-copilot-revisions-confirm-cancel");

      toggleBtn?.addEventListener("click", () => {
        isOpen = !isOpen;
        if (!isOpen) pendingConfirm = null;
        render();
      });
      closeBtn?.addEventListener("click", () => {
        isOpen = false;
        pendingConfirm = null;
        render();
      });
      if (closeBtn && icons?.setIcon) icons.setIcon(document, closeBtn, "close");

      revertLatestBtn?.addEventListener("click", () => {
        const latestAi = store.latestRevertibleAiRevision();
        if (latestAi) void requestRevertAi(latestAi.id, false);
      });
      confirmOk?.addEventListener("click", () => {
        if (!pendingConfirm) return;
        const targetId = pendingConfirm.revisionId;
        void requestRevertAi(targetId, true);
      });
      confirmCancel?.addEventListener("click", () => {
        closeConfirm();
      });
      render();
    }

    return {
      bind,
      render,
      setOpen(next) {
        isOpen = Boolean(next);
        if (!isOpen) pendingConfirm = null;
        render();
      },
      isOpen: () => isOpen,
      requestRevertAi,
      requestRestore,
    };
  }

  host.__CONSORSOFFICE_COPILOT_REVISIONS__ = Object.freeze({
    MAX_REVISIONS,
    MAX_REVISION_BYTES,
    createRevisionStore,
    createRevisionsPanel,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
