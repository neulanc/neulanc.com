import { newList, productKey, setStore, shoppingRows, type ShoppingList, type ShoppingRow } from './model';
import { observe, pending, read, update } from './store';
import { startSync } from './sync';
import { initListJoin } from './join';
import { initListShare } from './share';
import { button, element, enhanceDialogs, option, quantityLabel, report, translate } from './ui';

const staples = [
  ['🍎', 'Äpfel', 'Apples'], ['🍌', 'Bananen', 'Bananas'], ['🍅', 'Tomaten', 'Tomatoes'],
  ['🥒', 'Gurke', 'Cucumber'], ['🥔', 'Kartoffeln', 'Potatoes'], ['🧅', 'Zwiebeln', 'Onions'],
  ['🥕', 'Karotten', 'Carrots'], ['🥗', 'Salat', 'Lettuce'], ['🥛', 'Milch', 'Milk'],
  ['🥚', 'Eier', 'Eggs'], ['🧀', 'Käse', 'Cheese'], ['🧈', 'Butter', 'Butter'],
  ['🍞', 'Brot', 'Bread'], ['🥣', 'Joghurt', 'Yogurt'], ['🍝', 'Nudeln', 'Pasta'],
  ['🍚', 'Reis', 'Rice'], ['🍗', 'Hühnerbrust', 'Chicken breast'], ['☕', 'Kaffee', 'Coffee'],
  ['🧻', 'Klopapier', 'Toilet paper'], ['🧴', 'Spülmittel', 'Dish soap'],
];

export function initCartTap(root: HTMLElement) {
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const t = translate(root);
  const select = $<HTMLSelectElement>('[data-list]');
  const newListButton = $<HTMLButtonElement>('[data-new-list]');
  const doneSection = $<HTMLDetailsElement>('[data-done]');
  const entry = $<HTMLInputElement>('[name="product"]');
  const entryQuantity = $<HTMLInputElement>('[data-add-form] [name="quantity"]');
  const entryStore = $<HTMLInputElement>('[data-add-form] [name="store"]');
  const status = $('[data-status]');
  const listEditor = $<HTMLDialogElement>('[data-list-editor]');
  const itemEditor = $<HTMLDialogElement>('[data-item-editor]');
  const listName = $<HTMLInputElement>('[data-list-form] [name="name"]');
  const amount = $<HTMLInputElement>('[name="amount"]');
  const editorStore = $<HTMLInputElement>('[data-item-form] [name="store"]');
  const saveError = t('Änderung konnte im Browser nicht gespeichert werden.', 'Could not save this change in the browser.');
  const plannedAmount = (row: ShoppingRow) => row.quantities.map(quantity => quantityLabel(t('de-AT', 'en-GB'), quantity)).join(' + ');
  const clean = (value: string) => value.trim().replace(/\s+/g, ' ');
  let editingList = '';
  let editingItem: { listId: string; key: string; name: string } | undefined;
  let syncFailed = false;
  let displayedList = '';

  const selected = () => {
    const state = read();
    return state.lists.find(list => list.id === state.activeList) ?? state.lists[0];
  };

  function save(mutate: Parameters<typeof update>[0], errorNode = status) {
    try {
      update(mutate);
      return true;
    } catch {
      report(errorNode, saveError, true);
      return false;
    }
  }

  function changeList(listId: string, mutate: (list: ShoppingList) => void, errorNode = status) {
    return save(state => {
      const list = state.lists.find(item => item.id === listId);
      if (!list) throw new Error('missing_list');
      mutate(list);
    }, errorNode);
  }

  function addProduct(name: string) {
    const list = selected();
    if (!name || !list) return false;
    const quantity = clean(entryQuantity.value);
    const storeName = clean(entryStore.value);
    const key = productKey(name);
    const existing = shoppingRows(list).find(row => row.key === key);
    if (existing && !existing.checked && !quantity && !storeName) {
      report(status, t(`${existing.name} steht bereits auf der Liste.`, `${existing.name} is already on the list.`));
      return true;
    }
    if (!changeList(list.id, current => {
      const row = shoppingRows(current).find(item => item.key === key);
      if (row?.manual && quantity) row.manual.amount = quantity;
      if (!row || (quantity && !row.manual)) current.manual.push({ key, name: row?.name ?? name, amount: quantity });
      if (storeName) setStore(current, key, storeName);
      delete current.checked[key];
    })) return false;
    report(status, existing && !existing.checked
      ? t(`${name} aktualisiert.`, `Updated ${name}.`)
      : t(`${name} hinzugefügt.`, `Added ${name}.`));
    return true;
  }

  function clearEntry() {
    entry.value = '';
    entryQuantity.value = '';
    entryStore.value = '';
  }

  function toggleItem(list: ShoppingList, row: ShoppingRow) {
    if (!changeList(list.id, current => {
      const latest = shoppingRows(current).find(item => item.key === row.key);
      if (!latest) return;
      if (latest.checked) delete current.checked[row.key];
      else current.checked = { ...current.checked, [row.key]: latest.signature };
    })) return;
    report(status, row.checked ? t(`${row.name} ist wieder offen.`, `${row.name} is back on the list.`)
      : t(`${row.name} abgehakt.`, `Checked off ${row.name}.`));
  }

  function rowElement(list: ShoppingList, row: ShoppingRow) {
    const node = element('li', { className: 'food-item-row' });
    const main = button('', () => toggleItem(list, row), 'food-button food-item');
    main.dataset.focusKey = `check:${row.key}`;
    main.setAttribute('aria-pressed', String(row.checked));
    const check = element('span', { text: row.checked ? '✓' : '', className: 'food-check' });
    check.setAttribute('aria-hidden', 'true');
    const label = element('span');
    label.append(element('span', { text: row.name, className: 'food-item-name' }));
    const planned = plannedAmount(row);
    const info = [planned ? t(`${planned} aus MealFlow`, `${planned} from MealFlow`) : '', row.manual?.amount]
      .filter(Boolean).join(' · ');
    if (info) label.append(element('small', { text: info }));
    main.append(check, label);
    const edit = button('⋯', () => openItemEditor(list, row), 'food-button food-icon');
    edit.dataset.focusKey = `edit:${row.key}`;
    edit.setAttribute('aria-label', t(`Details zu ${row.name}`, `Details for ${row.name}`));
    node.append(main, edit);
    return node;
  }

  function renderItems(container: HTMLElement, list: ShoppingList, rows: ShoppingRow[]) {
    if (!rows.some(row => row.store)) {
      container.replaceChildren(...rows.map(row => rowElement(list, row)));
      return;
    }
    const stores = new Map<string, { label: string; rows: ShoppingRow[] }>();
    for (const row of rows) {
      const key = productKey(row.store);
      if (!stores.has(key)) stores.set(key, { label: row.store, rows: [] });
      stores.get(key)!.rows.push(row);
    }
    const groups = [...stores.values()].sort((first, second) =>
      Number(!first.label) - Number(!second.label) || first.label.localeCompare(second.label, t('de-AT', 'en-GB')));
    container.replaceChildren(...groups.map(group => {
      const section = element('li', { className: 'food-store-group' });
      const items = element('ul', { className: 'food-list' });
      items.append(...group.rows.map(row => rowElement(list, row)));
      section.append(element('h3', { text: group.label || t('Ohne Geschäft', 'No store') }), items);
      return section;
    }));
  }

  function renderSuggestions(rows: ShoppingRow[]) {
    const query = productKey(entry.value);
    root.classList.toggle('food-searching', Boolean(query));
    const catalog = new Map(staples.map(([icon, de, en]) => [productKey(t(de, en)), { icon, name: t(de, en) }]));
    const suggestions = new Map<string, { icon: string; name: string }>();
    for (const list of read().lists) {
      for (const item of list.manual) {
        suggestions.set(item.key, catalog.get(item.key) ?? { icon: '＋', name: item.name });
      }
    }
    for (const [key, staple] of catalog) suggestions.set(key, staple);
    const open = new Set(rows.filter(row => !row.checked).map(row => row.key));
    const matches = [...suggestions].filter(([key]) => key.includes(query)).slice(0, 20);
    $('[data-no-suggestions]').hidden = matches.length > 0;
    $('[data-suggestions]').replaceChildren(...matches.map(([key, { icon, name }]) => {
      const tile = button('', () => {
        const returnToEntry = Boolean(entry.value);
        if (!addProduct(name)) return;
        clearEntry();
        if (returnToEntry) {
          filterSuggestions();
          entry.focus();
        }
      }, 'food-button food-tile');
      tile.dataset.focusKey = `tile:${key}`;
      tile.setAttribute('aria-pressed', String(open.has(key)));
      const mark = element('span', { text: icon, className: 'food-tile-icon' });
      mark.setAttribute('aria-hidden', 'true');
      tile.append(mark, element('span', { text: name }));
      return tile;
    }));
  }

  function filterSuggestions() {
    const list = selected();
    if (list) renderSuggestions(shoppingRows(list));
  }

  function renderSync() {
    const list = selected();
    if (!list) return;
    const config = read().connections[list.id];
    const syncStatus = $('[data-sync-status]');
    if (config?.disconnected) {
      report(syncStatus, t('Freigabe beendet · Lokal gespeichert', 'Sharing ended · Saved locally'), true);
    } else if (pending(list, config)) {
      report(syncStatus, syncFailed
        ? t('Lokal gespeichert · Synchronisierung wird erneut versucht', 'Saved locally · Sync will retry')
        : t('Änderungen werden synchronisiert …', 'Syncing changes…'));
    } else if (config) {
      report(syncStatus, syncFailed
        ? t('Verbindung unterbrochen · Lokal verfügbar', 'Connection interrupted · Available locally')
        : t('Geteilt · Ende-zu-Ende verschlüsselt', 'Shared · End-to-end encrypted'));
    } else {
      report(syncStatus, t('Privat · In diesem Browser gespeichert', 'Private · Saved in this browser'));
    }
  }

  function render() {
    const { lists, activeList } = read();
    const list = lists.find(item => item.id === activeList) ?? lists[0];
    $<HTMLAnchorElement>('[data-open-mealflow]').href = list?.mealflow ? mealflowUrl(list.id) : root.dataset.mealflowUrl!;
    $('[data-no-lists]').hidden = Boolean(list);
    for (const selector of ['[data-list-controls]', '[data-sync-status]', '[data-add-form]', '[data-list-content]']) {
      $(selector).hidden = !list;
    }
    if (displayedList !== (list?.id ?? '')) {
      displayedList = list?.id ?? '';
      clearEntry();
      doneSection.open = false;
    }
    if (!list) return;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.focusKey;
    const locale = t('de-AT', 'en-GB');
    lists.sort((first, second) => first.name.localeCompare(second.name, locale));
    select.replaceChildren(...lists.map(item => option(item.name, item.id)));
    select.value = list.id;
    const rows = shoppingRows(list).sort((a, b) => a.name.localeCompare(b.name, locale));
    const open = rows.filter(row => !row.checked);
    const done = rows.filter(row => row.checked);
    const openItems = $('[data-open-items]');
    const doneItems = $('[data-done-items]');
    renderItems(openItems, list, open);
    renderItems(doneItems, list, done);
    const stores = new Map(Object.values(list.stores ?? {}).map(name => [productKey(name), name]));
    $('[data-stores]').replaceChildren(...[...stores.values()].sort((a, b) => a.localeCompare(b, locale)).map(name => option(name, name)));
    $('[data-empty]').hidden = open.length > 0;
    doneSection.hidden = done.length === 0;
    $('[data-open-count]').textContent = String(open.length);
    $('[data-done-count]').textContent = String(done.length);
    renderSuggestions(rows);
    renderSync();
    if (focused) {
      const replacement = root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focused)}"]`);
      if (replacement && replacement.getClientRects().length) replacement.focus({ preventScroll: true });
      else (openItems.querySelector('button') ?? entry).focus({ preventScroll: true });
    }
  }

  function mealflowUrl(listId: string) {
    return `${root.dataset.mealflowUrl}?workspace=${encodeURIComponent(listId)}`;
  }

  function openListEditor(list?: ShoppingList) {
    editingList = list?.id ?? '';
    listName.value = list?.name ?? '';
    $('[data-list-title]').textContent = list ? t('Liste verwalten', 'Manage list') : t('Neue Einkaufsliste', 'New shopping list');
    const config = list && read().connections[list.id];
    const deleteButton = $<HTMLButtonElement>('[data-delete-list]');
    deleteButton.hidden = !list;
    deleteButton.disabled = Boolean(config && !config.disconnected);
    report($('[data-list-error]'), deleteButton.disabled
      ? t('Beende zuerst die Freigabe oder verlasse die geteilte Liste.', 'Stop sharing or leave the shared list first.') : '');
    listEditor.showModal();
  }

  function openItemEditor(list: ShoppingList, row: ShoppingRow) {
    editingItem = { listId: list.id, key: row.key, name: row.name };
    $('[data-item-title]').textContent = row.name;
    const planNote = $('[data-plan-note]');
    const planned = plannedAmount(row);
    planNote.hidden = !planned;
    planNote.textContent = t(`Aus MealFlow: ${planned}. Hier kannst du bei Bedarf zusätzlich etwas eintragen.`,
      `From MealFlow: ${planned}. You can add a separate amount here if needed.`);
    amount.value = row.manual?.amount ?? '';
    editorStore.value = row.store;
    $('[data-remove-item]').hidden = !row.manual;
    report($('[data-item-error]'), '');
    itemEditor.showModal();
  }


  enhanceDialogs(root);
  const openShare = initListShare(root, {
    workspaceUrl: mealflowUrl,
    onDisconnect: () => report(status, t('Liste lokal gespeichert.', 'List saved locally.')),
  });
  const shareSelected = () => {
    const list = selected();
    if (list) openShare(list.id);
  };
  const openingUrl = new URL(location.href);
  const requestedList = openingUrl.searchParams.get('liste');
  const requestedShare = openingUrl.searchParams.get('share') === '1';
  try {
    const { lists } = read();
    if (requestedList && lists.some(list => list.id === requestedList)) {
      update(state => { state.activeList = requestedList; });
    }
  } catch {
    report(status, saveError, true);
    return;
  }

  if (requestedList || requestedShare) {
    openingUrl.searchParams.delete('liste');
    openingUrl.searchParams.delete('share');
    history.replaceState(null, '', openingUrl.href);
  }
  select.addEventListener('change', () => {
    const listId = select.value;
    save(state => { state.activeList = listId; });
  });
  $('[data-add-form]').addEventListener('submit', event => {
    event.preventDefault();
    if (!addProduct(clean(entry.value))) return;
    clearEntry();
    filterSuggestions();
    entry.focus();
  });
  entry.addEventListener('input', filterSuggestions);

  $('[data-reopen-bought]').addEventListener('click', () => {
    const list = selected();
    if (!list || !changeList(list.id, current => { current.checked = {}; })) return;
    report(status, t('Gekaufte Artikel sind wieder offen.', 'Bought items are back on the list.'));
    $('[data-open-items]').querySelector('button')?.focus();
  });

  newListButton.addEventListener('click', () => openListEditor());
  $('[data-list-settings]').addEventListener('click', () => {
    const list = selected();
    if (list) openListEditor(list);
  });
  $('[data-list-form]').addEventListener('submit', event => {
    event.preventDefault();
    const name = listName.value.trim();
    const error = $('[data-list-error]');
    if (!name) return report(error, t('Gib der Liste einen Namen.', 'Give the list a name.'), true);
    const saved = editingList ? changeList(editingList, list => { list.name = name; }, error) : save(state => {
      const list = newList(name);
      state.lists.push(list);
      state.activeList = list.id;
    }, error);
    if (saved) {
      listEditor.close();
      if (!editingList) entry.focus();
    }
  });
  $('[data-delete-list]').addEventListener('click', () => {
    if (!editingList) return;
    const list = read().lists.find(item => item.id === editingList);
    const message = list?.mealflow
      ? t('Diese lokale Liste samt ihren MealFlow-Rezepten und Wochenplänen löschen?', 'Delete this local list and its MealFlow recipes and weekly plans?')
      : t('Diese lokale Liste löschen?', 'Delete this local list?');
    if (!list || !window.confirm(message)) return;
    if (save(state => {
      const config = state.connections[editingList];
      if (config && !config.disconnected) throw new Error('shared_list');
      state.lists = state.lists.filter(list => list.id !== editingList);
      delete state.connections[editingList];
      Object.values(state.weeks).forEach(week => { if (week.listId === editingList) week.listId = ''; });
      if (state.activeList === editingList) state.activeList = state.lists[0]?.id ?? '';
      if (state.activeWorkspace === editingList) state.activeWorkspace = '';
    }, $('[data-list-error]'))) {
      listEditor.close();
      (selected() ? select : newListButton).focus();
    }
  });

  $('[data-item-form]').addEventListener('submit', event => {
    event.preventDefault();
    if (!editingItem) return;
    const { listId, key, name } = editingItem;
    const value = amount.value.trim();
    if (changeList(listId, list => {
      const item = list.manual.find(item => item.key === key);
      if (item) item.amount = value;
      else if (value) list.manual.push({ key, name, amount: value });
      setStore(list, key, clean(editorStore.value));
    }, $('[data-item-error]'))) itemEditor.close();
  });
  $('[data-remove-item]').addEventListener('click', () => {
    if (!editingItem) return;
    const { listId, key } = editingItem;
    if (changeList(listId, list => {
      list.manual = list.manual.filter(item => item.key !== key);
      delete list.checked[key];
      if (!shoppingRows(list).some(row => row.key === key)) setStore(list, key, '');
    }, $('[data-item-error]'))) itemEditor.close();
  });

  $('[data-share]').addEventListener('click', shareSelected);
  observe(render);
  render();
  initListJoin(root, list => report(status, list.mealflow
    ? t(`„${list.name}“ und der MealFlow-Arbeitsbereich sind verbunden.`, `“${list.name}” and its MealFlow workspace are connected.`)
    : t(`„${list.name}“ ist verbunden.`, `“${list.name}” is connected.`)));
  if (requestedShare && !root.hasAttribute('data-join-active')) shareSelected();
  startSync(() => selected()?.id ?? '', failed => { syncFailed = failed; renderSync(); });
}
