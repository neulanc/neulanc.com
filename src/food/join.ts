import { join } from './sync';
import type { ShoppingList } from './model';
import { report, translate } from './ui';

export function initListJoin(root: HTMLElement, onJoined: (list: ShoppingList) => void) {
  const dialog = root.querySelector<HTMLDialogElement>('[data-join-dialog]')!;
  const form = root.querySelector<HTMLFormElement>('[data-join-form]')!;
  const linkField = form.querySelector<HTMLElement>('[data-join-link-field]')!;
  const inviteInput = form.elements.namedItem('invite') as HTMLInputElement;
  const device = form.elements.namedItem('device') as HTMLInputElement;
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const status = form.querySelector<HTMLElement>('[data-join-status]')!;
  const t = translate(root);
  let receivedPayload = '';

  function open(payload = '') {
    receivedPayload = payload;
    linkField.hidden = Boolean(payload);
    inviteInput.disabled = Boolean(payload);
    inviteInput.value = '';
    device.value = t('Mein Gerät', 'My device');
    report(status, '');
    if (!dialog.open) dialog.showModal();
    if (payload) device.select();
    else inviteInput.focus();
  }

  function handleInviteLink() {
    if (!location.hash.startsWith('#join=')) return;
    const payload = location.hash.slice(6);
    root.dataset.joinActive = '';
    history.replaceState(null, '', location.pathname + location.search);
    open(payload);
  }

  function pastedPayload() {
    let url: URL;
    try { url = new URL(inviteInput.value.trim()); }
    catch { throw new Error('invalid_invite'); }
    if (url.origin !== location.origin || !url.hash.startsWith('#join=')) throw new Error('invalid_invite');
    return url.hash.slice(6);
  }

  root.querySelector('[data-open-join]')!.addEventListener('click', () => open());
  window.addEventListener('hashchange', handleInviteLink);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    receivedPayload = '';
    inviteInput.value = '';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const label = device.value.trim();
    if (!label || submit.disabled) return;
    submit.disabled = true;
    report(status, t('Gerät wird verbunden …', 'Connecting device…'));
    try {
      const list = await join(receivedPayload || pastedPayload(), label);
      receivedPayload = '';
      inviteInput.value = '';
      dialog.close();
      onJoined(list);
    } catch (error) {
      const expired = error instanceof Error && ['invite_invalid_or_used', 'project_not_found'].includes(error.message);
      const invalid = error instanceof Error && error.message === 'invalid_invite';
      report(status, expired
        ? t('Die Einladung ist abgelaufen oder wurde schon verwendet. Erstelle auf dem Besitzergerät einen neuen Link.', 'This invite expired or was already used. Create a fresh link on the owner device.')
        : invalid
          ? t('Füge einen gültigen Einladungslink von dieser Website ein.', 'Paste a valid invite link from this website.')
          : t('Verbindung fehlgeschlagen. Versuch es erneut.', 'Connection failed. Try again.'), true);
    } finally {
      submit.disabled = false;
    }
  });
  handleInviteLink();
}
