// HWP memo commands: 새 메모 / 메모 내용 보기 / 메모 모양.
// The dialog and controller live under src/memo; this module only resolves the insertion range
// and registers the commands that the menu and context menu call.
import type { CommandDef, CommandServices } from '@/command/types';
import type { DocumentPosition } from '@/core/types';
import { hyperlinkRange } from '@/core/hyperlink';
import { memoRangeAtCaret } from '@/core/memo-editor';
import { showConfirm } from '@/ui/confirm-dialog';
import { showToast } from '@/ui/toast';
import { HwpMemoDialog, type MemoInsertion } from '../memo/memo-dialog.ts';
import { HwpMemoShapeDialog } from '../memo/memo-shape-dialog.ts';
import type { MemoController } from '../memo/memo-controller.ts';

function insertionAt(services: CommandServices, params?: Record<string, unknown>): MemoInsertion | null {
  const ih = services.getInputHandler();
  if (!ih || !ih.canEditHyperlink()) return null;
  try {
    const pointer = params?.position as DocumentPosition | undefined;
    const rawSelection = pointer
      ? (params?.selection as { start: DocumentPosition; end: DocumentPosition } | null | undefined) ?? null
      : (ih.hasSelection() ? ih.getSelection() : null);
    const range = hyperlinkRange(pointer ?? ih.getCursorPosition(), rawSelection);
    const { section, para } = range.target;
    const pathJson = range.target.cellPath.length > 0
      ? JSON.stringify(range.target.cellPath.map(([controlIndex, cellIndex, cellParaIndex]) =>
        ({ controlIndex, cellIndex, cellParaIndex })))
      : '';
    const length = pathJson
      ? services.wasm.getCellParagraphLengthByPath(section, para, pathJson)
      : services.wasm.getParagraphLength(section, para);
    const context = pathJson
      ? services.wasm.getTextInCellByPath(section, para, pathJson, 0, length)
      : services.wasm.getTextRange(section, para, 0, length);
    let start = range.start;
    let end = range.end;
    if (!rawSelection) {
      const word = memoRangeAtCaret(context, start);
      start = word.start;
      end = word.end;
    }
    return { target: range.target, start, end };
  } catch {
    return null;
  }
}

function memoBodyText(services: CommandServices, memoId: number): string | null {
  return services.wasm.getMemos().find((memo) => memo.id === memoId)?.text ?? null;
}

export function openMemoDialog(
  services: CommandServices,
  controller: MemoController,
  params: Record<string, unknown> = {},
  viewList = false,
): void {
  const compose = typeof params.compose === 'string' ? params.compose : undefined;
  const requestedId = typeof params.memoId === 'number'
    ? params.memoId
    : (typeof params.memoId === 'string' && /^\d+$/.test(params.memoId) ? Number(params.memoId) : null);
  if (compose === 'remove' && requestedId !== null) {
    const body = memoBodyText(services, requestedId);
    if (body === null) {
      showToast({ message: '메모를 찾지 못했습니다.' });
      return;
    }
    void showConfirm('메모 지우기', '이 메모를 지울까요?').then((ok) => {
      if (ok) controller.deleteMemo(requestedId);
    });
    return;
  }
  const insertion = compose === 'update' || compose === 'reply' || params.editOnly === true
    ? null
    : insertionAt(services, params);
  if (compose === 'insert' && !insertion) {
    showToast({ message: '메모를 넣을 수 없는 위치입니다.' });
    return;
  }
  const dialog = new HwpMemoDialog(services, controller, {
    initialId: compose === 'update' ? requestedId : (typeof params.initialId === 'number' ? params.initialId : null),
    insertion,
    viewList,
  });
  dialog.afterClose = () => {
    services.getInputHandler()?.focus();
    controller.refresh(true);
  };
  dialog.show();
}

export function createMemoCommands(getController: () => MemoController | null): CommandDef[] {

  const memoCommand: CommandDef = {
    id: 'insert:comment',
    label: '새 메모',
    icon: 'icon-comment',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode
      && !ctx.inCellSelectionMode && !ctx.inPictureObjectSelection && !ctx.inTableObjectSelection,
    execute(services, params) {
      const controller = getController();
      if (controller) openMemoDialog(services, controller, params ?? {}, false);
    },
  };

  const memoHereCommand: CommandDef = {
    id: 'insert:memo-here',
    label: '메모 넣기',
    icon: 'icon-comment',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode
      && !ctx.inCellSelectionMode && !ctx.inPictureObjectSelection && !ctx.inTableObjectSelection,
    execute(services, params) {
      const controller = getController();
      if (controller) openMemoDialog(services, controller, { ...(params ?? {}), compose: 'insert' }, false);
    },
  };

  const memoListCommand: CommandDef = {
    id: 'view:memo-list',
    label: '메모 내용 보기',
    icon: 'icon-comment',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      const controller = getController();
      if (controller) openMemoDialog(services, controller, params ?? {}, true);
    },
  };

  const memoShapeCommand: CommandDef = {
    id: 'insert:memo-shape',
    label: '메모 모양',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const dialog = new HwpMemoShapeDialog(services);
      dialog.afterClose = () => {
        services.getInputHandler()?.focus();
        getController()?.refresh(true);
      };
      dialog.show();
    },
  };

  return [memoCommand, memoHereCommand, memoListCommand, memoShapeCommand];
}
