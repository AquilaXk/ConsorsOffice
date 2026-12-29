// ConsorsOffice: 도구 > 스킨 설정 (PD-1114). The official dialog selects a mode (라이트·다크·시스템 설정) and a skin, previews
// the choice live and applies it on 설정. The official 색상형 mode, user-defined colour skins and the toolbox skin picture are
// not implemented by the theme system (only the three built-in skins and light/dark/system exist), so they are not shown as
// dummy controls; the parity row records the difference. Choices persist in user settings through setThemeMode/setThemeSkin.
import { ModalDialog } from '@/ui/dialog';
import { orderDialogFooterCancelFirst } from '../ui/dialog-footer';
import { getThemeMode, getThemeSkin, setThemeMode, setThemeSkin, syncThemeMenu } from '@/core/theme';
import type { ThemeMode, ThemeSkin } from '@/core/user-settings';
import type { CommandDef, CommandServices } from '@/command/types';

export const SKIN_SETTINGS_COMMAND_ID = 'tool:skin-settings';

const MODES: readonly (readonly [ThemeMode, string])[] = [
  ['light', '라이트'],
  ['dark', '다크'],
  ['system', '시스템 설정'],
];

const SKINS: readonly (readonly [ThemeSkin, string])[] = [
  ['default', '클래식'],
  ['flat', '모던'],
  ['oldschool', '올드스쿨'],
];

export class SkinSettingsDialog extends ModalDialog {
  private mode: ThemeMode;
  private skin: ThemeSkin;
  private readonly initialMode: ThemeMode;
  private readonly initialSkin: ThemeSkin;
  private confirmed = false;

  constructor(private readonly services: CommandServices) {
    super('스킨 설정', 340);
    this.initialMode = getThemeMode();
    this.initialSkin = getThemeSkin();
    this.mode = this.initialMode;
    this.skin = this.initialSkin;
    this.afterClose = () => {
      if (!this.confirmed) this.apply(this.initialMode, this.initialSkin, false);
    };
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'hwp-skin-dialog';

    const modeSection = document.createElement('div');
    modeSection.className = 'dialog-section';
    const modeTitle = document.createElement('div');
    modeTitle.className = 'dialog-section-title';
    modeTitle.textContent = '모드 선택';
    modeSection.appendChild(modeTitle);
    const modeRow = document.createElement('div');
    modeRow.className = 'dialog-row';
    const modeLabel = document.createElement('span');
    modeLabel.className = 'dialog-label';
    modeLabel.textContent = '테마';
    modeRow.appendChild(modeLabel);
    const modeGroup = document.createElement('div');
    modeGroup.className = 'dialog-radio-group';
    for (const [value, text] of MODES) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'hwp-skin-mode';
      input.value = value;
      input.checked = value === this.mode;
      input.addEventListener('change', () => {
        if (input.checked) {
          this.mode = value;
          this.apply(this.mode, this.skin, false);
        }
      });
      label.append(input, document.createTextNode(text));
      modeGroup.appendChild(label);
    }
    modeRow.appendChild(modeGroup);
    modeSection.appendChild(modeRow);
    body.appendChild(modeSection);

    const skinSection = document.createElement('div');
    skinSection.className = 'dialog-section';
    const skinTitle = document.createElement('div');
    skinTitle.className = 'dialog-section-title';
    skinTitle.textContent = '스킨';
    skinSection.appendChild(skinTitle);
    const skinRow = document.createElement('div');
    skinRow.className = 'dialog-row';
    const skinLabel = document.createElement('span');
    skinLabel.className = 'dialog-label';
    skinLabel.textContent = '모양';
    skinRow.appendChild(skinLabel);
    const skinGroup = document.createElement('div');
    skinGroup.className = 'dialog-radio-group';
    for (const [value, text] of SKINS) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'hwp-skin-choice';
      input.value = value;
      input.checked = value === this.skin;
      input.addEventListener('change', () => {
        if (input.checked) {
          this.skin = value;
          this.apply(this.mode, this.skin, false);
        }
      });
      label.append(input, document.createTextNode(text));
      skinGroup.appendChild(label);
    }
    skinRow.appendChild(skinGroup);
    skinSection.appendChild(skinRow);
    body.appendChild(skinSection);
    return body;
  }

  override show(): void {
    super.show();
    orderDialogFooterCancelFirst(this.dialog);
  }

  private apply(mode: ThemeMode, skin: ThemeSkin, notify: boolean): void {
    setThemeMode(mode);
    const effective = setThemeSkin(skin);
    syncThemeMenu(mode, skin);
    if (notify) {
      this.services.eventBus.emit('theme-changed', { mode, effective });
      this.services.eventBus.emit('document-view-changed');
    }
  }

  protected onConfirm(): void {
    this.confirmed = true;
    this.apply(this.mode, this.skin, true);
  }
}

export const skinSettingsCommand: CommandDef = {
  id: SKIN_SETTINGS_COMMAND_ID,
  opensDialog: true,
  label: '스킨 설정',
  execute(services) {
    new SkinSettingsDialog(services).show();
  },
};
