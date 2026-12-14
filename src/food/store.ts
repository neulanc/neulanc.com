import { equal, type Meal, type Recipe, type ShoppingList, type Week } from './model';

export type Connection = {
  projectId: string;
  key: string;
  deviceToken: string;
  role: 'owner' | 'member';
  revision: number;
  base: ShoppingList;
  disconnected?: boolean;
};

export type State = {
  recipes: Recipe[];
  weeks: Record<string, Week>;
  lists: ShoppingList[];
  activeList: string;
  activeWorkspace?: string;
  connections: Record<string, Connection>;
};

const STORAGE_KEY = 'neulanc.food.v1';
export const changedEvent = 'neulanc-food-changed';

type LegacyRecipe = Omit<Recipe, 'yieldPortions'> & { yieldGrams: number };
type LegacyMeal = Omit<Meal, 'portions'> & { grams: number };
type StoredState = Omit<State, 'recipes' | 'weeks'> & {
  recipes: (Recipe | LegacyRecipe)[];
  weeks: Record<string, Omit<Week, 'meals'> & { meals: (Meal | LegacyMeal)[] }>;
};

function migratePortions(state: StoredState): State {
  const oldYields = new Map<string, number>();
  const recipes = state.recipes.map(recipe => {
    if ('yieldPortions' in recipe) return recipe;
    const { yieldGrams, ...rest } = recipe;
    oldYields.set(recipe.id, yieldGrams);
    return { ...rest, yieldPortions: 1 };
  });
  const weeks = Object.fromEntries(Object.entries(state.weeks).map(([date, week]) => [date, {
    ...week,
    meals: week.meals.map(meal => {
      if ('portions' in meal) return meal;
      const { grams, ...rest } = meal;
      return { ...rest, portions: grams / (oldYields.get(meal.recipeId) ?? grams) };
    }),
  }]));
  return { ...state, recipes, weeks };
}

export function read(): State {
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved ? migratePortions(JSON.parse(saved) as StoredState) : {
    recipes: [], weeks: {}, lists: [], activeList: '', connections: {},
  };
}

export function update(mutate: (state: State) => void) {
  const state = read();
  mutate(state);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  window.dispatchEvent(new Event(changedEvent));
}

export function observe(listener: () => void) {
  window.addEventListener(changedEvent, listener);
  window.addEventListener('storage', event => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  });
}

export function pending(list: ShoppingList, connection?: Connection) {
  return Boolean(connection && !connection.disconnected && !equal(connection.base, list));
}
