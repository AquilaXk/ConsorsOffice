(function (host) {
  "use strict";

  // Clean-room Korean WordprocessingML / Pages template gallery + `.dotx` / `.template` opener + "나의 템플릿"
  // integration (`PD-426` · `PD-453` · `PD-477`).
  const TEMPLATES = Object.freeze([
    {
      id: "blank",
      name: "빈 문서",
      category: "기본",
      blocks: [{ tag: "p", text: "" }],
    },
    {
      id: "report",
      name: "업무 보고서",
      category: "보고",
      blocks: [
        { tag: "h1", text: "업무 추진 보고서" },
        { tag: "p", text: "작성일: 2026-12-02  |  작성자: 홍길동  |  부서: 기획팀" },
        { tag: "h2", text: "1. 추진 배경" },
        { tag: "p", text: "핵심 배경과 목표를 간략히 정리합니다." },
        { tag: "h2", text: "2. 주요 현황" },
        {
          tag: "table",
          rows: [
            ["항목", "계획", "실적", "비고"],
            ["1단계", "100%", "100%", "완료"],
            ["2단계", "100%", "85%", "진행 중"],
          ],
        },
        { tag: "h2", text: "3. 향후 계획" },
        { tag: "p", text: "세부 일정 및 담당자 배정 내용을 기록합니다." },
      ],
    },
    {
      id: "minutes",
      name: "회의록",
      category: "회의",
      blocks: [
        { tag: "h1", text: "회의록" },
        {
          tag: "table",
          rows: [
            ["일시", "2026-12-02 10:00", "장소", "대회의실"],
            ["참석자", "김철수, 이영희, 박민수", "작성자", "홍길동"],
          ],
        },
        { tag: "h2", text: "안건 및 논의 내용" },
        { tag: "p", text: "1) 주요 안건 요약" },
        { tag: "h2", text: "결정 사항 및 후속 조치" },
        { tag: "p", text: "- 담당자 / 기한 / 실행 항목" },
      ],
    },
    {
      id: "resume",
      name: "이력서",
      category: "인사",
      blocks: [
        { tag: "h1", text: "이 력 서" },
        {
          tag: "table",
          rows: [
            ["성명", "홍길동", "연락처", "010-0000-0000"],
            ["이메일", "name@example.com", "지원 분야", "소프트웨어 개발"],
          ],
        },
        { tag: "h2", text: "경력 사항" },
        { tag: "p", text: "2023.03 ~ 현재 | OO기업 | 주요 프로젝트 수행" },
        { tag: "h2", text: "학력 및 자격" },
        { tag: "p", text: "OO대학교 컴퓨터공학과 졸업" },
      ],
    },
    {
      id: "proposal",
      name: "기안문",
      category: "공문",
      blocks: [
        { tag: "h1", text: "기 안 문" },
        {
          tag: "table",
          rows: [
            ["문서번호", "기획-2026-001", "시행일자", "2026-12-02"],
            ["수신", "내부 결재", "제목", "업무 시스템 도입 검토(안)"],
          ],
        },
        { tag: "h2", text: "1. 목적" },
        { tag: "p", text: "기안 목적 및 필요성을 기재합니다." },
        { tag: "h2", text: "2. 세부 내용" },
        { tag: "p", text: "추진 내용, 예산 및 기대 효과를 정리합니다." },
      ],
    },
  ]);

  const USER_PREFIX = "user:";
  let bound = false;
  let selectedId = "report";
  let activeEnv = null;
  let userItems = [];

  function base64ToBytes(b64) {
    const raw = typeof host.atob === "function" ? host.atob(String(b64 || "")) : Buffer.from(String(b64 || ""), "base64").toString("binary");
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }

  function buildTemplateNodes(doc, tpl) {
    const out = [];
    for (const blk of tpl.blocks) {
      if (blk.tag === "table") {
        const tbl = doc.createElement("table");
        tbl.className = "doc-inline-table";
        const tbody = doc.createElement("tbody");
        for (const r of blk.rows) {
          const tr = doc.createElement("tr");
          for (const cellText of r) {
            const td = doc.createElement("td");
            td.textContent = cellText;
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        out.push(tbl);
      } else {
        const node = doc.createElement(blk.tag);
        node.textContent = blk.text;
        out.push(node);
      }
    }
    if (out.length === 0) out.push(doc.createElement("p"));
    return out;
  }

  function applyTemplate(doc, id, env) {
    const tpl = TEMPLATES.find((t) => t.id === id) || TEMPLATES[0];
    const editor = doc.getElementById("doc-editor");
    if (!editor || !tpl) return false;
    const preserved = Array.from(editor.children || []).filter((el) => {
      const tag = String(el.tagName || "").toUpperCase();
      return tag === "FOOTER" || el.id === "hwp-manuscript-preview" || Boolean(el.dataset && (el.dataset.eoHf !== undefined || el.dataset.eoNotes !== undefined || el.dataset.eoComments !== undefined));
    });
    const run = () => {
      const nodes = buildTemplateNodes(doc, tpl);
      editor.replaceChildren(...nodes, ...preserved);
      host.__CONSORSOFFICE_DOC_STYLES__?.applyTemplateStyles?.(doc);
      return { changed: true };
    };
    if (typeof env?.runs?.withUndo === "function") env.runs.withUndo(run);
    else run();
    host.__CONSORSOFFICE_OFFICE_PASSWORD__?.clearForModule?.("DOC");
    const fb = doc.getElementById("status-command-feedback");
    if (fb) fb.textContent = "서식 파일 적용: " + tpl.name;
    return true;
  }

  async function abandonTrackedOpen() {
    const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
    if (bridge?.isAvailable?.() && typeof bridge.windowCommand === "function") {
      try {
        await bridge.windowCommand("abandonTrackedOpen", { keepRecent: true });
      } catch {
        // Ignore bridge errors after document open.
      }
    }
  }

  async function applyUserTemplate(doc, rawId) {
    const store = host.__CONSORSOFFICE_USER_TEMPLATE_STORE__;
    const api = host.__CONSORSOFFICE_WORKSPACE_API__;
    const fb = doc.getElementById("status-command-feedback");
    if (!store || !api?.openDocumentFromBytes) {
      if (fb) fb.textContent = "나의 템플릿을 열 수 없습니다.";
      return false;
    }
    try {
      const payload = await store.read(rawId);
      const bytes = base64ToBytes(payload.base64);
      const opened = await api.openDocumentFromBytes(payload.fileName || (payload.name + "." + payload.format), bytes);
      if (opened?.ok !== true) return false;
      await abandonTrackedOpen();
      if (fb) fb.textContent = "나의 템플릿 적용: " + payload.name;
      return true;
    } catch (err) {
      if (fb) fb.textContent = err?.message || "나의 템플릿을 열지 못했습니다.";
      return false;
    }
  }

  function syncDeleteButton(doc) {
    const delBtn = doc.getElementById("btn-doc-template-delete");
    if (!delBtn) return;
    const isUser = typeof selectedId === "string" && selectedId.startsWith(USER_PREFIX);
    delBtn.hidden = !isUser;
    delBtn.disabled = !isUser;
  }

  function appendCard(doc, list, item) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "doc-template-card" + (selectedId === item.key ? " selected" : "");
    btn.dataset.templateId = item.key;
    btn.setAttribute("aria-pressed", selectedId === item.key ? "true" : "false");
    const title = doc.createElement("span");
    title.className = "doc-template-name";
    title.textContent = item.name;
    const cat = doc.createElement("span");
    cat.className = "doc-template-cat";
    cat.textContent = item.category;
    btn.appendChild(title);
    btn.appendChild(cat);
    btn.addEventListener("click", () => {
      selectedId = item.key;
      renderList(doc);
    });
    btn.addEventListener("dblclick", () => {
      selectedId = item.key;
      void confirmDialog(doc);
    });
    list.appendChild(btn);
  }

  function renderList(doc) {
    const list = doc.getElementById("doc-template-list");
    if (!list) return;
    list.replaceChildren();
    if (userItems.length > 0) {
      const heading = doc.createElement("div");
      heading.className = "dialog-section-label";
      heading.textContent = "나의 템플릿";
      list.appendChild(heading);
      for (const item of userItems) {
        appendCard(doc, list, {
          key: USER_PREFIX + item.id,
          name: item.name,
          category: item.format === "dotx" ? "나의 템플릿 (.dotx)" : "나의 템플릿",
        });
      }
      const builtInHeading = doc.createElement("div");
      builtInHeading.className = "dialog-section-label";
      builtInHeading.textContent = "기본 서식";
      list.appendChild(builtInHeading);
    }
    for (const tpl of TEMPLATES) {
      appendCard(doc, list, { key: tpl.id, name: tpl.name, category: tpl.category });
    }
    syncDeleteButton(doc);
  }

  async function refreshUserTemplates(doc) {
    const store = host.__CONSORSOFFICE_USER_TEMPLATE_STORE__;
    if (!store?.list) {
      userItems = [];
      return;
    }
    try {
      const items = await store.list();
      userItems = Array.isArray(items) ? items : [];
    } catch {
      userItems = [];
    }
    if (selectedId.startsWith(USER_PREFIX) && !userItems.some((u) => USER_PREFIX + u.id === selectedId)) {
      selectedId = "report";
    }
    renderList(doc);
  }

  async function confirmDialog(doc) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    if (selectedId.startsWith(USER_PREFIX)) {
      kit.closeDialog("doc-template-dialog");
      await applyUserTemplate(doc, selectedId.slice(USER_PREFIX.length));
      return;
    }
    applyTemplate(doc, selectedId, activeEnv);
    kit.closeDialog("doc-template-dialog");
  }

  function bindDialog(doc) {
    if (bound) return;
    bound = true;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    doc.getElementById("btn-doc-template-ok")?.addEventListener("click", () => {
      void confirmDialog(doc);
    });
    doc.getElementById("btn-doc-template-delete")?.addEventListener("click", async () => {
      if (!selectedId.startsWith(USER_PREFIX)) return;
      const store = host.__CONSORSOFFICE_USER_TEMPLATE_STORE__;
      if (!store?.remove) return;
      const rawId = selectedId.slice(USER_PREFIX.length);
      try {
        await store.remove(rawId);
        selectedId = "report";
        await refreshUserTemplates(doc);
        const fb = doc.getElementById("status-command-feedback");
        if (fb) fb.textContent = "나의 템플릿을 삭제했습니다.";
      } catch (err) {
        const fb = doc.getElementById("status-command-feedback");
        if (fb) fb.textContent = err?.message || "나의 템플릿을 삭제하지 못했습니다.";
      }
    });
    doc.getElementById("btn-doc-template-dotx")?.addEventListener("click", () => {
      doc.getElementById("doc-template-file-input")?.click?.();
    });
    doc.getElementById("doc-template-file-input")?.addEventListener("change", async (ev) => {
      const file = ev.target?.files?.[0];
      if (!file) return;
      ev.target.value = "";
      kit.closeDialog("doc-template-dialog");
      const maxBytes = host.__CONSORSOFFICE_FILE_OPEN_UTILS__?.MAX_FILE_BYTES || (64 * 1024 * 1024);
      if (typeof file.size === "number" && (!Number.isFinite(file.size) || file.size < 0 || file.size > maxBytes)) {
        const fb = doc.getElementById("status-command-feedback");
        if (fb) fb.textContent = "서식 파일 크기가 " + (maxBytes / 1048576) + " MiB 한도를 초과했습니다.";
        return;
      }
      const api = host.__CONSORSOFFICE_WORKSPACE_API__;
      if (api?.openDocumentFromBytes) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const opened = await api.openDocumentFromBytes(file.name, bytes);
          if (opened?.ok === true) await abandonTrackedOpen();
        } catch {
          const fb = doc.getElementById("status-command-feedback");
          if (fb) fb.textContent = "서식 파일을 읽지 못했습니다.";
        }
      }
    });
    doc.getElementById("doc-template-dialog")?.querySelectorAll("[data-dialog-close]")?.forEach((b) =>
      b.addEventListener("click", () => kit.closeDialog("doc-template-dialog"))
    );
  }

  function openDialog(env) {
    const doc = env?.document;
    if (!doc) return false;
    activeEnv = env;
    bindDialog(doc);
    const title = doc.getElementById("doc-template-title");
    if (title) {
      title.textContent = env?.editor?.dataset?.eoDocFlavor === "pages" ? "템플릿 선택 화면" : "서식 파일로 새로 만들기";
    }
    renderList(doc);
    void refreshUserTemplates(doc);
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    kit.openDialog("doc-template-dialog");
    doc.getElementById("btn-doc-template-ok")?.focus?.();
    return true;
  }

  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register?.("doc-template-new", openDialog);
  host.__CONSORSOFFICE_DOC_TEMPLATES__ = { TEMPLATES, openDialog, applyTemplate, refreshUserTemplates };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
