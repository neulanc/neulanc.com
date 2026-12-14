import { copyPrivatePlan, equal, id, ingredientQuantity, ingredientUnits, isIngredientUnit, makeIngredient, newList, newWorkspace,
  parseIngredientAmount, parsePortions, reconcileChecked, refreshContributions, scaleRecipe, sumIngredients,
  weekIngredients, weekStart, type Ingredient, type Meal, type Recipe, type Week, type Workspace } from './model';
import { observe, pending, read, update, type State } from './store';
import { startSync } from './sync';
import { initListJoin } from './join';
import { initListShare } from './share';
import { button, element, enhanceDialogs, option, quantityLabel, report, translate } from './ui';

function numberField(input: HTMLInputElement, feedback: HTMLElement, readNumber: () => number, hint: string) {
  function showError(message = '') {
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    feedback.hidden = !message;
    if (feedback.textContent !== message) feedback.textContent = message;
  }

  function check(showEmpty = true) {
    const number = readNumber();
    showError(!number && (showEmpty || input.value.trim()) ? hint : '');
    return number;
  }

  input.addEventListener('blur', () => check(input.hasAttribute('aria-invalid')));
  input.addEventListener('input', () => {
    if (input.hasAttribute('aria-invalid')) check();
  });
  return { check, clear: () => showError() };
}

export function initMealFlow(root: HTMLElement) {
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const t = translate(root);
  const target = $<HTMLSelectElement>('[data-target]');
  const workspaceSelect = $<HTMLSelectElement>('[data-workspace]');
  const workspaceGroceries = $<HTMLInputElement>('[data-workspace-groceries]');
  const status = $('[data-status]');
  const shareSetup = $<HTMLDialogElement>('[data-share-setup]');
  const shareForm = $<HTMLFormElement>('[data-share-setup-form]');
  const shareChoice = shareForm.elements.namedItem('list') as HTMLSelectElement;
  const shareName = shareForm.elements.namedItem('name') as HTMLInputElement;
  const shareCopy = shareForm.elements.namedItem('copy') as HTMLInputElement;
  const shareSetupError = $('[data-share-setup-error]');
  const linkListDialog = $<HTMLDialogElement>('[data-link-list-dialog]');
  const linkListName = $<HTMLInputElement>('[data-link-list-form] [name="name"]');
  const linkListError = $('[data-link-list-error]');
  const editor = $<HTMLDialogElement>('[data-editor]');
  const scaler = $<HTMLDialogElement>('[data-scaler]');
  const mealEditor = $<HTMLDialogElement>('[data-meal-editor]');
  const recipeForm = $<HTMLFormElement>('[data-recipe-form]');
  const mealForm = $<HTMLFormElement>('[data-meal-form]');
  const ingredientFields = $('[data-ingredients]');
  const scalePortions = $<HTMLInputElement>('[data-scale-portions]');
  const mealRecipe = mealForm.elements.namedItem('recipe') as HTMLSelectElement;
  const mealPortions = mealForm.elements.namedItem('portions') as HTMLInputElement;
  const yieldPortions = recipeForm.elements.namedItem('yield') as HTMLInputElement;
  const recipeName = recipeForm.elements.namedItem('name') as HTMLInputElement;
  const recipeNotes = recipeForm.elements.namedItem('notes') as HTMLTextAreaElement;
  const locale = t('de-AT', 'en-GB');
  const portionFormat = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 12 });
  const portionsLabel = (portions: number) => `${portionFormat.format(portions)} ${portions === 1 ? t('Portion', 'portion') : t('Portionen', 'portions')}`;
  const dateFormat = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
  const lastDateFormat = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const invalidAmount = t('Gib eine Zahl zwischen 0,001 und 1.000.000 ein.', 'Enter a number from 0.001 to 1,000,000.');
  const invalidPortions = t('Gib eine gültige Portionsanzahl ein, zum Beispiel 1 oder 1,5.', 'Enter a valid number of portions, such as 1 or 1.5.');
  const yieldNumber = numberField(yieldPortions, $('#yield-error'), () => parsePortions(yieldPortions.value), invalidPortions);
  const scaleNumber = numberField(scalePortions, $('[data-scale-error]'), () => parsePortions(scalePortions.value), invalidPortions);
  const mealNumber = numberField(mealPortions, $('#meal-portions-error'), plannedPortions, invalidPortions);
  const ingredientNumbers = new WeakMap<HTMLInputElement, ReturnType<typeof numberField>>();
  const saveFailed = t('Diese Änderung konnte im Browser nicht gespeichert werden.', 'This change could not be saved in the browser.');
  let weekKey = weekStart();
  let editingRecipe = '';
  let recipeDraftBase: Recipe | undefined;
  let recipeScope = '';
  let scalingRecipe = '';
  let scalerScope = '';
  let editingMeal = '';
  let mealDraftBase: Meal | undefined;
  let mealScope = '';
  let initialMealPortions = 1;
  let syncFailed = false;
  let notice = '';
  const openingUrl = new URL(location.href);
  const requestedWorkspace = openingUrl.searchParams.get('workspace');
  let workspaceId = requestedWorkspace ?? read().activeWorkspace ?? '';

  function workspaceList(state: State, scope = workspaceId) {
    return state.lists.find(list => list.id === scope && list.mealflow);
  }

  function plan(state: State, scope = workspaceId): { recipes: Recipe[]; weeks: Record<string, { meals: Meal[] }> } | undefined {
    return scope ? workspaceList(state, scope)?.mealflow : state;
  }

  function requiredPlan(state: State, scope: string) {
    const data = plan(state, scope);
    if (!data) throw new Error('missing_workspace');
    return data;
  }

  function workspaceWeek(workspace: Workspace) {
    return workspace.weeks[weekKey] ??= { groceries: true, meals: [] };
  }

  function editableWeek(state: State, scope: string) {
    if (!scope) return getWeek(state.weeks);
    const workspace = workspaceList(state, scope)?.mealflow;
    if (!workspace) throw new Error('missing_workspace');
    return workspaceWeek(workspace);
  }

  function weekDates() {
    const first = new Date(`${weekKey}T12:00:00`);
    const last = new Date(first);
    last.setDate(last.getDate() + 6);
    return `${dateFormat.format(first)} – ${lastDateFormat.format(last)}`;
  }

  function ingredientsIn(node: HTMLElement, ingredients: Ingredient[]) {
    node.replaceChildren(...ingredients.map(ingredient => {
      const row = element('li', { className: 'food-row' });
      row.append(element('span', { text: ingredient.name }), element('span', { text: quantityLabel(locale, ingredientQuantity(ingredient)) }));
      return row;
    }));
  }

  function statusLine() {
    const state = read();
    const list = workspaceList(state) ?? state.lists.find(item => item.id === state.weeks[weekKey]?.listId);
    const connection = list && state.connections[list.id];
    if (connection?.disconnected) {
      report(status, t('Freigabe der Einkaufsliste beendet. Änderungen sind lokal gespeichert.', 'Sharing has ended. Changes are saved on this device.'), true);
    } else if (list && pending(list, connection)) {
      report(status, syncFailed
        ? t('Lokal gespeichert. Änderungen werden synchronisiert, sobald die Verbindung wieder verfügbar ist.', 'Saved locally. Changes will sync when the connection is available.')
        : t('Änderungen werden synchronisiert …', 'Syncing changes…'));
    } else {
      report(status, notice);
    }
  }

  function render() {
    const state = read();
    const { lists, connections } = state;
    const shared = workspaceList(state);
    if (!shared) workspaceId = '';
    const { recipes, weeks } = shared?.mealflow ?? state;
    const week = weeks[weekKey];
    const workspaceChoices = document.createDocumentFragment();
    workspaceChoices.append(option(t('Privat auf diesem Gerät', 'Private on this device'), ''));
    for (const list of lists) {
      if (list.mealflow) workspaceChoices.append(option(list.name, list.id));
    }
    workspaceSelect.replaceChildren(workspaceChoices);
    workspaceSelect.value = workspaceId;
    const connection = shared && connections[shared.id];
    const connected = connection && !connection.disconnected;
    report($('[data-workspace-note]'), shared ? connected
      ? t('Rezepte und Wochenpläne sind für verbundene Geräte freigegeben.', 'Recipes and weekly plans are shared with connected devices.')
      : t('Dieser Arbeitsbereich ist auf diesem Gerät gespeichert.', 'This workspace is saved on this device.')
      : t('Hier bleiben deine Rezepte und Wochenpläne privat in diesem Browser.', 'Recipes and weekly plans here stay private in this browser.'));
    $('[data-copy-plan]').hidden = !shared || (!state.recipes.length && !Object.keys(state.weeks).length);
    $('[data-recipes-title]').textContent = shared ? t('Rezepte im Arbeitsbereich', 'Workspace recipes') : t('Meine Rezepte', 'My recipes');
    $('[data-week-label]').textContent = weekDates();
    $('[data-no-recipes]').hidden = recipes.length > 0;
    $<HTMLButtonElement>('[data-add-meal]').disabled = !recipes.length;
    $('[data-recipes]').replaceChildren(...recipes.map(recipe => {
      const row = element('li', { className: 'food-row' });
      const name = element('div');
      name.append(element('strong', { text: recipe.name }), element('p', {
        text: portionsLabel(recipe.yieldPortions), className: 'food-note',
      }));
      const open = button(t('Öffnen', 'Open'), () => openScaler(recipe));
      open.setAttribute('aria-label', t(`Rezept öffnen: ${recipe.name}`, `Open recipe: ${recipe.name}`));
      row.append(name, open);
      return row;
    }));
    const meals = (week?.meals ?? []).flatMap(meal => {
      const recipe = recipes.find(item => item.id === meal.recipeId);
      if (!recipe) return [];
      const row = element('li', { className: 'food-row' });
      const label = element('div');
      label.append(element('strong', { text: recipe.name }), element('p', { text: portionsLabel(meal.portions), className: 'food-note' }));
      const edit = button(t('Bearbeiten', 'Edit'), () => openMeal(meal));
      edit.setAttribute('aria-label', t(`Gericht bearbeiten: ${recipe.name}`, `Edit meal: ${recipe.name}`));
      row.append(label, edit);
      return [row];
    });
    $('[data-meals]').replaceChildren(...meals);
    $('[data-no-meals]').hidden = meals.length > 0;
    const total = week ? weekIngredients(week, recipes) : [];
    ingredientsIn($('[data-totals]'), total);
    $('[data-no-totals]').hidden = total.length > 0;
    const choices = document.createDocumentFragment();
    choices.append(option(t('Keine Liste', 'No list'), ''));
    for (const list of lists) {
      const config = connections[list.id];
      choices.append(option(config && !config.disconnected ? t(`${list.name} (geteilt)`, `${list.name} (shared)`) : list.name, list.id));
    }
    target.replaceChildren(choices);
    const selected = shared ?? lists.find(list => list.id === state.weeks[weekKey]?.listId);
    target.value = selected?.id ?? '';
    $('[data-private-target]').hidden = Boolean(shared);
    $('[data-workspace-target]').hidden = !shared;
    $('[data-create-list]').hidden = Boolean(shared);
    workspaceGroceries.checked = shared?.mealflow?.weeks[weekKey]?.groceries ?? true;
    const openList = $<HTMLAnchorElement>('[data-open-list]');
    openList.hidden = !selected;
    if (selected) openList.href = `${root.dataset.shop}?liste=${encodeURIComponent(selected.id)}`;
    statusLine();
  }

  function save(mutate: Parameters<typeof update>[0], message: string, errorNode = status) {
    try {
      notice = message;
      update(state => {
        mutate(state);
        refreshContributions(state.lists, state.weeks, state.recipes);
      });
      return true;
    } catch {
      notice = '';
      report(errorNode, saveFailed, true);
      return false;
    }
  }

  function savePlan(scope: string, mutate: Parameters<typeof update>[0], message: string, errorNode?: HTMLElement) {
    return save(state => {
      const list = scope ? workspaceList(state, scope) : undefined;
      if (scope && !list) throw new Error('missing_workspace');
      mutate(state);
      if (list) reconcileChecked(list);
    }, message, errorNode);
  }

  function getWeek(weeks: Record<string, Week>) {
    return weeks[weekKey] ??= { id: id(), listId: '', meals: [] };
  }

  function changeWeek(change: number | null) {
    weekKey = change === null ? weekStart() : weekStart(new Date(`${weekKey}T12:00:00`), change);
    notice = '';
    render();
  }

  function addIngredient(ingredient?: Ingredient, focus = false) {
    const row = element('div', { className: 'food-ingredient' });
    const name = element('input', { className: 'food-input' });
    name.name = 'ingredient';
    name.required = true;
    name.maxLength = 80;
    name.value = ingredient?.name ?? '';
    const amount = element('input', { className: 'food-input' });
    amount.name = 'amount';
    amount.inputMode = 'decimal';
    amount.required = true;
    amount.maxLength = 11;
    const quantity = ingredient ? ingredientQuantity(ingredient) : undefined;
    amount.value = quantity ? String(quantity.amount) : '';
    const feedback = element('p', { className: 'food-field-error' });
    feedback.id = `ingredient-amount-error-${id()}`;
    feedback.setAttribute('aria-live', 'polite');
    feedback.hidden = true;
    amount.setAttribute('aria-describedby', feedback.id);
    const amountNumber = numberField(amount, feedback, () => parseIngredientAmount(amount.value), invalidAmount);
    ingredientNumbers.set(amount, amountNumber);
    const unit = element('select', { className: 'food-input food-unit-select' });
    unit.name = 'unit';
    unit.append(...ingredientUnits.map(value => option(value === 'pcs' ? t('Stk.', 'pcs') : value, value)));
    unit.value = quantity?.unit ?? 'g';
    const labelName = element('label', { className: 'food-field', text: t('Produkt', 'Product') });
    const labelAmount = element('label', { className: 'food-field', text: t('Menge', 'Amount') });
    const labelUnit = element('label', { className: 'food-field', text: t('Einheit', 'Unit') });
    labelName.append(name);
    labelAmount.append(amount);
    labelUnit.append(unit);
    const remove = button('×', () => {
      if (ingredientFields.childElementCount > 1) row.remove();
      else { name.value = ''; amount.value = ''; unit.value = 'g'; amountNumber.clear(); name.focus(); }
    }, 'food-button food-icon');
    remove.setAttribute('aria-label', t('Zutat entfernen', 'Remove ingredient'));
    row.append(labelName, labelAmount, labelUnit, remove, feedback);
    ingredientFields.append(row);
    if (focus) name.focus();
  }

  function openEditor(recipe?: Recipe, scope = workspaceId) {
    editingRecipe = recipe?.id ?? '';
    recipeDraftBase = recipe;
    recipeScope = scope;
    $('[data-editor-title]').textContent = recipe ? t('Rezept bearbeiten', 'Edit recipe') : t('Neues Rezept', 'New recipe');
    $('[data-delete-recipe]').hidden = !recipe;
    $('[data-recipe-error]').textContent = '';
    recipeName.value = recipe?.name ?? '';
    recipeNotes.value = recipe?.notes ?? '';
    yieldPortions.value = portionFormat.format(recipe?.yieldPortions ?? 1);
    yieldNumber.clear();
    ingredientFields.replaceChildren();
    (recipe?.ingredients ?? [undefined]).forEach(ingredient => addIngredient(ingredient));
    editor.showModal();
  }

  function showScaleResults() {
    const recipe = plan(read(), scalerScope)?.recipes.find(item => item.id === scalingRecipe);
    const portions = scaleNumber.check(false);
    $<HTMLButtonElement>('[data-use-scale]').disabled = !recipe || !portions;
    ingredientsIn($('[data-scale-results]'), recipe && portions ? sumIngredients(scaleRecipe(recipe, portions)) : []);
  }

  function openScaler(recipe: Recipe) {
    scalingRecipe = recipe.id;
    scalerScope = workspaceId;
    $('[data-scaler-title]').textContent = recipe.name;
    scalePortions.value = portionFormat.format(recipe.yieldPortions);
    $('[data-notes-panel]').hidden = !recipe.notes;
    $('[data-recipe-notes]').textContent = recipe.notes ?? '';
    showScaleResults();
    scaler.showModal();
  }

  function plannedPortions() {
    return mealPortions.value === portionFormat.format(initialMealPortions) ? initialMealPortions : parsePortions(mealPortions.value);
  }

  function showMealResults() {
    const recipe = plan(read(), mealScope)?.recipes.find(item => item.id === mealRecipe.value);
    const portions = plannedPortions();
    ingredientsIn($('[data-meal-results]'), recipe && portions ? sumIngredients(scaleRecipe(recipe, portions)) : []);
  }

  function openMeal(meal?: Meal, fromScale?: Pick<Meal, 'recipeId' | 'portions'>, scope = workspaceId) {
    const recipes = plan(read(), scope)?.recipes;
    if (!recipes?.length) return;
    mealScope = scope;
    editingMeal = meal?.id ?? '';
    mealDraftBase = meal;
    const selected = meal ?? fromScale;
    $('[data-meal-title]').textContent = meal ? t('Gericht bearbeiten', 'Edit meal') : t('Gericht einplanen', 'Plan a meal');
    $('[data-remove-meal]').hidden = !meal;
    $('[data-meal-error]').textContent = '';
    mealRecipe.replaceChildren(...recipes.map(recipe => option(recipe.name, recipe.id)));
    const recipe = recipes.find(item => item.id === selected?.recipeId) ?? recipes[0];
    mealRecipe.value = recipe.id;
    initialMealPortions = selected?.portions ?? recipe.yieldPortions;
    mealPortions.value = portionFormat.format(initialMealPortions);
    mealNumber.clear();
    showMealResults();
    mealEditor.showModal();
  }

  enhanceDialogs(root);
  const openShare = initListShare(root, {
    onDisconnect: () => {
      notice = t('Arbeitsbereich lokal gespeichert.', 'Workspace saved on this device.');
      statusLine();
    },
  });

  function showShareName() {
    const creating = shareChoice.value === '';
    $('[data-share-new-list]').hidden = !creating;
    shareName.disabled = !creating;
    shareName.required = creating;
  }

  $('[data-manage-workspace]').addEventListener('click', () => {
    const state = read();
    const current = workspaceList(state);
    if (current) {
      openShare(current.id);
      return;
    }

    const eligible = state.lists.filter(list => {
      const connection = state.connections[list.id];
      return list.mealflow || !connection || (connection.role === 'owner' && !connection.disconnected);
    });
    shareForm.reset();
    shareChoice.replaceChildren(...eligible.map(list => option(list.name, list.id)), option(t('Neue Liste erstellen', 'Create a new list'), ''));
    const preferred = state.weeks[weekKey]?.listId || state.activeList;
    shareChoice.value = eligible.find(list => list.id === preferred)?.id ?? eligible[0]?.id ?? '';
    const hasPrivatePlan = state.recipes.length > 0 || Object.values(state.weeks).some(week => week.meals.length > 0);
    $('[data-share-copy-option]').hidden = !hasPrivatePlan;
    shareCopy.disabled = !hasPrivatePlan;
    showShareName();
    report(shareSetupError, '');
    shareSetup.showModal();
    if (shareChoice.value === '') shareName.focus();
  });
  shareChoice.addEventListener('change', showShareName);
  shareForm.addEventListener('submit', event => {
    event.preventDefault();
    const selected = shareChoice.value;
    const name = shareName.value.trim();
    if (!selected && !name) return report(shareSetupError, t('Gib der Liste einen Namen.', 'Give the list a name.'), true);

    let destination = '';
    const saved = save(state => {
      const list = selected ? state.lists.find(item => item.id === selected) : newList(name);
      if (!list) throw new Error('missing_list');
      const config = state.connections[list.id];
      if (!list.mealflow && config && (config.role !== 'owner' || config.disconnected)) throw new Error('owner_required');
      list.mealflow ??= newWorkspace();
      if (!selected) state.lists.push(list);
      if (shareCopy.checked && !shareCopy.disabled) copyPrivatePlan(list, state.recipes, state.weeks);
      state.activeList = list.id;
      state.activeWorkspace = list.id;
      destination = list.id;
    }, '', shareSetupError);
    if (saved) {
      workspaceId = destination;
      shareSetup.close();
      render();
      openShare(destination);
    }
  });

  $('[data-prev]').addEventListener('click', () => changeWeek(-1));
  $('[data-next]').addEventListener('click', () => changeWeek(1));
  $('[data-today]').addEventListener('click', () => changeWeek(null));
  $('[data-add-recipe]').addEventListener('click', () => openEditor());
  $('[data-add-meal]').addEventListener('click', () => openMeal());
  $('[data-add-ingredient]').addEventListener('click', () => addIngredient(undefined, true));

  recipeForm.addEventListener('submit', event => {
    event.preventDefault();
    const error = $('[data-recipe-error]');
    report(error, '');
    const name = recipeName.value.trim();
    const basePortions = yieldNumber.check();
    const amountFields = [...ingredientFields.querySelectorAll<HTMLInputElement>('[name="amount"]')];
    const amounts = amountFields.map(input => ingredientNumbers.get(input)!.check());
    const firstInvalid = basePortions ? amountFields[amounts.findIndex(amount => !amount)] : yieldPortions;
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }
    const form = new FormData(recipeForm);
    const units = form.getAll('unit');
    const names = form.getAll('ingredient').map(value => String(value).trim());
    if (!name || names.some(ingredient => !ingredient)) {
      report(error, t('Trage einen Rezeptnamen und alle Produktnamen ein.', 'Enter a recipe name and all product names.'), true);
      const missingName = ingredientFields.querySelectorAll<HTMLInputElement>('[name="ingredient"]')[names.findIndex(value => !value)];
      (name ? missingName : recipeName)?.focus();
      return;
    }
    if (!recipeForm.reportValidity()) return;
    const ingredients: Ingredient[] = [];
    for (const [index, ingredientName] of names.entries()) {
      const unit = units[index];
      if (!isIngredientUnit(unit)) return report(error, t('Wähle für jede Zutat eine Einheit.', 'Choose a unit for each ingredient.'), true);
      ingredients.push(makeIngredient(ingredientName, amounts[index], unit));
    }
    const recipe: Recipe = { id: editingRecipe || id(), name, yieldPortions: basePortions, ingredients, notes: recipeNotes.value.trim() || undefined };
    if (savePlan(recipeScope, state => {
      const { recipes } = requiredPlan(state, recipeScope);
      const index = recipes.findIndex(item => item.id === editingRecipe);
      if (index >= 0 && recipeDraftBase) {
        const latest = recipes[index];
        recipes[index] = {
          ...recipe,
          name: recipe.name === recipeDraftBase.name ? latest.name : recipe.name,
          yieldPortions: recipe.yieldPortions === recipeDraftBase.yieldPortions ? latest.yieldPortions : recipe.yieldPortions,
          ingredients: equal(recipe.ingredients, recipeDraftBase.ingredients) ? latest.ingredients : recipe.ingredients,
          notes: (recipe.notes ?? '') === (recipeDraftBase.notes ?? '') ? latest.notes : recipe.notes,
        };
      } else if (!editingRecipe) recipes.push(recipe);
      else throw new Error('missing_recipe');
    }, t('Rezept gespeichert.', 'Recipe saved.'), error)) editor.close();
  });

  $('[data-delete-recipe]').addEventListener('click', () => {
    const used = Object.values(plan(read(), recipeScope)?.weeks ?? {}).some(week => week.meals.some(meal => meal.recipeId === editingRecipe));
    const message = used
      ? t('Rezept löschen? Es wird auch aus allen Wochenplänen und den verknüpften Einkaufslisten entfernt.', 'Delete this recipe? It will also be removed from all meal plans and linked shopping lists.')
      : t('Dieses Rezept löschen?', 'Delete this recipe?');
    if (!window.confirm(message)) return;
    if (savePlan(recipeScope, state => {
      const data = requiredPlan(state, recipeScope);
      data.recipes = data.recipes.filter(recipe => recipe.id !== editingRecipe);
      Object.values(data.weeks).forEach(week => { week.meals = week.meals.filter(meal => meal.recipeId !== editingRecipe); });
    }, t('Rezept gelöscht.', 'Recipe deleted.'), $('[data-recipe-error]'))) editor.close();
  });

  scalePortions.addEventListener('input', showScaleResults);
  $('[data-use-scale]').addEventListener('click', () => {
    const portions = scaleNumber.check();
    if (!portions) return;
    scaler.close();
    openMeal(undefined, { recipeId: scalingRecipe, portions }, scalerScope);
  });
  $('[data-edit-recipe]').addEventListener('click', () => {
    const recipe = plan(read(), scalerScope)?.recipes.find(item => item.id === scalingRecipe);
    if (!recipe) return;
    scaler.close();
    openEditor(recipe, scalerScope);
  });

  mealRecipe.addEventListener('change', () => {
    const recipe = plan(read(), mealScope)?.recipes.find(item => item.id === mealRecipe.value);
    if (recipe) {
      initialMealPortions = recipe.yieldPortions;
      mealPortions.value = portionFormat.format(initialMealPortions);
      mealNumber.clear();
    }
    showMealResults();
  });
  mealPortions.addEventListener('input', showMealResults);
  mealForm.addEventListener('submit', event => {
    event.preventDefault();
    const error = $('[data-meal-error]');
    report(error, '');
    const portions = mealNumber.check();
    if (!portions) {
      mealPortions.focus();
      return;
    }
    if (!plan(read(), mealScope)?.recipes.some(recipe => recipe.id === mealRecipe.value)) {
      return report(error, t('Dieses Rezept ist nicht mehr verfügbar.', 'This recipe is no longer available.'), true);
    }
    const meal = { id: editingMeal || id(), recipeId: mealRecipe.value, portions };
    if (savePlan(mealScope, state => {
      const week = editableWeek(state, mealScope);
      const index = week.meals.findIndex(item => item.id === editingMeal);
      if (index >= 0 && mealDraftBase) {
        const latest = week.meals[index];
        week.meals[index] = {
          ...meal,
          recipeId: meal.recipeId === mealDraftBase.recipeId ? latest.recipeId : meal.recipeId,
          portions: meal.portions === mealDraftBase.portions ? latest.portions : meal.portions,
        };
      } else if (!editingMeal) week.meals.push(meal);
      else throw new Error('missing_meal');
    }, t('Wochenplan aktualisiert.', 'Meal plan updated.'), error)) mealEditor.close();
  });
  $('[data-remove-meal]').addEventListener('click', () => {
    if (savePlan(mealScope, state => {
      const week = editableWeek(state, mealScope);
      week.meals = week.meals.filter(meal => meal.id !== editingMeal);
    }, t('Gericht entfernt.', 'Meal removed.'), $('[data-meal-error]'))) mealEditor.close();
  });

  target.addEventListener('change', () => {
    if (workspaceId) return;
    const listId = target.value;
    save(state => { getWeek(state.weeks).listId = listId; }, t('Einkaufsliste aktualisiert.', 'Shopping list updated.'));
  });
  workspaceGroceries.addEventListener('change', () => {
    if (!workspaceId) return;
    const checked = workspaceGroceries.checked;
    savePlan(workspaceId, state => {
      workspaceWeek(workspaceList(state)!.mealflow!).groceries = checked;
    }, t('Einkaufsliste aktualisiert.', 'Shopping list updated.'));
  });
  workspaceSelect.addEventListener('change', () => {
    const selected = workspaceSelect.value;
    if (selected && !workspaceList(read(), selected)) {
      render();
      return;
    }
    workspaceId = selected;
    save(state => {
      state.activeWorkspace = selected;
      if (selected) state.activeList = selected;
    }, '');
  });
  $('[data-copy-private]').addEventListener('click', () => {
    const list = workspaceList(read());
    if (!list) return;
    const message = t(`Private Rezepte und Wochenpläne nach „${list.name}“ kopieren? Verbundene Geräte können die Kopien sehen und bearbeiten. Zutaten bereits verknüpfter Wochen kommen danach aus dem Arbeitsbereich.`,
      `Copy private recipes and weekly plans into “${list.name}”? Connected devices can see and edit the copies. Ingredients from weeks already linked to this list will come from the workspace.`);
    if (!window.confirm(message)) return;
    save(state => {
      const destination = workspaceList(state, list.id);
      if (!destination) throw new Error('missing_workspace');
      copyPrivatePlan(destination, state.recipes, state.weeks);
    }, t('Rezepte und Pläne in den Arbeitsbereich kopiert.', 'Recipes and plans copied to the workspace.'));
  });
  $('[data-create-list]').addEventListener('click', () => {
    linkListName.value = t(`Einkauf ${weekDates()}`, `Shopping ${weekDates()}`);
    report(linkListError, '');
    linkListDialog.showModal();
    linkListName.select();
  });
  $('[data-link-list-form]').addEventListener('submit', event => {
    event.preventDefault();
    const name = linkListName.value.trim();
    if (!name) return report(linkListError, t('Gib der Liste einen Namen.', 'Give the list a name.'), true);
    if (save(state => {
      const list = newList(name);
      state.lists.push(list);
      state.activeList = list.id;
      getWeek(state.weeks).listId = list.id;
    }, t('Einkaufsliste erstellt und verknüpft.', 'Shopping list created and linked.'), linkListError)) linkListDialog.close();
  });

  if (requestedWorkspace !== null) {
    openingUrl.searchParams.delete('workspace');
    history.replaceState(null, '', openingUrl.href);
    if (workspaceList(read())) {
      update(state => {
        state.activeWorkspace = workspaceId;
        state.activeList = workspaceId;
      });
    }
  }
  observe(render);
  render();
  initListJoin(root, list => {
    if (list.mealflow) {
      workspaceId = list.id;
      notice = t(`Arbeitsbereich „${list.name}“ verbunden.`, `Connected to the “${list.name}” workspace.`);
      render();
      workspaceSelect.focus();
    } else {
      workspaceId = '';
      notice = t(`„${list.name}“ ist verbunden. Wähle die Liste aus, um diese Woche zu verknüpfen.`,
        `“${list.name}” is connected. Select it to link this week.`);
      render();
      target.focus();
    }
  });
  startSync(() => workspaceId || target.value || read().activeList, failed => { syncFailed = failed; statusLine(); }, true);
}
