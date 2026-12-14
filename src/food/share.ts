import QRCode from 'qrcode';
import { newWorkspace } from './model';
import { observe, read, update } from './store';
import { cancelInvite, connect, devices, disconnect, invite, revoke } from './sync';
import { button, element, report, translate } from './ui';

type ShareOptions = {
  workspaceUrl?: (listId: string) => string;
  onDisconnect?: () => void;
};

export function initListShare(root: HTMLElement, options: ShareOptions = {}) {
  const shareDialog = root.querySelector<HTMLDialogElement>('[data-share-dialog]')!;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => shareDialog.querySelector<T>(selector)!;
  const t = translate(root);
  const deviceName = $<HTMLInputElement>('[data-device-name]');
  const inviteUrl = $<HTMLInputElement>('[data-invite-url]');
  const shareStatus = $('[data-share-status]');
  const inviteButton = $<HTMLButtonElement>('[data-invite]');
  const disconnectButton = $<HTMLButtonElement>('[data-disconnect]');
  const enableWorkspace = $<HTMLButtonElement>('[data-enable-workspace]');
  const openWorkspace = shareDialog.querySelector<HTMLAnchorElement>('[data-open-workspace]');
  const syncError = t('Verbindung fehlgeschlagen. Versuch es erneut.', 'Connection failed. Try again.');
  let shareList = '';
  let invitation: Awaited<ReturnType<typeof invite>> | undefined;
  let countdown = 0;
  let shareBusy = false;

  function shareControls() {
    const state = read();
    const list = state.lists.find(item => item.id === shareList);
    const config = state.connections[shareList];
    const canInvite = list && (!config || (config.role === 'owner' && !config.disconnected));
    const hasWorkspace = Boolean(list?.mealflow);
    $('[data-workspace-settings]').hidden = !list || (!hasWorkspace && !canInvite);
    enableWorkspace.hidden = hasWorkspace || !canInvite;
    enableWorkspace.disabled = shareBusy;
    if (openWorkspace) {
      openWorkspace.hidden = !hasWorkspace;
      if (hasWorkspace && options.workspaceUrl) openWorkspace.href = options.workspaceUrl(shareList);
    }
    $('[data-device-field]').hidden = Boolean(config);
    inviteButton.hidden = !canInvite || Boolean(invitation);
    inviteButton.disabled = shareBusy;
    inviteButton.textContent = config ? t('Einladung erstellen', 'Create invite') : t('Freigabe aktivieren und einladen', 'Enable sharing and invite');
    $('[data-member-note]').hidden = config?.role !== 'member' || Boolean(config.disconnected);
    $('[data-device-panel]').hidden = config?.role !== 'owner' || Boolean(config.disconnected);
    disconnectButton.hidden = !config;
    disconnectButton.disabled = shareBusy;
    disconnectButton.textContent = config?.disconnected ? t('Als lokale Liste behalten', 'Keep as a local list')
      : config?.role === 'owner' ? t('Freigabe beenden', 'Stop sharing') : t('Geteilte Liste verlassen', 'Leave shared list');
  }

  async function loadDevices() {
    const listId = shareList;
    const config = read().connections[listId];
    if (config?.role !== 'owner' || config.disconnected) return;
    const records = await devices(config);
    if (shareList !== listId || !shareDialog.open) return;
    $('[data-devices]').replaceChildren(...records.map(device => {
      const row = element('li', { className: 'food-row' });
      row.append(element('span', { text: device.current ? `${device.label} ${t('(dieses Gerät)', '(this device)')}` : device.label }));
      if (!device.current) {
        const remove = button(t('Entfernen', 'Remove'), () => {
          if (!window.confirm(t(`Zugriff für „${device.label}“ widerrufen?`, `Revoke access for “${device.label}”?`))) return;
          remove.disabled = true;
          void revoke(config, device.id).then(loadDevices).catch(() => {
            report(shareStatus, syncError, true);
            remove.disabled = false;
          });
        });
        row.append(remove);
      }
      return row;
    }));
  }

  function closeInvite() {
    invitation = undefined;
    window.clearInterval(countdown);
    inviteUrl.value = '';
    $('[data-invite-panel]').hidden = true;
    shareControls();
  }

  function showInvite() {
    if (!invitation) return;
    inviteUrl.value = invitation.url;
    $('[data-invite-panel]').hidden = false;
    shareControls();
    const tick = () => {
      if (!invitation) return;
      const seconds = Math.max(0, Math.ceil((invitation.expiresAt * 1000 - Date.now()) / 1000));
      $('[data-countdown]').textContent = `${seconds} s`;
      if (!seconds) {
        closeInvite();
        report(shareStatus, t('Einladung abgelaufen.', 'Invite expired.'));
        void loadDevices().catch(() => {});
      }
    };
    countdown = window.setInterval(tick, 1000);
    tick();
  }

  async function createInvite() {
    if (shareBusy) return;
    shareBusy = true;
    shareControls();
    report(shareStatus, t('Einladung wird erstellt …', 'Creating invite…'));
    try {
      const config = await connect(shareList, deviceName.value.trim() || t('Mein Gerät', 'My device'));
      invitation = await invite(shareList, config);
      showInvite();
      const canvas = $<HTMLCanvasElement>('[data-qr]');
      canvas.hidden = false;
      try {
        await QRCode.toCanvas(canvas, invitation?.url ?? inviteUrl.value, { width: 220, margin: 3 });
      } catch {
        canvas.hidden = true;
      }
      report(shareStatus, '');
      void loadDevices().catch(() => {});
    } catch {
      report(shareStatus, syncError, true);
    } finally {
      shareBusy = false;
      shareControls();
    }
  }

  function openShare(listId: string) {
    const list = read().lists.find(item => item.id === listId);
    if (!list || shareBusy) return;
    if (shareList !== list.id) {
      closeInvite();
      shareList = list.id;
    }
    $('[data-share-list]').textContent = list.name;
    $('[data-devices]').replaceChildren();
    report(shareStatus, '');
    shareControls();
    if (!shareDialog.open) shareDialog.showModal();
    void loadDevices().catch(() => report(shareStatus, syncError, true));
  }

  async function stopSharing() {
    const config = read().connections[shareList];
    if (!config || shareBusy) return;
    const owner = config.role === 'owner';
    const message = owner
      ? t('Freigabe für alle Geräte beenden? Liste und Arbeitsbereich bleiben hier gespeichert.', 'Stop sharing with all devices? The list and workspace stay saved here.')
      : t('Geteilte Liste verlassen? Eine lokale Kopie der Liste und des Arbeitsbereichs bleibt hier gespeichert.',
        'Leave the shared list? A local copy of the list and workspace stays saved here.');
    if (!config.disconnected && !window.confirm(message)) return;
    shareBusy = true;
    shareControls();
    try {
      await disconnect(shareList);
      closeInvite();
      shareDialog.close();
      options.onDisconnect?.();
    } catch {
      report(shareStatus, syncError, true);
    } finally {
      shareBusy = false;
      shareControls();
    }
  }

  enableWorkspace.addEventListener('click', () => {
    const listId = shareList;
    try {
      update(state => {
        const list = state.lists.find(item => item.id === listId);
        const config = state.connections[listId];
        if (!list || (config && (config.role !== 'owner' || config.disconnected))) throw new Error('owner_required');
        list.mealflow ??= newWorkspace();
        state.activeWorkspace = listId;
      });
      if (invitation) closeInvite();
      report(shareStatus, t('MealFlow-Arbeitsbereich hinzugefügt.', 'MealFlow workspace added.'));
      (openWorkspace ?? inviteButton).focus();
    } catch {
      report(shareStatus, t('Arbeitsbereich konnte nicht hinzugefügt werden.', 'Could not add the workspace.'), true);
    }
  });
  inviteButton.addEventListener('click', () => void createInvite());
  disconnectButton.addEventListener('click', () => void stopSharing());
  $('[data-copy]').addEventListener('click', async () => {
    if (!invitation) return;
    try {
      await navigator.clipboard.writeText(invitation.url);
      report(shareStatus, t('Link kopiert.', 'Link copied.'));
    } catch {
      inviteUrl.select();
      report(shareStatus, t('Kopiere den ausgewählten Link.', 'Copy the selected link.'));
    }
  });
  $('[data-cancel-invite]').addEventListener('click', async () => {
    const config = read().connections[shareList];
    if (!config || !invitation) return;
    try {
      await cancelInvite(config, invitation.token);
      closeInvite();
      report(shareStatus, t('Einladung widerrufen.', 'Invite cancelled.'));
    } catch {
      report(shareStatus, syncError, true);
    }
  });
  observe(() => {
    if (shareDialog.open) shareControls();
  });
  return openShare;
}
