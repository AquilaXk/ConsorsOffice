// ConsorsOffice: 쪽 ▸ 다단 설정 (PD-477).
// Upstream rhwp-studio's `page:col-1/2/3/left/right` and `page:col-settings` call `getColumnDef(sectionIdx)` /
// `setColumnDef(sectionIdx, ...)` which always target the first ColumnDef in the section. When a section contains
// multiple column definitions created via `쪽 ▸ 다단 설정 나누기` (PD-459), this override routes them through the
// local rhwp patch `getColumnDefAt(sectionIdx, paraIdx)` / `setColumnDefAt(sectionIdx, paraIdx, ...)` so only the
// column definition active at the caret paragraph is read and modified.
// Reuse (구현 원칙 3단계): (1) no external library; (2) reuses rhwp-studio's ModalDialog, applyThroughRouter, i18n keys,
// and DocumentCore::find_column_def_for_paragraph lookup rules; (3) adds caret-scoped dialog & command overrides only.
import { ModalDialog } from '@/ui/dialog';
import { applyThroughRouter } from '@/ui/dialog-apply';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { EventBus } from '@/core/event-bus';
import type { CommandDef, CommandServices } from '@/command/types';
import { t } from '@/i18n/index.ts';

const HWPUNIT_PER_MM = 7200 / 25.4;
const DEFAULT_SPACING_HU = 2268; // 8 mm
const LABEL_MIN_W = '80px';

interface ColumnDefAtEngine {
  getColumnDefAt?(sectionIdx: number, paraIdx: number): string;
  setColumnDefAt?(
    sectionIdx: number,
    paraIdx: number,
    columnCount: number,
    columnType: number,
    sameWidth: number,
    spacingHu: number,
  ): string;
}

interface ParsedColumnDef {
  columnCount: number;
  columnType: number;
  sameWidth: boolean;
  spacing: number;
  defPara?: number | null;
}

function hwpunitToMm(hu: number): number {
  return Math.round((hu / HWPUNIT_PER_MM) * 10) / 10;
}

function mmToHwpunit(mm: number): number {
  return Math.round(mm * HWPUNIT_PER_MM);
}

function engineOf(wasm: WasmBridge): ColumnDefAtEngine | null {
  return (wasm as unknown as { doc: ColumnDefAtEngine | null }).doc;
}

export function readCaretColumnDef(wasm: WasmBridge, sectionIdx: number, paraIdx: number): ParsedColumnDef {
  const doc = engineOf(wasm);
  if (doc && typeof doc.getColumnDefAt === 'function') {
    return JSON.parse(doc.getColumnDefAt(sectionIdx, paraIdx)) as ParsedColumnDef;
  }
  return wasm.getColumnDef(sectionIdx);
}

export function writeCaretColumnDef(
  wasm: WasmBridge,
  sectionIdx: number,
  paraIdx: number,
  columnCount: number,
  columnType: number,
  sameWidth: number,
  spacingHu: number,
): void {
  const doc = engineOf(wasm);
  if (doc && typeof doc.setColumnDefAt === 'function') {
    doc.setColumnDefAt(sectionIdx, paraIdx, columnCount, columnType, sameWidth, spacingHu);
    return;
  }
  wasm.setColumnDef(sectionIdx, columnCount, columnType, sameWidth, spacingHu);
}

export class CaretColumnSettingsDialog extends ModalDialog {
  private wasm: WasmBridge;
  private eventBus: EventBus;
  private sectionIdx: number;
  private paraIdx: number;
  private services?: CommandServices;

  private countInput!: HTMLInputElement;
  private typeSelect!: HTMLSelectElement;
  private sameWidthCheck!: HTMLInputElement;
  private spacingInput!: HTMLInputElement;

  constructor(
    wasm: WasmBridge,
    eventBus: EventBus,
    sectionIdx: number,
    paraIdx: number,
    services?: CommandServices,
  ) {
    super(t('dialog.columnSettings.mmToHwpunit.title'), 360);
    this.wasm = wasm;
    this.eventBus = eventBus;
    this.sectionIdx = sectionIdx;
    this.paraIdx = paraIdx;
    this.services = services;
  }

  override show(): void {
    super.show();
    this.populateFields();
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    const addRow = (label: string): HTMLElement => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;margin-bottom:10px;gap:8px;';
      const lbl = document.createElement('label');
      lbl.textContent = label;
      lbl.style.cssText = `min-width:${LABEL_MIN_W};font-size:13px;`;
      row.appendChild(lbl);
      body.appendChild(row);
      return row;
    };

    const countRow = addRow(t('dialog.columnSettings.addRow.label'));
    this.countInput = document.createElement('input');
    this.countInput.type = 'number';
    this.countInput.min = '1';
    this.countInput.max = '8';
    this.countInput.style.cssText = 'width:60px;padding:4px 6px;font-size:13px;';
    countRow.appendChild(this.countInput);

    const typeRow = addRow(t('dialog.columnSettings.addRow.label.x2ec5ae'));
    this.typeSelect = document.createElement('select');
    this.typeSelect.style.cssText = 'width:120px;padding:4px;font-size:13px;';
    for (const [val, text] of [
      ['0', t('dialog.columnSettings.createBody.label')],
      ['1', t('dialog.columnSettings.createBody.label.x88b36c')],
      ['2', t('dialog.columnSettings.createBody.label.xb86927')],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      this.typeSelect.appendChild(opt);
    }
    typeRow.appendChild(this.typeSelect);

    const sameRow = addRow(t('dialog.columnSettings.addRow.label.x1ce391'));
    this.sameWidthCheck = document.createElement('input');
    this.sameWidthCheck.type = 'checkbox';
    sameRow.appendChild(this.sameWidthCheck);

    const spacingRow = addRow(t('dialog.columnSettings.addRow.label.x35c51a'));
    this.spacingInput = document.createElement('input');
    this.spacingInput.type = 'number';
    this.spacingInput.min = '0';
    this.spacingInput.step = '0.5';
    this.spacingInput.style.cssText = 'width:80px;padding:4px 6px;font-size:13px;';
    spacingRow.appendChild(this.spacingInput);

    return body;
  }

  private populateFields(): void {
    try {
      const def = readCaretColumnDef(this.wasm, this.sectionIdx, this.paraIdx);
      this.countInput.value = String(Math.max(def.columnCount, 1));
      this.typeSelect.value = String(def.columnType);
      this.sameWidthCheck.checked = def.sameWidth;
      this.spacingInput.value = String(hwpunitToMm(def.spacing));
    } catch {
      this.countInput.value = '1';
      this.typeSelect.value = '0';
      this.sameWidthCheck.checked = true;
      this.spacingInput.value = '8';
    }
  }

  protected onConfirm(): boolean {
    const count = Math.max(1, Math.min(8, parseInt(this.countInput.value, 10) || 1));
    const type = Math.max(0, Math.min(2, parseInt(this.typeSelect.value, 10) || 0));
    const sameWidth = this.sameWidthCheck.checked ? 1 : 0;
    const spacingHu = Math.max(0, Math.min(32767, mmToHwpunit(parseFloat(this.spacingInput.value) || 0)));
    const apply = () => writeCaretColumnDef(
      this.wasm,
      this.sectionIdx,
      this.paraIdx,
      count,
      type,
      sameWidth,
      spacingHu,
    );
    return applyThroughRouter({
      services: this.services,
      label: 'CaretColumnSettingsDialog',
      operationType: 'columnSettings',
      operation: (ih) => {
        apply();
        return ih.getCursorPosition();
      },
      fallback: () => {
        apply();
        this.eventBus.emit('document-changed');
      },
    });
  }
}

function makePresetCommand(id: string, label: string, cols: number, sameWidth: number): CommandDef {
  return {
    id,
    label,
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getPosition();
      try {
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'setColumnDef',
          operation: (wasm) => {
            writeCaretColumnDef(wasm, pos.sectionIndex, pos.paragraphIndex, cols, 0, sameWidth, DEFAULT_SPACING_HU);
            return pos;
          },
          meta: { actionId: id, domain: 'page', refresh: 'full', dirtyScope: 'document' },
        });
      } catch (err) {
        console.warn(`[${id}] 다단 설정 실패:`, err);
      }
    },
  };
}

export const columnSettingsCommands: CommandDef[] = [
  makePresetCommand('page:col-1', t('command.page.col1.registryLabel'), 1, 1),
  makePresetCommand('page:col-2', t('command.page.col2.registryLabel'), 2, 1),
  makePresetCommand('page:col-3', t('command.page.col3.registryLabel'), 3, 1),
  makePresetCommand('page:col-left', t('command.page.colLeft.registryLabel'), 2, 0),
  makePresetCommand('page:col-right', t('command.page.colRight.registryLabel'), 2, 0),
  {
    id: 'page:col-settings',
    opensDialog: true,
    label: t('command.page.colSettings.label'),
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getPosition();
      const dlg = new CaretColumnSettingsDialog(
        services.wasm,
        services.eventBus,
        pos.sectionIndex,
        pos.paragraphIndex,
        services,
      );
      dlg.show();
    },
  },
];
