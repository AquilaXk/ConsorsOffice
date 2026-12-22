(function (host) {
  "use strict";

  // Document window commands in 보기 (PD-561): 새 창 opens a second window on the same document,
  // 모두 정렬 tiles the open document windows and 나란히 보기 gives each one a column. The shell
  // owns the window layout; the page only asks for it and reports the result in the status line.
  const COMMANDS = Object.freeze({
    "view-new-window": "new-window",
    "view-arrange-all": "arrange-all",
    "view-side-by-side": "side-by-side",
  });

  function createDocWindowActions(deps) {
    const { windowBridge, getActiveModule } = deps;
    const feedback = (text) => {
      if (typeof deps.setStatusFeedback === "function") deps.setStatusFeedback(text);
    };

    async function openNewWindow() {
      if (getActiveModule() !== "DOC") return;
      if (!windowBridge?.canSpawnWindows?.()) {
        feedback("새 창은 데스크톱 앱에서 열 수 있습니다");
        return;
      }
      let opened = false;
      try {
        opened = await windowBridge.duplicateDocument(deps.duplicateRecord);
      } catch {
        opened = false;
      }
      if (!opened) feedback("새 창을 열지 못했습니다");
    }

    async function arrange(mode, label) {
      if (getActiveModule() !== "DOC") return;
      if (!windowBridge?.desktopAvailable?.()) {
        feedback("창 정렬은 데스크톱 앱에서 사용할 수 있습니다");
        return;
      }
      let count = 0;
      try {
        count = await windowBridge.arrangeDocumentWindows(mode);
      } catch {
        count = 0;
      }
      if (count > 0) feedback(`${count}개 문서 창을 ${label}`);
      else if (mode === "side-by-side") feedback("나란히 볼 문서 창이 2개 이상 있어야 합니다");
      else feedback("정렬할 문서 창이 없습니다");
    }

    function run(cmd) {
      const action = COMMANDS[cmd];
      if (!action) return false;
      if (action === "new-window") void openNewWindow();
      else if (action === "arrange-all") void arrange("tile", "모두 정렬했습니다");
      else void arrange("side-by-side", "나란히 배치했습니다");
      return true;
    }

    return { run };
  }

  host.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__ = createDocWindowActions;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
