import type { CommandDef, CommandServices } from '../types';
import { PageSetupDialog } from '@/ui/page-setup-dialog';
import { AboutDialog } from '@/ui/about-dialog';
import { showUnsavedChangesDialog } from '@/ui/unsaved-changes-dialog';
import { t } from '../../i18n/index.ts';

export function flushDeferredPaginationBeforeExplicitOutput(
  services: CommandServices,
  reason = 'explicit-output',
): void {
  services.getInputHandler()?.flushDeferredPaginationIfNeeded(reason);
}

export type SaveCurrentDocumentResult = 'saved' | 'cancelled' | 'failed' | 'unsupported';

export async function saveCurrentDocument(_services: CommandServices): Promise<SaveCurrentDocumentResult> {
  return 'unsupported';
}

export async function confirmSaveBeforeReplacingDocument(
  services: CommandServices,
  options: { allowLocalSave?: boolean } = {},
): Promise<boolean> {
  const ctx = services.getContext();
  if (!ctx.hasDocument || !ctx.isDirty) return true;

  const allowLocalSave = options.allowLocalSave !== false;
  const choice = await showUnsavedChangesDialog({
    fileName: services.wasm.fileName,
    canSave: allowLocalSave,
    ...(allowLocalSave
      ? {}
      : { saveUnavailableReason: '저장은 호스트 애플리케이션이 담당합니다.' }),
  });

  if (choice === 'cancel') return false;
  if (choice === 'discard') return true;
  if (!allowLocalSave) return false;

  const result = await saveCurrentDocument(services);
  return result === 'saved';
}

export const fileCommands: CommandDef[] = [
  {
    id: 'file:page-setup',
    opensDialog: true,
    label: t('command.file.pageSetup.label'),
    icon: 'icon-page-setup',
    shortcutLabel: 'F7',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const dialog = new PageSetupDialog(services.wasm, services.eventBus, 0, services);
      dialog.show();
    },
  },
  {
    id: 'file:about',
    opensDialog: true,
    label: t('command.file.about.label'),
    icon: 'icon-help',
    execute() {
      new AboutDialog().show();
    },
  },
];
