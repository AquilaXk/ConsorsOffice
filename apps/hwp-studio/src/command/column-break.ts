// ConsorsOffice: 쪽 > 다단 설정 나누기 (Ctrl+Alt+Enter, PD-459). The official command starts a new column definition at the caret that is
// independent of the one before it (help page 다단 설정 나누기, no dialog). The engine call is the local rhwp patch `insertColumnDefBreak`
// (the paragraph that follows the caret starts with a new column definition of the shape in use; the paragraph header carries the
// multi-column break bit of the HWP format). Not in a table, a header, a footer or a footnote (a caret space of its own). Where a
// break or a definition already stands the official command inserts an empty paragraph; `insertColumnDefBreakAt` does that.
import { showToast } from '@/ui/toast';
import type { CommandDef } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import { requireWasmDoc } from '../core/wasm-boundary.ts';
import { insertColumnDefBreakAt, type ColumnDefBreakEngine } from './column-break-model.ts';

export const COLUMN_DEF_BREAK_COMMAND_ID = 'page:column-def-break';

const engineOf = (wasm: WasmBridge): ColumnDefBreakEngine =>
  requireWasmDoc(wasm, ['insertColumnDefBreak', 'getParagraphLength', 'splitParagraph'], 'page:column-def-break');

export const columnDefBreakCommand: CommandDef = {
  id: COLUMN_DEF_BREAK_COMMAND_ID,
  label: '다단 설정 나누기',
  canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.inTable,
  execute(services) {
    const ih = services.getInputHandler();
    if (!ih) return;
    if (ih.isInSeparateCaretSpace()) {
      showToast({ message: '머리말·꼬리말·각주 안에는 다단 설정 나누기를 넣을 수 없습니다.' });
      return;
    }
    const pos = ih.getPosition();
    try {
      ih.executeOperation({
        kind: 'snapshot',
        operationType: 'insertColumnDefBreak',
        operation: (wasm) => {
          const result = insertColumnDefBreakAt(engineOf(wasm), pos.sectionIndex, pos.paragraphIndex, pos.charOffset);
          return { sectionIndex: pos.sectionIndex, paragraphIndex: result.para, charOffset: result.charOffset };
        },
        meta: { actionId: COLUMN_DEF_BREAK_COMMAND_ID, domain: 'page', refresh: 'full', dirtyScope: 'document' },
      });
    } catch (err) {
      console.warn('[page:column-def-break] 다단 설정 나누기 실패:', err);
      showToast({ message: '이미 나누기나 구역·단 정의가 있는 자리에는 다단 설정 나누기를 넣을 수 없습니다.' });
    }
  },
};
