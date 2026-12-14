import { id, MAX_RECIPE_NOTES, mergeLists, type Ingredient, type ShoppingList } from './model';
import { observe, pending, read, update, type Connection } from './store';

type Cipher = { iv: string; data: string };
type Result = {
  ok: boolean;
  error?: string;
  revision: number;
  cipher: Cipher;
  role: Connection['role'];
  deviceToken: string;
  inviteToken: string;
  expiresAt: number;
  devices: { id: string; label: string; current: boolean }[];
};
type Access = Pick<Connection, 'projectId' | 'deviceToken'>;
type Encryption = Pick<Connection, 'projectId' | 'key'>;

const positive = (number: unknown) => typeof number === 'number' && Number.isFinite(number) && number > 0;

function validIngredient(item: Ingredient) {
  return item && typeof item === 'object' && typeof item.name === 'string'
    && ('grams' in item ? positive(item.grams) : (item.unit === 'ml' || item.unit === 'pcs') && positive(item.amount));
}

function validWorkspace(workspace: NonNullable<ShoppingList['mealflow']>) {
  return workspace && Array.isArray(workspace.recipes) && workspace.weeks
    && typeof workspace.weeks === 'object' && !Array.isArray(workspace.weeks)
    && workspace.recipes.every(recipe => recipe && typeof recipe.id === 'string' && typeof recipe.name === 'string'
      && positive(recipe.yieldPortions) && Array.isArray(recipe.ingredients)
      && recipe.ingredients.every(validIngredient)
      && (recipe.notes === undefined || (typeof recipe.notes === 'string' && recipe.notes.length <= MAX_RECIPE_NOTES)))
    && Object.entries(workspace.weeks).every(([date, week]) =>
      /^\d{4}-\d{2}-\d{2}$/.test(date) && week && typeof week.groceries === 'boolean' && Array.isArray(week.meals)
      && week.meals.every(meal => meal && typeof meal.id === 'string' && typeof meal.recipeId === 'string' && positive(meal.portions)));
}

function payloadVersions(list: ShoppingList) {
  const updatedRecipes = list.mealflow?.recipes.some(recipe => recipe.notes || recipe.ingredients.some(item => !('grams' in item)));
  const updatedContributions = list.contributions.some(source => source.ingredients.some(item => !('grams' in item)));
  return { payloadVersion: list.mealflow ? 2 : 1, minClientVersion: updatedRecipes || updatedContributions ? 3 : undefined };
}

const encode = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
const randomToken = () => encode(crypto.getRandomValues(new Uint8Array(32)));
const encryptionKey = (key: string) => crypto.subtle.importKey('raw', decode(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
const additionalData = (projectId: string) => new TextEncoder().encode(`korbklick:${projectId}:v1`);

async function encrypt(list: ShoppingList, config: Encryption): Promise<Cipher> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(config.key);
  const bytes = new TextEncoder().encode(JSON.stringify(list));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(config.projectId) }, key, bytes);
  return { iv: encode(iv), data: encode(new Uint8Array(encrypted)) };
}

async function decrypt(cipher: Cipher, config: Encryption): Promise<ShoppingList> {
  const key = await encryptionKey(config.key);
  const algorithm = { name: 'AES-GCM', iv: decode(cipher.iv), additionalData: additionalData(config.projectId) };
  const plaintext = await crypto.subtle.decrypt(algorithm, key, decode(cipher.data));
  const list = JSON.parse(new TextDecoder().decode(plaintext)) as ShoppingList;
  if (!list || typeof list.id !== 'string' || typeof list.name !== 'string' || !Array.isArray(list.manual)
    || !Array.isArray(list.contributions) || !list.checked || typeof list.checked !== 'object'
    || !list.contributions.every(source => source && typeof source.id === 'string'
      && Array.isArray(source.ingredients) && source.ingredients.every(validIngredient))
    || (list.mealflow !== undefined && !validWorkspace(list.mealflow))
    || (list.stores !== undefined && (!list.stores || typeof list.stores !== 'object' || Array.isArray(list.stores)
      || Object.values(list.stores).some(store => typeof store !== 'string')))) {
    throw new Error('invalid_list');
  }
  return list;
}

async function api(action: string, fields: Record<string, unknown>, access?: Access) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (access) headers.Authorization = `Bearer ${access.deviceToken}`;
  const prefix = import.meta.env.DEV ? '/app' : '';
  const response = await fetch(`${prefix}/api/korbklick.php`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, projectId: access?.projectId, clientVersion: 3, ...fields }),
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json() as Result;
  if (!result.ok && result.error !== 'revision_conflict') throw new Error(result.error ?? 'sync_failed');
  return result;
}

const withLock = <T>(key: string, task: () => Promise<T>): Promise<T> =>
  navigator.locks ? navigator.locks.request(`korbklick:${key}`, task) : task();

export async function connect(listId: string, label: string) {
  return withLock(listId, async () => {
    const state = read();
    const existing = state.connections[listId];
    if (existing) return existing;
    const list = state.lists.find(item => item.id === listId);
    if (!list) throw new Error('missing_list');
    const config: Connection = {
      projectId: randomToken(), key: randomToken(), deviceToken: randomToken(),
      revision: 1, role: 'owner', base: list,
    };
    const cipher = await encrypt(list, config);
    const result = await api('create', {
      projectId: config.projectId, deviceId: randomToken(), deviceToken: config.deviceToken,
      recoveryToken: randomToken(), label, cipher, ...payloadVersions(list),
    });
    config.revision = result.revision;
    if (!read().lists.some(item => item.id === listId)) {
      await api('delete', { confirmation: config.projectId }, config);
      throw new Error('missing_list');
    }
    update(current => { current.connections[listId] = config; });
    return config;
  });
}

export async function invite(listId: string, config: Connection) {
  // Publish an enabled workspace before issuing an invitation for it.
  for (let attempt = 0; attempt < 3; attempt++) {
    await syncList(listId, false);
    const state = read();
    const list = state.lists.find(item => item.id === listId);
    if (!list?.mealflow || state.connections[listId]?.base.mealflow) break;
    if (attempt === 2) throw new Error('workspace_sync_pending');
  }
  const result = await api('invite', {}, config);
  const url = new URL(location.href);
  url.search = '';
  url.hash = `join=${config.projectId}.${config.key}.${result.inviteToken}`;
  return { url: url.href, expiresAt: result.expiresAt, token: result.inviteToken };
}

export const cancelInvite = (config: Connection, inviteToken: string) => api('cancel-invite', { inviteToken }, config);
export const devices = async (config: Connection) => (await api('devices', {}, config)).devices;
export const revoke = (config: Connection, targetDeviceId: string) => api('revoke', { targetDeviceId }, config);

export async function join(payload: string, label: string) {
  const match = payload.match(/^([\w-]{43})\.([\w-]{43})\.([\w-]{48})$/);
  if (!match) throw new Error('invalid_invite');
  const [, projectId, key, inviteToken] = match;
  return withLock('join-' + projectId, async () => {
    const state = read();
    const existing = state.lists.find(list => {
      const connection = state.connections[list.id];
      return connection?.projectId === projectId && !connection.disconnected;
    });
    if (existing) {
      await syncList(existing.id, true);
      const current = read();
      const connected = current.lists.find(list => list.id === existing.id);
      const currentConnection = current.connections[existing.id];
      if (connected && currentConnection && !currentConnection.disconnected) {
        update(state => {
          state.activeList = connected.id;
          state.activeWorkspace = connected.mealflow ? connected.id : '';
        });
        return connected;
      }
    }
    const result = await api('redeem', { projectId, inviteToken, deviceId: randomToken(), label });
    const remote = await decrypt(result.cipher, { projectId, key });
    let local = remote;
    update(state => {
      // A detached local copy can coexist with a newly joined shared list.
      if (state.lists.some(list => list.id === remote.id)) local = { ...remote, id: id() };
      state.lists.push(local);
      state.activeList = local.id;
      state.activeWorkspace = local.mealflow ? local.id : '';
      state.connections[local.id] = {
        projectId, key, deviceToken: result.deviceToken,
        revision: result.revision, role: result.role, base: local,
      };
    });
    return local;
  });
}

export async function disconnect(listId: string) {
  await withLock(listId, async () => {
    const config = read().connections[listId];
    if (!config) return;
    if (!config.disconnected) {
      const owner = config.role === 'owner';
      await api(owner ? 'delete' : 'leave', owner ? { confirmation: config.projectId } : {}, config);
    }
    update(state => { delete state.connections[listId]; });
  });
}

async function syncList(listId: string, pull: boolean) {
  await withLock(listId, async () => {
    const state = read();
    const config = state.connections[listId];
    const list = state.lists.find(item => item.id === listId);
    if (!list || !config || config.disconnected) return;
    const dirty = pending(list, config);
    if (!dirty && !pull) return;
    try {
      const result = dirty
        ? await api('push', {
          baseRevision: config.revision, cipher: await encrypt(list, config), ...payloadVersions(list),
        }, config)
        : await api('pull', {}, config);
      const incoming = result.cipher && result.revision !== config.revision
        ? { ...await decrypt(result.cipher, config), id: listId }
        : null;
      if (!incoming && result.revision === config.revision && result.role === config.role) return;
      update(current => {
        const latest = current.connections[listId];
        const index = current.lists.findIndex(item => item.id === listId);
        if (index < 0 || !latest || latest.deviceToken !== config.deviceToken || latest.revision !== config.revision) return;
        if (incoming) current.lists[index] = mergeLists(config.base, current.lists[index], incoming);
        current.connections[listId] = {
          ...latest, revision: result.revision, role: result.role ?? latest.role,
          base: incoming ?? (dirty ? list : config.base),
        };
      });
    } catch (error) {
      if (!(error instanceof Error) || !['invalid_device', 'project_not_found'].includes(error.message)) throw error;
      update(current => {
        const latest = current.connections[listId];
        if (latest?.deviceToken === config.deviceToken) latest.disconnected = true;
      });
    }
  });
}

export function startSync(active: () => string, onStatus: (failed: boolean) => void, discoverWorkspaces = false) {
  let timer = 0;
  let running = false;
  let changedWhileRunning = false;
  let lastSelected = '';
  let nextDiscovery = 0;
  let discoveryIndex = 0;
  const schedule = () => {
    if (running) {
      changedWhileRunning = true;
      return;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(false), 350);
  };
  async function run(poll: boolean) {
    if (running) return;
    running = true;
    changedWhileRunning = false;
    try {
      const state = read();
      const selected = active();
      const pullSelected = poll || lastSelected !== selected;
      lastSelected = selected;
      let backgroundList = '';
      if (discoverWorkspaces && poll && Date.now() >= nextDiscovery) {
        nextDiscovery = Date.now() + 15000;
        const other = state.lists.filter(list => list.id !== selected && state.connections[list.id] && !state.connections[list.id].disconnected);
        if (other.length) backgroundList = other[discoveryIndex++ % other.length].id;
      }
      const shouldPull = (id: string) => (pullSelected && id === selected) || id === backgroundList;
      const targets = state.lists.filter(list => {
        const config = state.connections[list.id];
        return pending(list, config) || (shouldPull(list.id) && config && !config.disconnected);
      });
      const results = await Promise.allSettled(targets.map(list => syncList(list.id, shouldPull(list.id))));
      if (targets.some(list => list.id !== backgroundList)) {
        onStatus(results.some((result, index) => targets[index].id !== backgroundList && result.status === 'rejected'));
      }
    } catch {
      onStatus(true);
    } finally {
      running = false;
      if (changedWhileRunning) schedule();
    }
  }
  observe(schedule);
  window.addEventListener('online', () => void run(true));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void run(true);
  });
  window.setInterval(() => { if (!document.hidden) void run(true); }, 5000);
  void run(true);
}
