// ConsorsOffice BASE·BOARD 셸 통합 런타임 (지연 청크 `chunks/base-board.bundle.js`에 번들됨).
// `base-board-host.js` 경량 파사드가 BASE/BOARD 첫 전환 또는 `.eobase`/`.eoboard` 열기 시 적재한다.

(function (host) {
  "use strict";

  const PACKAGE_EXT = Object.freeze({ BASE: "eobase", BOARD: "eoboard" });
  const MODEL_VERSION = 1;
  // The limits match what the engine accepts (`MAX_BASE_*`, `MAX_BOARD_*` in `copilot/types.rs`); initial prompt
  // caps BASE records at 50 and provides `read_base_records` for deeper inspection.
  const COPILOT_MAX_TABLES = 64;
  const COPILOT_MAX_FIELDS = 64;
  const COPILOT_MAX_RECORDS = 50;
  const COPILOT_MAX_NODES = 256;
  const COPILOT_MAX_CONNECTORS = 1024;
  const COPILOT_MAX_TEXT = 200;

  // A table id comes from the file, so it goes into a selector escaped.
  const cssEscape = (value) =>
    typeof host.CSS?.escape === "function" ? host.CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&");

  const clipText = (v) => host.__CONSORSOFFICE_COPILOT_TEXT__.clipCodePoints(v, COPILOT_MAX_TEXT);

  function triggerBlobDownload(doc, env, base64Data, fileName) {
    try {
      const URLApi = env?.URL || host.URL;
      if (!URLApi || typeof URLApi.createObjectURL !== "function") return true;
      const bytes = host.__CONSORSOFFICE_SHEET_UTILS__.base64ToBytes(base64Data);
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      const url = URLApi.createObjectURL(blob);
      const a = doc.createElement("a");
      a.href = url;
      a.download = fileName;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      (env?.setTimeout || host.setTimeout)(() => URLApi.revokeObjectURL(url), 1500);
      return true;
    } catch {
      return false;
    }
  }

  function parseModelText(text) {
    let model;
    try {
      model = JSON.parse(String(text));
    } catch {
      throw new Error("파일의 모델을 읽을 수 없습니다.");
    }
    if (!model || typeof model !== "object" || Array.isArray(model)) {
      throw new Error("파일의 모델 형식이 올바르지 않습니다.");
    }
    return model;
  }

  function createBaseBoardRuntime(deps) {
    const runtime = deps || {};
    let baseStudio = null;
    let boardStudio = null;

    function resolveModuleFileBase(mod, fallback) {
      const raw = runtime?.getWindowBridge?.()?.getDocumentName?.(mod) || "";
      const sanitize = host.__CONSORSOFFICE_SAVE_PAYLOAD__?.sanitizeFileBaseName;
      return sanitize ? sanitize(raw, fallback) : raw || fallback;
    }

    async function deliverExport(base64Data, baseFilename, ext) {
      const fileName = baseFilename + "." + String(ext || "").toLowerCase();
      if (!base64Data) return { ok: false, cancelled: false, name: "", error: "" };
      const bridge = runtime?.desktopBridge || host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (bridge?.isAvailable?.()) {
        try {
          const res = await bridge.saveFile(base64Data, fileName, { inPlace: false, exportOnly: true });
          if (res?.status === "cancelled") return { ok: false, cancelled: true, name: "", error: "" };
          return { ok: true, cancelled: false, name: String(res?.name || fileName), error: "" };
        } catch (err) {
          return { ok: false, cancelled: false, name: "", error: err?.message || String(err) };
        }
      }
      const ok = triggerBlobDownload(runtime?.document || host.document, runtime?.env || host, base64Data, fileName);
      return { ok, cancelled: false, name: ok ? fileName : "", error: "" };
    }

    function buildBaseWindowGroup() {
      const mk = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
      };
      const mkSvgBtn = (id, icon, label, cmd) => {
        const btn = mk("button", "tb-btn");
        btn.type = "button";
        btn.id = id;
        btn.setAttribute("aria-label", label);
        const ico = mk("span", "tb-icon-svg");
        ico.setAttribute("data-icon", icon);
        ico.setAttribute("aria-hidden", "true");
        btn.appendChild(ico);
        btn.appendChild(mk("span", "tb-label", label));
        btn.addEventListener("click", () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.run?.(cmd));
        return btn;
      };
      const swBtn = mk("button", "tb-btn");
      swBtn.type = "button";
      swBtn.id = "btn-base-switch-windows";
      swBtn.setAttribute("aria-label", "창 전환");
      swBtn.setAttribute("aria-haspopup", "menu");
      swBtn.setAttribute("aria-expanded", "false");
      const swIco = mk("span", "tb-icon-svg");
      swIco.setAttribute("data-icon", "doc-window-switch");
      swIco.setAttribute("aria-hidden", "true");
      const row = mk("span", "tb-label-row");
      row.appendChild(mk("span", "tb-label", "창 전환"));
      const chev = mk("span", "eo-chevron tb-btn-chevron");
      chev.setAttribute("aria-hidden", "true");
      row.appendChild(chev);
      swBtn.appendChild(swIco);
      swBtn.appendChild(row);
      swBtn.addEventListener("click", () => host.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.openSwitchWindowsMenu?.(swBtn));
      const grp = mk("div", "tb-group base-window-group");
      grp.appendChild(mkSvgBtn("btn-base-new-window", "doc-window-new", "새 창", "view-new-window"));
      grp.appendChild(mkSvgBtn("btn-base-arrange-all", "doc-window-arrange", "모두 정렬", "view-arrange-all"));
      grp.appendChild(mkSvgBtn("btn-base-cascade", "doc-window-cascade", "계단식 배열", "view-cascade"));
      grp.appendChild(swBtn);
      return grp;
    }

    function captureBaseRemoteView(ctx, nextState) {
      const prevActiveTableId = ctx.state?.activeTableId || "";
      const prevTableViews = new Map((ctx.state?.tables || []).map((t) => [t.id, t.view]));
      const prevWrap = ctx.refs?.viewport?.querySelector?.(".base-grid-wrap") || null;
      const keptActive = nextState.tables.some((t) => t.id === prevActiveTableId);
      if (keptActive) nextState.activeTableId = prevActiveTableId;
      for (const tbl of nextState.tables) {
        const localView = prevTableViews.get(tbl.id);
        if (localView && ctx.M.VIEW_MODES.has(localView)) tbl.view = localView;
      }
      return {
        keepQuery: Boolean(keptActive && ctx.queryPanel),
        queryPanel: ctx.queryPanel,
        draftFilters: ctx.draftFilters,
        draftConjunction: ctx.draftConjunction,
        draftSorts: ctx.draftSorts,
        gridTop: prevWrap ? Number(prevWrap.scrollTop || 0) : ctx.gridMemo.top,
        gridLeft: prevWrap ? Number(prevWrap.scrollLeft || 0) : ctx.gridMemo.left,
        vpTop: ctx.refs?.viewport ? Number(ctx.refs.viewport.scrollTop || 0) : 0,
        vpLeft: ctx.refs?.viewport ? Number(ctx.refs.viewport.scrollLeft || 0) : 0,
        target: ctx.cellSel.activeTarget?.() || null,
      };
    }

    function restoreBaseRemoteView(ctx, snap) {
      if (!snap) return;
      if (ctx.refs?.viewport) {
        ctx.refs.viewport.scrollTop = snap.vpTop;
        ctx.refs.viewport.scrollLeft = snap.vpLeft;
      }
      const nextWrap = ctx.refs?.viewport?.querySelector?.(".base-grid-wrap") || null;
      if (nextWrap) {
        nextWrap.scrollTop = snap.gridTop;
        nextWrap.scrollLeft = snap.gridLeft;
        ctx.gridMemo.top = snap.gridTop;
        ctx.gridMemo.left = snap.gridLeft;
      }
      const curTbl = ctx.activeTable?.();
      if (
        snap.target?.recordId &&
        snap.target?.fieldId &&
        curTbl?.records?.some((r) => r.id === snap.target.recordId) &&
        curTbl?.fields?.some((f) => f.id === snap.target.fieldId)
      ) {
        ctx.cellSel.selectRecordField?.(snap.target.recordId, snap.target.fieldId);
      }
    }

    const { document, env, invokeIpc, desktopBridge, getActiveModule, setFeedback, recordUndo, noteActivity } = runtime;
    if (typeof host.__CONSORSOFFICE_CREATE_BASE_STUDIO__ === "function") {
      baseStudio = host.__CONSORSOFFICE_CREATE_BASE_STUDIO__({
        document,
        rootEl: document?.getElementById?.("pane-base") || null,
        invokeIpc,
        deliverExport,
        getFileBase: () => resolveModuleFileBase("BASE", "ConsorsOffice_BASE_문서"),
        setFeedback,
        recordUndo,
        captureUndo: runtime.captureUndo,
        commitUndo: runtime.commitUndo,
        recordCellUndo: runtime.commitUndo ? (delta) => runtime.commitUndo(delta) : null,
        noteActivity,
        shellChrome: runtime.shellChrome,
        buildWindowGroup: buildBaseWindowGroup,
        captureRemoteView: captureBaseRemoteView,
        restoreRemoteView: restoreBaseRemoteView,
      });
      baseStudio.bind();
    }
    if (typeof host.__CONSORSOFFICE_CREATE_BOARD_STUDIO__ === "function") {
      boardStudio = host.__CONSORSOFFICE_CREATE_BOARD_STUDIO__({
        document,
        env: env || host,
        rootEl: document?.getElementById?.("pane-board") || null,
        getActiveModule,
        invokeIpc,
        desktopBridge,
        deliverExport,
        notify: setFeedback,
        recordUndo,
        noteActivity,
        getTitle: () => resolveModuleFileBase("BOARD", "ConsorsOffice_BOARD_문서"),
      });
    }

    function captureSnapshotFields() {
      return {
        baseState: baseStudio ? baseStudio.getState() : null,
        boardState: boardStudio ? boardStudio.getState() : null,
      };
    }

    function restoreSnapshotFields(snap, options = {}) {
      if (snap?.baseState && baseStudio) baseStudio.setState(snap.baseState, { preserveView: options?.preserveBaseView === true });
      if (snap?.boardState && boardStudio) boardStudio.replaceState(snap.boardState, options);
    }

    function applyRemoteBaseState(baseState) {
      return Boolean(baseStudio?.applyRemoteState?.(baseState)?.ok);
    }

    function applyRemoteBoardState(boardState) {
      return Boolean(boardStudio?.applyRemoteState?.(boardState)?.ok);
    }

    function applyCellUndo(record) {
      return (baseStudio || host.__CONSORSOFFICE_BASE_STUDIO__)?.applyUndoEdits?.(record?.tableId, record?.edits) || null;
    }

    function buildConversionContent(mod, title) {
      if (mod === "BASE") {
        const M = host.__CONSORSOFFICE_BASE_MODEL__;
        const st = baseStudio ? baseStudio.getState() : M.createInitialBaseState();
        return { sheets: M.toSheetsPayload(st) };
      }
      const payload = boardStudio
        ? boardStudio.toSlideDeckPdfPayload(title)
        : { aspect: "16:9", slides: [{ title: title || "보드", bullets: [], notes: "", layout: "blank", transition: "none", elements: [] }] };
      return { aspect: payload.aspect || "16:9", slides: payload.slides };
    }

    function boardPackageParts() {
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      const state = boardStudio.getState();
      const media = [];
      const pathByImage = new Map();
      const nodes = state.nodes.map((node) => {
        if (node.kind !== "image") return node;
        let mediaPath = pathByImage.get(node.imageId);
        if (!mediaPath) {
          const image = utils.getDocImage(node.imageId);
          if (!image) throw new Error("그림 데이터를 찾을 수 없어 저장하지 못했습니다: " + (node.alt || node.id));
          mediaPath = "media/img-" + (media.length + 1) + "." + (image.format === "jpg" ? "jpg" : "png");
          media.push({ path: mediaPath, base64: image.base64 });
          pathByImage.set(node.imageId, mediaPath);
        }
        const { imageId, ...rest } = node;
        return { ...rest, media: mediaPath };
      });
      return { model: { version: MODEL_VERSION, nodes, connectors: state.connectors, viewport: state.viewport }, media };
    }

    function buildPackageRequest(mod) {
      if (mod === "BASE") {
        if (!baseStudio) throw new Error("데이터베이스를 사용할 수 없습니다.");
        return { action: "encode_package", kind: "base", model: JSON.stringify(baseStudio.getState()), media: [] };
      }
      if (!boardStudio) throw new Error("보드를 사용할 수 없습니다.");
      const { model, media } = boardPackageParts();
      return { action: "encode_package", kind: "board", model: JSON.stringify(model), media };
    }

    async function savePackage(mod, deliver, fileBase) {
      let reply;
      try {
        reply = await runtime.invokeIpc("convert_document_format", JSON.stringify(buildPackageRequest(mod)));
      } catch (err) {
        return { ok: false, failure: err?.message || String(err) };
      }
      const base64 = String(reply?.convertedBase64 || "");
      if (!base64) return { ok: false, failure: "패키지 결과가 비어 있습니다" };
      const delivery = await deliver(base64, fileBase, PACKAGE_EXT[mod]);
      return { ...delivery, bytes: Number(reply.outputBytes) || 0 };
    }

    function decodeBoardModel(model, media) {
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      const paths = new Set(media.map((item) => item.path));
      const nodes = Array.isArray(model.nodes) ? model.nodes : [];
      for (const node of nodes) {
        if (node?.kind === "image" && !paths.has(node.media)) {
          throw new Error("그림 파일이 패키지에 없습니다: " + String(node.media));
        }
      }
      // The model is checked first (an image node stands in with a placeholder id); the pictures go into the store only once it is accepted.
      const checked = host.__CONSORSOFFICE_BOARD_CODEC__.normalizeBoardState(
        { ...model, nodes: nodes.map((node) => (node?.kind === "image" ? { ...node, imageId: node.media } : node)) },
        true
      );
      const idByPath = new Map(
        media.map((item) => [item.path, utils.registerDocImage(item.base64, item.mediaType === "image/jpeg" ? "jpg" : "png")])
      );
      const state = {
        ...checked,
        nodes: checked.nodes.map((node) => (node.kind === "image" ? { ...node, imageId: idByPath.get(node.imageId) } : node)),
      };
      return { fields: { boardState: { nodes: state.nodes, connectors: state.connectors, viewport: state.viewport } }, itemCount: state.nodes.length };
    }

    function decodePackage(reply) {
      const model = parseModelText(reply.model);
      if (reply.module === "BASE") {
        const hydrated = host.__CONSORSOFFICE_BASE_MODEL__.hydrateBaseState(model);
        if (!hydrated.ok) throw new Error(hydrated.error);
        return { fields: { baseState: hydrated.state }, itemCount: hydrated.state.tables.length };
      }
      return decodeBoardModel(model, Array.isArray(reply.media) ? reply.media : []);
    }

    function buildPrintPages(mod, doc, rules) {
      if (mod === "BASE") {
        if (!baseStudio) throw new Error("인쇄할 내용이 없습니다.");
        return baseStudio.buildPrintPages(doc, rules);
      }
      if (mod === "BOARD") {
        if (!boardStudio) throw new Error("인쇄할 내용이 없습니다.");
        return [boardStudio.buildPrintPage(doc, rules)];
      }
      throw new Error("현재 창에서는 인쇄를 지원하지 않습니다.");
    }

    function outlineItems(mod) {
      if (mod === "BASE" && baseStudio) {
        const st = baseStudio.getState();
        return (st.tables || []).map((t, idx) => ({
          label: idx + 1 + ". " + t.name + " (" + (t.records?.length || 0) + "건)",
          action: () => {
            const btn = runtime?.document?.querySelector(`.base-table-tab[data-table-id="${cssEscape(t.id)}"]`);
            btn?.click?.();
          },
          active: t.id === st.activeTableId,
        }));
      }
      if (mod === "BOARD" && boardStudio) {
        const st = boardStudio.getState();
        if (!st.nodes?.length) return [{ label: "1. 빈 보드 캔버스", action: () => {}, active: true }];
        return st.nodes.slice(0, 32).map((n, idx) => ({
          label: idx + 1 + ". " + String(n.text || n.title || n.alt || n.kind),
          action: () => boardStudio.selectNode(n.id),
          active: idx === 0,
        }));
      }
      return null;
    }

    function baseQuery(M, st, tableId) {
      return typeof baseStudio?.queryTable === "function" ? baseStudio.queryTable(tableId) : M.queryTableView(st, tableId);
    }

    function extractPlainText(mod) {
      if (mod === "BASE" && baseStudio) {
        const M = host.__CONSORSOFFICE_BASE_MODEL__;
        const st = baseStudio.getState();
        return (st.tables || [])
          .map((t) => {
            const q = baseQuery(M, st, t.id);
            const lines = [t.name, q.fields.map((f) => f.name).join(" ")];
            for (const r of q.rows) lines.push(q.fields.map((f) => r.displays[f.id] || "").filter(Boolean).join(" "));
            return lines.join("\n");
          })
          .join("\n");
      }
      if (mod === "BOARD" && boardStudio) {
        const st = boardStudio.getState();
        return (st.nodes || [])
          .map((n) => String(n.text || n.title || n.alt || "").trim())
          .filter(Boolean)
          .join("\n");
      }
      return "";
    }

    function readBaseRecordsTool(args) {
      if (!baseStudio) return "베이스 데이터가 열려 있지 않습니다.";
      const M = host.__CONSORSOFFICE_BASE_MODEL__;
      const st = baseStudio.getState();
      const tbl = M.getTable(st, st.activeTableId) || st.tables?.[0];
      if (!tbl) return "활성 테이블이 없습니다.";
      const q = baseQuery(M, st, tbl.id);
      const fields = q.fields.slice(0, COPILOT_MAX_FIELDS);
      const offset = Math.max(0, Number.parseInt(args?.offset, 10) || 0);
      const limit = Math.min(COPILOT_MAX_RECORDS, Math.max(1, Number.parseInt(args?.limit, 10) || 20));
      const needle = String(args?.query || "").trim().toLowerCase();
      const indexed = [];
      for (let i = 0; i < q.rows.length; i += 1) {
        const vals = fields.map((f) => clipText(q.rows[i].displays[f.id]));
        if (!needle || vals.some((v) => v.toLowerCase().includes(needle))) {
          indexed.push(`[${i}] ${vals.map((v) => v.replace(/\|/g, "/").replace(/[\r\n]+/g, " ")).join(" | ")}`);
        }
      }
      const slice = indexed.slice(offset, offset + limit);
      const header = `테이블: ${tbl.name} | 필드: ${fields.map((f) => f.name).join(", ")} | 일치 ${indexed.length}건`;
      return slice.length > 0 ? `${header}\n${slice.join("\n")}` : `${header}\n(해당 범위 레코드 없음)`;
    }

    function getCopilotSelectionLabel(mod) {
      if (mod === "BASE" && baseStudio) {
        const M = host.__CONSORSOFFICE_BASE_MODEL__;
        const st = baseStudio.getState();
        const tbl = M?.getTable?.(st, st.activeTableId) || st.tables?.[0];
        return tbl?.name || "테이블 1";
      }
      if (mod === "BOARD" && boardStudio) {
        const st = boardStudio.getState();
        const nodes = Array.isArray(st?.nodes) ? st.nodes : [];
        const connectors = Array.isArray(st?.connectors) ? st.connectors : [];
        let validConnectors = 0;
        if (connectors.length > 0 && nodes.length > 0) {
          const nodeIds = new Set();
          for (let i = 0; i < nodes.length; i += 1) nodeIds.add(String(nodes[i].id));
          for (let i = 0; i < connectors.length; i += 1) {
            const c = connectors[i];
            if (nodeIds.has(String(c?.fromId ?? "")) && nodeIds.has(String(c?.toId ?? ""))) validConnectors += 1;
          }
        }
        return `요소 ${nodes.length}개 · 연결선 ${validConnectors}개`;
      }
      return "";
    }

    function extractCopilotContext(mod) {
      if (mod === "BASE" && baseStudio) {
        const M = host.__CONSORSOFFICE_BASE_MODEL__;
        const st = baseStudio.getState();
        const tbl = M.getTable(st, st.activeTableId) || st.tables?.[0];
        const q = tbl ? baseQuery(M, st, tbl.id) : { fields: [], rows: [] };
        const fields = q.fields.slice(0, COPILOT_MAX_FIELDS);
        return {
          selection: { range: tbl?.name || "테이블 1" },
          context: {
            base: {
              tables: (st.tables || []).slice(0, COPILOT_MAX_TABLES).map((t) => clipText(t.name)),
              table: clipText(tbl?.name || "테이블 1"),
              fields: fields.map((f) => ({ name: clipText(f.name), type: String(f.type || "text") })),
              records: q.rows.slice(0, COPILOT_MAX_RECORDS).map((r) => fields.map((f) => clipText(r.displays[f.id]))),
              totalRecords: q.rows.length,
            },
          },
        };
      }
      if (mod === "BOARD" && boardStudio) {
        const rep = boardStudio.analyze?.() || { totalNodes: 0, connectorCount: 0 };
        const st = boardStudio.getState();
        return {
          selection: { range: `요소 ${rep.totalNodes}개 · 연결선 ${rep.connectorCount}개` },
          context: {
            board: {
              nodes: (st.nodes || []).slice(0, COPILOT_MAX_NODES).map((n) => ({
                id: clipText(n.id),
                kind: String(n.kind || ""),
                text: clipText(n.text || n.title || n.alt),
              })),
              connectors: (st.connectors || []).slice(0, COPILOT_MAX_CONNECTORS).map((c) => ({
                from: clipText(c.fromId),
                to: clipText(c.toId),
              })),
              totalNodes: (st.nodes || []).length,
            },
          },
        };
      }
      return null;
    }

    return {
      getBaseStudio: () => baseStudio || host.__CONSORSOFFICE_BASE_STUDIO__,
      getBoardStudio: () => boardStudio || host.__CONSORSOFFICE_BOARD_STUDIO__,
      captureSnapshotFields,
      restoreSnapshotFields,
      applyRemoteBaseState,
      applyRemoteBoardState,
      applyCellUndo,
      buildConversionContent,
      savePackage,
      decodePackage,
      buildPrintPages,
      outlineItems,
      extractPlainText,
      getCopilotSelectionLabel,
      extractCopilotContext,
      readBaseRecordsTool,
      deliverExport,
    };
  }

  if (host.__CONSORSOFFICE__?.registerModule) {
    host.__CONSORSOFFICE__.registerModule(
      "baseBoard",
      "createRuntime",
      createBaseBoardRuntime,
      "__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__"
    );
  } else {
    host.__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__ = createBaseBoardRuntime;
  }
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
