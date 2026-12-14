export const ingredientUnits = ['g', 'ml', 'pcs'] as const;
export type IngredientUnit = typeof ingredientUnits[number];
export type Quantity = { amount: number; unit: IngredientUnit };
export type Ingredient = { name: string } & ({ grams: number } | { amount: number; unit: Exclude<IngredientUnit, 'g'> });
export type Recipe = { id: string; name: string; yieldPortions: number; ingredients: Ingredient[]; notes?: string };
export type Meal = { id: string; recipeId: string; portions: number };
export type Week = { id: string; listId: string; meals: Meal[] };
export type WorkspaceWeek = { groceries: boolean; meals: Meal[] };
export type Workspace = { recipes: Recipe[]; weeks: Record<string, WorkspaceWeek> };
export type ManualItem = { key: string; name: string; amount: string };
export type Contribution = { id: string; ingredients: Ingredient[] };
export type ShoppingList = {
  id: string;
  name: string;
  manual: ManualItem[];
  contributions: Contribution[];
  checked: Record<string, string>;
  stores?: Record<string, string>;
  mealflow?: Workspace;
};
export type ShoppingRow = {
  key: string;
  name: string;
  quantities: Quantity[];
  manual?: ManualItem;
  store: string;
  signature: string;
  checked: boolean;
};

export const MAX_INGREDIENT_AMOUNT = 1_000_000;
export const MAX_RECIPE_NOTES = 10_000;
export const productKey = (name: string) => name.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
export const id = () => crypto.randomUUID();

export function parseIngredientAmount(value: string) {
  const normalized = value.trim().replace(',', '.');
  if (!/^\d{0,7}(?:\.\d{1,3})?$/.test(normalized)) return 0;
  const amount = Number(normalized);
  return amount > 0 && amount <= MAX_INGREDIENT_AMOUNT ? amount : 0;
}

export function isIngredientUnit(value: unknown): value is IngredientUnit {
  return value === 'g' || value === 'ml' || value === 'pcs';
}

export function ingredientQuantity(ingredient: Ingredient): Quantity {
  return 'grams' in ingredient ? { amount: ingredient.grams, unit: 'g' } : { amount: ingredient.amount, unit: ingredient.unit };
}

export function makeIngredient(name: string, amount: number, unit: IngredientUnit): Ingredient {
  // Keep the original representation for grams and for existing shopping-list records.
  return unit === 'g' ? { name, grams: amount } : { name, amount, unit };
}

const ingredientKey = (name: string, unit: IngredientUnit) => `${unit}:${productKey(name)}`;

export function parsePortions(value: string) {
  const normalized = value.trim().replace(',', '.');
  if (!/^\d{0,10}(?:\.\d{1,12})?$/.test(normalized)) return 0;
  const portions = Number(normalized);
  return portions > 0 && portions <= 1_000_000_000 ? portions : 0;
}

export function scaleRecipe(recipe: Recipe, portions: number): Ingredient[] {
  return recipe.ingredients.map(item => {
    const { amount, unit } = ingredientQuantity(item);
    return makeIngredient(item.name, amount * portions / recipe.yieldPortions, unit);
  });
}

export function sumIngredients(ingredients: Ingredient[]): Ingredient[] {
  const totals = new Map<string, Quantity & { name: string }>();
  for (const item of ingredients) {
    const { name } = item;
    const { amount, unit } = ingredientQuantity(item);
    const key = ingredientKey(name, unit);
    const total = totals.get(key);
    if (total) total.amount += amount;
    else totals.set(key, { name, amount, unit });
  }
  return [...totals.values()].map(({ name, amount, unit }) => makeIngredient(name, amount, unit));
}

export function weekIngredients(week: Pick<Week, 'meals'>, recipes: Recipe[]) {
  return sumIngredients(week.meals.flatMap(meal => {
    const recipe = recipes.find(item => item.id === meal.recipeId);
    return recipe ? scaleRecipe(recipe, meal.portions) : [];
  }));
}

export function refreshContributions(lists: ShoppingList[], weeks: Record<string, Week>, recipes: Recipe[]) {
  const localWeeks = Object.values(weeks);
  const localIds = new Set(localWeeks.map(week => week.id));
  const totals = new Map(localWeeks.map(week => [week.id, weekIngredients(week, recipes)]));
  for (const list of lists) {
    const previous = new Map(list.contributions.map(source => [source.id, source.ingredients]));
    const contributions = list.contributions.filter(source => !localIds.has(source.id));
    for (const week of localWeeks) {
      const ingredients = totals.get(week.id)!;
      if (week.listId !== list.id || !ingredients.length) continue;
      const oldAmounts = new Map(previous.get(week.id)?.map(item => {
        const { amount, unit } = ingredientQuantity(item);
        return [ingredientKey(item.name, unit), amount];
      }));
      contributions.push({
        id: week.id,
        ingredients: ingredients.map(item => {
          const { amount, unit } = ingredientQuantity(item);
          const before = oldAmounts.get(ingredientKey(item.name, unit));
          // Changing the unit of an existing plan can cause a small rounding difference.
          const sameAmount = before !== undefined && Math.abs(before - amount) <= Math.abs(before) * Number.EPSILON * 4;
          return sameAmount ? makeIngredient(item.name, before, unit) : item;
        }),
      });
    }
    // Keep an identical projection stable so a recipe edit does not queue unrelated lists.
    contributions.sort((first, second) => first.id.localeCompare(second.id));
    if (equal(list.contributions, contributions)) continue;
    list.contributions = contributions;
    reconcileChecked(list);
  }
}

export function reconcileChecked(list: ShoppingList) {
  list.checked = Object.fromEntries(shoppingRows(list).filter(row => row.checked).map(row => [row.key, row.signature]));
}

export function shoppingRows(list: ShoppingList): ShoppingRow[] {
  type SourceAmount = [id: string, amount: number, unit?: Exclude<IngredientUnit, 'g'>];
  const rows = new Map<string, { name: string; manual?: ManualItem; sources: SourceAmount[] }>();
  for (const item of list.manual) rows.set(item.key, { name: item.name, manual: item, sources: [] });
  const sources = [...list.contributions];
  if (list.mealflow) {
    const workspace = list.mealflow;
    for (const [date, week] of Object.entries(workspace.weeks)) {
      if (week.groceries) sources.push({ id: `mealflow:${date}`, ingredients: weekIngredients(week, workspace.recipes) });
    }
  }
  for (const source of sources) {
    for (const item of source.ingredients) {
      const key = productKey(item.name);
      if (!rows.has(key)) rows.set(key, { name: item.name, sources: [] });
      const { amount, unit } = ingredientQuantity(item);
      // The two-field gram signature preserves checkmarks made before units were introduced.
      rows.get(key)!.sources.push(unit === 'g' ? [source.id, amount] : [source.id, amount, unit]);
    }
  }
  return [...rows].map(([key, { name, manual, sources }]) => {
    sources.sort(([first, , firstUnit = 'g'], [second, , secondUnit = 'g']) =>
      first.localeCompare(second) || firstUnit.localeCompare(secondUnit));
    const signature = JSON.stringify([manual?.amount ?? null, sources]);
    const totals = new Map<IngredientUnit, number>();
    for (const [, amount, unit = 'g'] of sources) totals.set(unit, (totals.get(unit) ?? 0) + amount);
    const quantities = ingredientUnits.flatMap(unit => {
      const amount = totals.get(unit);
      return amount === undefined ? [] : [{ unit, amount }];
    });
    return {
      key, name, manual, signature,
      store: list.stores && Object.hasOwn(list.stores, key) ? list.stores[key] : '',
      quantities,
      checked: list.checked[key] === signature,
    };
  });
}

export const newList = (name: string): ShoppingList => ({
  id: id(), name, manual: [], contributions: [], checked: {},
});

export const newWorkspace = (): Workspace => ({ recipes: [], weeks: {} });

export function copyPrivatePlan(list: ShoppingList, recipes: Recipe[], weeks: Record<string, Week>) {
  const workspace = list.mealflow;
  if (!workspace) throw new Error('missing_workspace');
  const before = new Map(shoppingRows(list).map(row => [row.key, row]));
  const recipeIds = new Set(workspace.recipes.map(recipe => recipe.id));
  workspace.recipes.push(...recipes.filter(recipe => !recipeIds.has(recipe.id)));
  const moved = new Set<string>();
  for (const [date, week] of Object.entries(weeks)) {
    const transferGroceries = week.listId === list.id;
    if (!week.meals.length && !transferGroceries) continue;
    const shared = workspace.weeks[date] ??= { groceries: false, meals: [] };
    const mealIds = new Set(shared.meals.map(meal => meal.id));
    shared.meals.push(...week.meals.filter(meal => !mealIds.has(meal.id)));
    if (transferGroceries) {
      shared.groceries = true;
      week.listId = '';
      moved.add(week.id);
    }
  }
  list.contributions = list.contributions.filter(source => !moved.has(source.id));
  // A transfer can change the source ID without changing what was bought.
  list.checked = Object.fromEntries(shoppingRows(list).flatMap(row => {
    const old = before.get(row.key);
    return old?.checked && equal(old.quantities, row.quantities) ? [[row.key, row.signature]] : [];
  }));
}

export function setStore(list: ShoppingList, key: string, store: string) {
  if (store) list.stores = { ...list.stores, [key]: store };
  else if (list.stores) {
    delete list.stores[key];
    if (!Object.keys(list.stores).length) delete list.stores;
  }
}

export const equal = (first: unknown, second: unknown) => JSON.stringify(first) === JSON.stringify(second);

function mergeRecords<T>(
  base: T[], local: T[], remote: T[], keyOf: (value: T) => string,
  merge?: (original: T | undefined, local: T, remote: T) => T,
): T[] {
  const before = new Map(base.map(value => [keyOf(value), value]));
  const here = new Map(local.map(value => [keyOf(value), value]));
  const there = new Map(remote.map(value => [keyOf(value), value]));
  const merged: T[] = [];
  for (const key of new Set([...there.keys(), ...here.keys()])) {
    const original = before.get(key);
    const changed = here.get(key);
    const incoming = there.get(key);
    if (original !== undefined && (changed === undefined || incoming === undefined)) continue;
    const value = changed !== undefined && incoming !== undefined && merge
      ? merge(original, changed, incoming)
      : equal(changed, original) ? incoming : changed;
    if (value !== undefined) merged.push(value);
  }
  return merged;
}

function mergeWorkspace(base: Workspace, local: Workspace, remote: Workspace): Workspace {
  const recipes = mergeRecords(base.recipes, local.recipes, remote.recipes, recipe => recipe.id, (before, here, there) => ({
    ...here,
    name: here.name === before?.name ? there.name : here.name,
    yieldPortions: here.yieldPortions === before?.yieldPortions ? there.yieldPortions : here.yieldPortions,
    ingredients: equal(here.ingredients, before?.ingredients) ? there.ingredients : here.ingredients,
    notes: (here.notes ?? '') === (before?.notes ?? '') ? there.notes : here.notes,
  }));
  const recipeIds = new Set(recipes.map(recipe => recipe.id));
  const weeks: Workspace['weeks'] = {};
  for (const date of new Set([...Object.keys(remote.weeks), ...Object.keys(local.weeks)])) {
    const before = base.weeks[date];
    const here = local.weeks[date];
    const there = remote.weeks[date];
    const meals = mergeRecords(before?.meals ?? [], here?.meals ?? [], there?.meals ?? [], meal => meal.id)
      .filter(meal => recipeIds.has(meal.recipeId));
    const groceries = here && here.groceries !== before?.groceries ? here.groceries : there?.groceries ?? here?.groceries ?? false;
    weeks[date] = { groceries, meals };
  }
  return { recipes, weeks };
}

export function mergeLists(base: ShoppingList, local: ShoppingList, remote: ShoppingList): ShoppingList {
  const merged: ShoppingList = {
    id: local.id,
    name: local.name === base.name ? remote.name : local.name,
    manual: mergeRecords(base.manual, local.manual, remote.manual, item => item.key),
    contributions: mergeRecords(base.contributions, local.contributions, remote.contributions, item => item.id)
      .sort((first, second) => first.id.localeCompare(second.id)),
    checked: Object.fromEntries(mergeRecords(
      Object.entries(base.checked), Object.entries(local.checked), Object.entries(remote.checked), ([key]) => key,
    )),
  };
  const stores = mergeRecords(
    Object.entries(base.stores ?? {}), Object.entries(local.stores ?? {}), Object.entries(remote.stores ?? {}), ([key]) => key,
  );
  if (stores.length) merged.stores = Object.fromEntries(stores);
  if (local.mealflow || remote.mealflow) {
    merged.mealflow = mergeWorkspace(base.mealflow ?? newWorkspace(), local.mealflow ?? base.mealflow ?? newWorkspace(),
      remote.mealflow ?? base.mealflow ?? newWorkspace());
  }
  return merged;
}

export function weekStart(date = new Date(), delta = 0) {
  const monday = new Date(date);
  monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7 + delta * 7);
  return [
    monday.getFullYear(),
    String(monday.getMonth() + 1).padStart(2, '0'),
    String(monday.getDate()).padStart(2, '0'),
  ].join('-');
}
