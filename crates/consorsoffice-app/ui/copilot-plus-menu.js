// ConsorsOffice 코파일럿 `+` 메뉴 구성기(예시 질문·참조 파일 첨부·MCP 설정) (PD-572).

(function (host) {
  "use strict";

  function buildPlusMenu({ document, menu, examples, icons, onExample, onAttach, onMcp }) {
    if (!document || !menu) return;
    const mkItem = (label, iconName, onClick, dataset) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eo-copilot-popup-item";
      btn.setAttribute("role", "menuitem");
      if (dataset) Object.assign(btn.dataset, dataset);
      const icon = document.createElement("span");
      icon.className = "eo-copilot-popup-icon";
      icon.setAttribute("aria-hidden", "true");
      icons?.setIcon?.(document, icon, iconName);
      const text = document.createElement("span");
      text.textContent = label;
      btn.appendChild(icon);
      btn.appendChild(text);
      btn.addEventListener("click", onClick);
      return btn;
    };

    const items = (Array.isArray(examples) ? examples : []).map((ex) => mkItem(ex.label, "message-square", () => onExample?.(ex), { plusAction: "example" }));
    if (items.length > 0) items.push(document.createElement("hr"));
    items.push(mkItem("파일 첨부…", "file-plus", () => onAttach?.(), { plusAction: "attach" }));
    items.push(mkItem("외부 AI 앱 연동 (MCP)", "link", () => onMcp?.(), { plusAction: "mcp" }));
    menu.replaceChildren(...items);
  }

  host.__CONSORSOFFICE_COPILOT_PLUS_MENU__ = Object.freeze({ buildPlusMenu });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
