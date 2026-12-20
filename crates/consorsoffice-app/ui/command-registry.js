// 명령 레지스트리(PD-506): 리본 단추·메뉴·포인터·시험이 같은 명령 ID를 실행하고 찾게 한다.
// 리본 단추는 대상 DOM을 대리 클릭하지 않고 여기 등록된 실행 함수를 부르며, 포인터는 같은 ID로 바인딩된
// 보이는 요소를 찾는다. 아직 옮기지 않은 리본 명령은 기존 선택자 대상(`data-eo-ribbon-target`)을 그대로 쓴다.
(function (host) {
  "use strict";

  const handlers = new Map();
  const listeners = new Set();

  const commandId = (id) => String(id || "").trim();

  function register(id, run, meta) {
    const key = commandId(id);
    if (!key) throw new Error("command id is required");
    if (typeof run !== "function") throw new Error("command handler is required: " + key);
    handlers.set(key, { id: key, run, meta: Object.freeze({ ...(meta || {}) }) });
    for (const listener of [...listeners]) {
      try {
        listener(key);
      } catch {
        // A listener must not stop a command from registering.
      }
    }
    return key;
  }

  function has(id) {
    return handlers.has(commandId(id));
  }

  function get(id) {
    return handlers.get(commandId(id)) || null;
  }

  function run(id, arg) {
    const key = commandId(id);
    const entry = handlers.get(key);
    if (!entry) throw new Error("unknown command: " + key);
    return entry.run(arg);
  }

  /** 실행했으면 true, 등록되지 않은 명령이면 false. */
  function tryRun(id, arg) {
    if (!has(id)) return false;
    run(id, arg);
    return true;
  }

  function ids() {
    return [...handlers.keys()];
  }

  function visibleIn(el, key) {
    if (el.dataset?.eoCommand !== key) return false;
    if (el.hidden || el.closest?.("[hidden]")) return false;
    const rect = el.getBoundingClientRect?.();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  }

  /** 이 명령 ID에 바인딩된 보이는 요소. 리본 탭 본문 단추를 먼저 보고, 없으면 메뉴 항목을 본다. */
  function elementFor(id, root) {
    const key = commandId(id);
    const scope = root || host.document;
    if (!scope?.querySelectorAll) return null;
    const body = scope.getElementById?.("eo-ribbon-tab-body");
    if (body && !body.hidden) {
      const ribbon = [...body.querySelectorAll("[data-eo-command]")].find((el) => visibleIn(el, key));
      if (ribbon) return ribbon;
    }
    for (const el of scope.querySelectorAll("[data-eo-command]")) {
      if (visibleIn(el, key)) return el;
    }
    return null;
  }

  function onChange(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  host.__CONSORSOFFICE_COMMAND_REGISTRY__ = Object.freeze({ register, has, get, run, tryRun, ids, elementFor, onChange });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
