// 코파일럿 편집 방식(PD-386, PD-491). 기존 내용을 고치는 응답은 미리보기 뒤 수락/모두 수락·아래에 삽입·거절/모두 거절 및 항목별 개별 수락·거절로,
// 새 내용만 더하는 응답은 문서에 초안으로 바로 넣고 유지·되돌리기로 다룬다.
// 이 파일은 그 판정(`classifyEditMode`), 단추 목록, 항목별 상태 전이·인덱스 보정, 아래에 삽입으로의 연산 변환과 실행을 둔다.

(function (host) {
  "use strict";

  const REVIEW = "review";
  const DRAFT = "draft";
  const opKind = (op) => String(op?.op || op?.type || op?.kind || "").trim();

  // 원본을 건드리지 않고 새 것만 더하는 연산. 시트 쓰기는 빈 셀에만 쓸 때(아래 `isAdditive`)만 여기에 든다.
  const ADDITIVE_KINDS = Object.freeze({
    DOC: new Set(["doc.append"]),
    HWP: new Set(["doc.append"]),
    SLIDE: new Set(["slide.add", "slide.add_element"]),
    BASE: new Set(["base.add_field", "base.add_records"]),
    BOARD: new Set(["board.add_graph"]),
  });
  // 문단·범위의 글을 바꾸는 연산: 아래에 삽입은 이 연산에서만 보인다.
  const TEXT_REPLACE_KINDS = new Set(["doc.replace_span", "doc.replace_paragraphs"]);
  const INSERT_BELOW_KIND = "doc.insert_below";

  function sheetWriteIsAdditive(op, probe) {
    const cells = Array.isArray(op.cells) ? op.cells : [];
    if (cells.length === 0 || typeof probe?.isCellFilled !== "function") return false;
    return cells.every((cell) => !probe.isCellFilled(op, String(cell?.coord || "")));
  }

  function isAdditive(mod, op, probe) {
    const kind = opKind(op);
    if (mod === "SHEET") return kind === "sheet.write" && sheetWriteIsAdditive(op, probe);
    return ADDITIVE_KINDS[mod]?.has(kind) === true;
  }

  /**
   * `"draft"`: 모든 연산이 새 내용만 더한다(문서에 초안으로 바로 넣는다). `"review"`: 하나라도 기존 내용을 고치면(섞인 응답 포함) 미리보기를 거친다.
   * `probe.isCellFilled(op, coord)`는 시트 쓰기 대상 셀이 차 있는지 알려 준다. 없으면 시트 쓰기는 고치는 연산으로 본다.
   */
  function classifyEditMode(mod, operations, probe) {
    const ops = Array.isArray(operations) ? operations : [];
    if (ops.length === 0) return REVIEW;
    return ops.every((op) => op && typeof op === "object" && isAdditive(mod, op, probe)) ? DRAFT : REVIEW;
  }

  /** 아래에 삽입은 DOC·HWP의 문단·범위 글 교체에만 있다. 글이 아닌 연산(개인정보 가리기 등)이 섞이면 없다. */
  function canInsertBelow(mod, operations) {
    if (mod !== "DOC" && mod !== "HWP") return false;
    const kinds = (Array.isArray(operations) ? operations : []).map(opKind);
    return kinds.some((kind) => TEXT_REPLACE_KINDS.has(kind)) && kinds.every((kind) => TEXT_REPLACE_KINDS.has(kind) || kind === "doc.append");
  }

  const REVIEW_ACTIONS = new Set(["accept", "insert-below", "reject", "keep", "discard"]);

  const entryStatus = (entry) => (entry?.status ? entry.status : "pending");
  const pendingEntries = (change) => (Array.isArray(change?.changes?.entries) ? change.changes.entries.filter((e) => entryStatus(e) === "pending") : []);
  const pendingCount = (change) => {
    const entries = change?.changes?.entries;
    if (!Array.isArray(entries) || entries.length === 0) return Array.isArray(change?.operations) ? change.operations.length : 0;
    return pendingEntries(change).length + (Array.isArray(change?.changes?.omittedOps) ? change.changes.omittedOps.length : (Number(change?.changes?.omitted) || 0));
  };

  /** 인접한 같은 시트의 `sheet.write` 원자 연산을 하나로 합쳐 연산 개수 상한(64)과 범위 칩을 보존한다. */
  function coalesceSheetWrites(ops) {
    const out = [];
    for (const op of ops) {
      const prev = out.at(-1);
      if (
        prev && op
        && opKind(prev) === "sheet.write" && opKind(op) === "sheet.write"
        && String(prev.sheet || "") === String(op.sheet || "")
        && Array.isArray(prev.cells) && Array.isArray(op.cells)
      ) {
        out[out.length - 1] = { ...prev, cells: [...prev.cells, ...op.cells] };
      } else {
        out.push(op);
      }
    }
    return out;
  }

  /** 아직 결정되지 않은 항목의 원자 연산 목록. `omittedOps`가 있으면 뒤에 이어 붙인다. */
  function pendingOperations(change) {
    const entries = change?.changes?.entries;
    if (!Array.isArray(entries) || entries.length === 0 || !entries.every((e) => e && e.op)) {
      return Array.isArray(change?.operations) ? change.operations : [];
    }
    const ops = entries.filter((e) => entryStatus(e) === "pending" && e.op).map((e) => e.op);
    if (Array.isArray(change.changes.omittedOps) && change.changes.omittedOps.length > 0) {
      ops.push(...change.changes.omittedOps);
    }
    return coalesceSheetWrites(ops);
  }

  /** DOC/HWP 범위 교체가 문단 수를 바꿨을 때 뒤쪽 대기 항목과 omittedOps의 문단 번호를 보정하고, 겹치는 대기 항목은 중복 적용되지 않게 닫는다. */
  function adjustRemainingDocIndices(entries, appliedEntry, omittedOps = null) {
    if (!Array.isArray(entries) || !appliedEntry?.op) return;
    const op = appliedEntry.op;
    const kind = opKind(op);
    if (kind !== "doc.replace_paragraphs" || Array.isArray(op.replacements)) return;
    const idxKey = Number.isInteger(appliedEntry.hwpIndex) ? "hwpIndex" : "docIndex";
    const endKey = idxKey === "hwpIndex" ? "hwpEnd" : "docEnd";
    const start = Number.isInteger(appliedEntry[idxKey]) ? appliedEntry[idxKey] : Number(op.startIndex);
    const end = Number.isInteger(appliedEntry[endKey]) ? appliedEntry[endKey] : Number(op.endIndex);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) return;
    const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [op.text] : [];
    const delta = items.length - (end - start + 1);
    const shiftOp = (targetOp) => {
      if (!targetOp || typeof targetOp !== "object" || delta === 0) return;
      if (Number.isInteger(targetOp.index) && targetOp.index > end) targetOp.index += delta;
      if (Number.isInteger(targetOp.startIndex) && targetOp.startIndex > end) targetOp.startIndex += delta;
      if (Number.isInteger(targetOp.endIndex) && targetOp.endIndex > end) targetOp.endIndex += delta;
      if (Array.isArray(targetOp.replacements)) {
        for (const rep of targetOp.replacements) {
          if (Number.isInteger(rep?.index) && rep.index > end) rep.index += delta;
        }
      }
    };
    for (const entry of entries) {
      if (entry === appliedEntry || entryStatus(entry) !== "pending") continue;
      const eStart = Number.isInteger(entry[idxKey]) ? entry[idxKey] : Number.isInteger(entry.location?.paragraphIndex) ? entry.location.paragraphIndex : null;
      const eEnd = Number.isInteger(entry[endKey]) ? entry[endKey] : eStart;
      if (eStart === null) continue;
      // 이미 적용된 범위와 겹치는 후속 대기 항목은 중복 덮어쓰기를 막기 위해 거절 처리한다.
      if (eStart <= end && eEnd >= start) {
        entry.status = "rejected";
        continue;
      }
      if (delta !== 0 && eStart > end) {
        if (Number.isInteger(entry[idxKey])) entry[idxKey] += delta;
        if (Number.isInteger(entry[endKey])) entry[endKey] += delta;
        if (entry.location && Number.isInteger(entry.location.paragraphIndex)) entry.location.paragraphIndex += delta;
        const nextStart = Number.isInteger(entry[idxKey]) ? entry[idxKey] : eStart + delta;
        const nextEnd = Number.isInteger(entry[endKey]) ? entry[endKey] : nextStart;
        entry.label = "문단 " + (nextStart + 1) + (nextEnd > nextStart ? "~" + (nextEnd + 1) : "");
        shiftOp(entry.op);
      }
    }
    if (delta !== 0 && Array.isArray(omittedOps)) {
      for (const extraOp of omittedOps) shiftOp(extraOp);
    }
  }

  /** 응답 아래에 놓을 단추: `[action, 라벨]`. 대기 중인 미리보기는 수락(2건 이상이면 모두 수락)·(아래에 삽입)·거절(모두 거절), 초안은 유지·되돌리기. */
  function reviewActions(change) {
    if (change?.state === "pending") {
      const multi = pendingCount(change) >= 2;
      return [
        ["accept", multi ? "모두 수락" : "수락"],
        ...(change.insertBelow ? [["insert-below", "아래에 삽입"]] : []),
        ["reject", multi ? "모두 거절" : "거절"],
      ];
    }
    return change?.state === "draft" ? [["keep", "유지"], ["discard", "되돌리기"]] : [];
  }

  /** 다음 요청이나 문서 전환으로 결정이 없어진 변경: 대기 중인 미리보기는 거절하고 초안은 유지한다. */
  function settle(change) {
    if (change?.state === "pending") change.state = "rejected";
    else if (change?.state === "draft") change.state = "kept";
  }

  const isDiscarded = (change) => change?.state === "rejected" || change?.state === "discarded";
  const DISCARDED_LABEL = "거절됨";
  const discardedLabel = (change) => (change?.state === "discarded" ? "되돌림" : DISCARDED_LABEL);

  // 문단 하나의 글을 바꾸는 연산(`replace_span`, 문단별 교체)이 가리키는 문단의 모양. 표는 글로 바꿀 수 없어 거부하고, 목록은 항목 목록으로 짓는다.
  function paragraphShape(reader, index) {
    const shape = reader.shape?.(index) ?? { tag: "p", items: [] };
    if (shape.tag === "table") throw new Error("표 문단은 글로 바꿀 수 없어 아래에 삽입도 못 합니다. 표 안의 글은 수락으로 한 칸 안의 구간을 고치세요.");
    return shape;
  }

  // 겹치는 것까지 센 횟수(둘 이상이면 어디를 바꿀지 특정할 수 없다).
  function occurrences(text, search) {
    let count = 0;
    for (let at = text.indexOf(search); at >= 0 && count < 2; at = text.indexOf(search, at + 1)) count += 1;
    return count;
  }

  const listKindOf = (shape) => (shape.tag === "ol" ? "ordered" : "bullet");

  // `replace_span`의 새 글: 바꾼 뒤의 문단 전체. 목록이면 구간이 든 항목 하나만 바뀐 새 목록이다.
  function spanInsert(op, index, reader) {
    const shape = paragraphShape(reader, index);
    const search = String(op?.search ?? "");
    const replace = String(op?.replace ?? "");
    const isList = shape.tag === "ul" || shape.tag === "ol";
    const texts = isList ? shape.items : [reader.text(index)];
    if (texts.some((text) => text === null)) throw new Error("아래에 삽입할 문단의 글을 읽지 못했습니다.");
    const hits = search ? texts.reduce((sum, text) => sum + occurrences(text, search), 0) : 0;
    const holder = texts.findIndex((text) => text.includes(search));
    if (!search || hits !== 1) throw new Error("변경할 대상 구간을 문단에서 유일하게 찾을 수 없습니다.");
    const next = texts.map((text, at) => (at === holder ? text.replace(search, () => replace) : text));
    return { after: index, plain: true, blocks: [isList ? { list: listKindOf(shape), items: next } : next[0]] };
  }

  // 문단별 교체의 새 글. 목록이면 줄마다 항목인 새 목록이다.
  function replacementInsert(rep, index, reader) {
    const shape = paragraphShape(reader, index);
    const text = String(rep?.text ?? "");
    if (shape.tag !== "ul" && shape.tag !== "ol") return { after: index, blocks: [text] };
    return { after: index, blocks: [{ list: listKindOf(shape), items: host.__CONSORSOFFICE_COPILOT_DOC_HTML__.listItemLines(text) }] };
  }

  /**
   * 고치는 연산을 "원문은 두고 새 글을 원 문단(범위) 바로 아래 새 문단으로" 넣는 연산 하나(`doc.insert_below`)로 바꾼다.
   * `reader.count`는 문단 수, `reader.text(index)`는 지금 문단의 글(모르면 null), `reader.shape(index)`(없어도 된다)는 `{ tag, items }`로
   * 문단이 표·목록인지와 목록 항목의 글이다. 문단 번호는 모두 바꾸기 전 문서의 번호다.
   * 문단 끝 너머를 가리키는 교체나 `doc.append`는 문서 끝에 더하는 연산으로 남긴다.
   */
  function toInsertBelowOperations(operations, reader) {
    const inserts = [];
    const rest = [];
    const lastIndex = reader.count - 1;
    for (const op of operations) {
      const kind = opKind(op);
      if (kind === "doc.replace_span") {
        const index = Number(op?.index);
        if (!Number.isInteger(index) || index < 0 || index > lastIndex) throw new Error("아래에 삽입할 문단 번호가 범위를 벗어났습니다.");
        inserts.push(spanInsert(op, index, reader));
      } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        for (const rep of op.replacements) {
          const index = Number(rep?.index);
          if (!Number.isInteger(index) || index < 0) continue;
          if (index > lastIndex) rest.push({ op: "doc.append", blocks: [String(rep?.text ?? "")] });
          else inserts.push(replacementInsert(rep, index, reader));
        }
      } else if (kind === "doc.replace_paragraphs") {
        const blocks = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [String(op.text)] : [];
        const after = Number.isInteger(op.endIndex) ? Math.min(lastIndex, Math.max(0, op.endIndex)) : lastIndex;
        if (after < 0) rest.push({ op: "doc.append", blocks });
        else inserts.push({ after, blocks });
      } else {
        rest.push(op);
      }
    }
    return inserts.length > 0 ? [{ op: INSERT_BELOW_KIND, inserts }, ...rest] : rest;
  }

  // 문서에 있던 글로 지은 블록(문단 글 또는 `{ list, items }` 목록): 태그·엔티티 표기로 다시 읽지 않고 텍스트로 넣는다.
  function buildPlainBlock(document, docHtml, item) {
    if (typeof item === "string") {
      const paragraph = document.createElement("p");
      docHtml.appendPlainText(document, paragraph, item);
      return paragraph;
    }
    const list = document.createElement(item.list === "ordered" ? "ol" : "ul");
    for (const text of item.items) {
      const li = document.createElement("li");
      docHtml.appendPlainText(document, li, text);
      list.appendChild(li);
    }
    return list;
  }

  /**
   * `doc.insert_below`를 편집기에 넣는다. `existing`은 바꾸기 전 블록 목록이라 앞에서 넣은 문단이 뒤 번호를 밀지 않는다.
   * 같은 문단 아래에 여러 번 넣으면 넣은 순서대로 쌓는다. 변경 추적이 켜져 있으면 넣은 문단을 삽입으로 표시한다.
   */
  function applyInserts({ document, docHtml, editor, existing, inserts, tracking, buildBlock, locations }) {
    const tails = new Map();
    const revisionId = tracking ? docHtml.nextRevisionId(editor) : 0;
    const dateIso = tracking ? new Date().toISOString() : "";
    for (const entry of inserts) {
      const anchor = existing[entry.after];
      if (!anchor) throw new Error("아래에 삽입할 문단을 찾을 수 없습니다.");
      entry.blocks.forEach((item, offset) => {
        const block = entry.plain ? buildPlainBlock(document, docHtml, item) : buildBlock(item);
        if (!block) return;
        if (tracking) docHtml.wrapBlockInserted(document, block, revisionId, dateIso);
        const previous = tails.get(anchor) || anchor;
        previous.parentNode.insertBefore(block, previous.nextSibling);
        tails.set(anchor, block);
        const index = entry.after + 1 + offset;
        locations.push({ module: "DOC", label: "문단 " + (index + 1), paragraphIndex: index });
      });
    }
  }

  /** 미리보기 전체/개별 수락·거절·초안 유지/되돌리기 상태 전이 컨트롤러 (PD-386, PD-491). */
  function createChangeReviewController(deps) {
    const {
      copilotActions,
      isBusy,
      setRunning,
      getActiveRunToken,
      scrollControl,
      renderThread,
      syncComposerControls,
      setStatusFeedback,
      panelExtras,
      runTurn,
      onPresenceState,
      onPresenceExit,
      isInstantApply,
    } = deps;

    function itemHandlersFor(msg) {
      return {
        onAcceptItem: (entry) => void acceptItem(msg, entry),
        onRejectItem: (entry) => rejectItem(msg, entry),
        isBusy,
      };
    }

    function showPendingPreview(msg) {
      const change = msg?.change;
      if (!change || change.state !== "pending") return;
      const handlers = itemHandlersFor(msg);
      if (typeof copilotActions.showPreview === "function") {
        copilotActions.showPreview(change.mod, change.changes, handlers);
      } else if (change.mod === "DOC") {
        copilotActions.showDocPreview?.(change.changes, handlers);
      }
    }

    function syncOverlayState() {
      copilotActions.setPreviewBusy?.(Boolean(isBusy()));
    }

    async function runVerifiedReview(msg, applyWork, options = {}) {
      const change = msg?.change;
      if (!change || change.state !== "pending" || isBusy()) return;
      const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
      const token = getActiveRunToken();
      setRunning(true);
      syncComposerControls();
      let shouldDrain = false;
      try {
        const curOps = pendingOperations(change);
        if (curOps.length === 0) {
          copilotActions.clearPreview();
          change.state = (change.changes?.entries || []).some((e) => e.status === "accepted") ? "accepted" : "rejected";
          msg.updatedInPlace = change.state === "accepted" && Boolean(msg.applied);
          onPresenceExit?.();
          shouldDrain = true;
          return;
        }
        const freshOk = copilotActions.verifyFingerprintAsync
          ? await copilotActions.verifyFingerprintAsync(change.mod, curOps, change.fingerprint)
          : copilotActions.fingerprint(change.mod, curOps) === change.fingerprint;
        if (token !== getActiveRunToken() || change.state !== "pending") return;
        if (!freshOk) {
          copilotActions.clearPreview();
          change.state = "stale";
          onPresenceExit?.({ immediate: true });
          setStatusFeedback?.("문서가 바뀌어 적용할 수 없습니다");
          panelExtras?.clearQueue?.();
          return;
        }
        const opsToApply = typeof options.prepare === "function" ? options.prepare(curOps) : curOps;
        onPresenceState?.("reviewing");
        if (typeof copilotActions.reviewApplyOperations === "function") {
          const verdict = await copilotActions.reviewApplyOperations(
            change.mod,
            Array.isArray(options.reviewOperations) ? options.reviewOperations : opsToApply,
          );
          if (token !== getActiveRunToken() || change.state !== "pending") return;
          if (verdict && verdict.ok === false) {
            throw new Error((verdict.issues || []).join("; ") || "적용할 수 없는 편집입니다.");
          }
        } else if (typeof copilotActions.verifyApplyOperations === "function") {
          const verdict = await copilotActions.verifyApplyOperations(change.mod, opsToApply);
          if (token !== getActiveRunToken() || change.state !== "pending") return;
          if (verdict && verdict.ok === false) {
            throw new Error((verdict.issues || []).join("; ") || "적용할 수 없는 편집입니다.");
          }
        }
        if (token !== getActiveRunToken() || change.state !== "pending") return;
        // 미리보기는 재생 동안 남겨 두고, 적용이 끝난 뒤 각 수락 경로가 정리한다.
        shouldDrain = Boolean(await applyWork(change, opsToApply, token));
      } catch (err) {
        if (token !== getActiveRunToken()) return;
        copilotActions.clearPreview();
        if (change.state === "pending") change.state = "none";
        onPresenceExit?.({ immediate: true });
        msg.error = true;
        msg.reply = String(err?.message || "코파일럿 편집을 적용하지 못했습니다.");
      } finally {
        if (token === getActiveRunToken()) {
          setRunning(false);
          renderThread({ keepScroll: !stickToBottom });
          syncComposerControls({ forcePages: true });
          if (shouldDrain && !msg.error) panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
          else if (msg.error) panelExtras?.clearQueue?.();
        }
      }
    }

    async function accept(msg, { below = false } = {}) {
      await runVerifiedReview(msg, async (change, opsToApply, token) => {
        onPresenceState?.("editing");
        const applyOpts = typeof isInstantApply === "function"
          ? { preReviewed: true, instantApply: Boolean(isInstantApply()) }
          : { preReviewed: true };
        const appliedRes = await copilotActions.applyOperationsAnimated(change.mod, "edit", opsToApply, msg.id, applyOpts);
        copilotActions.clearPreview();
        if (token !== getActiveRunToken()) return false;
        for (const entry of change.changes?.entries || []) {
          if (entryStatus(entry) === "pending") entry.status = "accepted";
        }
        change.state = "accepted";
        msg.applied = Boolean(msg.applied || appliedRes.applied);
        msg.updatedInPlace = msg.applied;
        if (appliedRes.locations?.length) {
          msg.locations = msg.locations.length === 0 ? appliedRes.locations : [...msg.locations, ...appliedRes.locations];
        }
        if (appliedRes.interrupted) setStatusFeedback?.("코파일럿 편집을 중지했습니다");
        onPresenceExit?.({ immediate: Boolean(appliedRes.interrupted) });
        return !appliedRes.interrupted;
      }, below ? { prepare: (ops) => copilotActions.insertBelowOperations(msg.change.mod, ops) } : {});
    }

    async function acceptItem(msg, entry) {
      if (!entry?.op || entryStatus(entry) !== "pending") return;
      await runVerifiedReview(msg, async (change, _curOps, token) => {
        onPresenceState?.("editing");
        const applyOpts = typeof isInstantApply === "function"
          ? { preReviewed: true, instantApply: Boolean(isInstantApply()) }
          : { preReviewed: true };
        const appliedRes = await copilotActions.applyOperationsAnimated(change.mod, "edit", [entry.op], msg.id, applyOpts);
        copilotActions.clearPreview();
        if (token !== getActiveRunToken()) return false;
        if (!appliedRes.applied) {
          onPresenceState?.("reviewing");
          showPendingPreview(msg);
          return false;
        }
        entry.status = "accepted";
        msg.applied = true;
        if (appliedRes.locations?.length) msg.locations = [...msg.locations, ...appliedRes.locations];
        adjustRemainingDocIndices(change.changes?.entries, entry, change.changes?.omittedOps);
        const restOps = pendingOperations(change);
        if (restOps.length === 0) {
          change.state = "accepted";
          msg.updatedInPlace = msg.applied;
          onPresenceExit?.({ immediate: Boolean(appliedRes.interrupted) });
          return !appliedRes.interrupted;
        }
        change.operations = restOps;
        change.insertBelow = canInsertBelow(change.mod, restOps);
        change.fingerprint = copilotActions.fingerprint(change.mod, restOps);
        onPresenceState?.("reviewing");
        showPendingPreview(msg);
        return false;
      }, { prepare: () => [entry.op], reviewOperations: [entry.op] });
    }

    function rejectItem(msg, entry) {
      const change = msg?.change;
      if (!change || change.state !== "pending" || isBusy() || !entry || entryStatus(entry) !== "pending") return;
      entry.status = "rejected";
      const restOps = pendingOperations(change);
      if (restOps.length === 0) {
        copilotActions.clearPreview();
        const anyAccepted = (change.changes?.entries || []).some((e) => e.status === "accepted");
        change.state = anyAccepted ? "accepted" : "rejected";
        msg.updatedInPlace = anyAccepted && Boolean(msg.applied);
        onPresenceExit?.();
        renderThread({ keepScroll: true });
        syncComposerControls();
        panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
        return;
      }
      change.operations = restOps;
      change.insertBelow = canInsertBelow(change.mod, restOps);
      change.fingerprint = copilotActions.fingerprint(change.mod, restOps);
      showPendingPreview(msg);
      renderThread({ keepScroll: true });
      syncComposerControls();
    }

    function reject(msg) {
      if (msg?.change?.state !== "pending" || isBusy()) return;
      for (const entry of msg.change.changes?.entries || []) {
        if (entryStatus(entry) === "pending") entry.status = "rejected";
      }
      const anyAccepted = (msg.change.changes?.entries || []).some((e) => e.status === "accepted");
      msg.change.state = anyAccepted ? "accepted" : "rejected";
      msg.updatedInPlace = anyAccepted && Boolean(msg.applied);
      copilotActions.clearPreview();
      onPresenceExit?.();
      renderThread();
      panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
    }

    function keep(msg) {
      if (msg?.change?.state !== "draft" || isBusy()) return;
      msg.change.state = "kept";
      onPresenceExit?.();
      renderThread();
    }

    async function discard(msg) {
      if (msg?.change?.state !== "draft" || isBusy()) return;
      if (!(await copilotActions.undoLastTurn(msg.id))) {
        setStatusFeedback?.("문서가 바뀌어 초안을 되돌릴 수 없습니다");
        renderThread();
        return;
      }
      msg.undone = true;
      msg.change.state = "discarded";
      onPresenceExit?.({ immediate: true });
      renderThread();
      syncComposerControls?.({ forcePages: true });
    }

    return {
      showPendingPreview,
      syncOverlayState,
      itemHandlersFor,
      reviewHandlers: {
        accept,
        "insert-below": (msg) => accept(msg, { below: true }),
        reject,
        keep,
        discard,
      },
    };
  }

  host.__CONSORSOFFICE_COPILOT_EDIT_MODE__ = Object.freeze({
    REVIEW,
    DRAFT,
    INSERT_BELOW_KIND,
    REVIEW_ACTIONS,
    DISCARDED_LABEL,
    discardedLabel,
    pendingEntries,
    pendingCount,
    pendingOperations,
    adjustRemainingDocIndices,
    createChangeReviewController,
    classifyEditMode,
    canInsertBelow,
    reviewActions,
    settle,
    isDiscarded,
    toInsertBelowOperations,
    applyInserts,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
