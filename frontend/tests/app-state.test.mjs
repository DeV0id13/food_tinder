import test from 'node:test';
import assert from 'node:assert/strict';
import {FoodTinderApp} from '../src/app.js';
import {ApiError} from '../src/api/errors.js';
import {InterfaceMotion} from '../src/utils/motion.js';
import {RealApi} from '../src/api/real-api.js';
import {makePlanDraft} from '../src/utils/plans.js';
import {setFavorites} from '../src/state/state.js';
import {readRoute, routeUrl} from '../src/utils/routes.js';

const userA = {authenticated: true, id: 1, email: 'a@example.com'};
const userB = {authenticated: true, id: 2, email: 'b@example.com'};
const guest = {authenticated: false, id: null, email: null};
const guestWorkspace = {authenticated: false, id: 99, email: null};
const networkError = () => new ApiError({type: 'network'});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

function recipePage(results = [], options = {}) {
  return {results, count: results.length, next: null, previous: null, ...options};
}

function savedPlan(id = 1, slots = []) {
  return {id, title: '', version: 1, start_date: '2026-11-20', duration_days: 3, enabled_meals: ['lunch'], slots};
}

function editSavedPlan(app, plan) {
  Object.assign(app.state, {
    view: 'plans', planMode: 'edit', activePlan: plan,
    activePlanId: plan.id, activePlanStatus: 'ready', planDraft: makePlanDraft(plan),
  });
}

function createApp(overrides = {}, browser) {
  const element = () => ({addEventListener() {}, innerHTML: ''});
  const dialog = Object.assign(new EventTarget(), {
    innerHTML: '',
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; },
  });
  const api = {
    getFeed: async () => ({count: 0, results: []}),
    getRecipes: async () => recipePage(),
    getFavorites: async () => [{id: 22}],
    getPlans: async () => [],
    getSession: async () => guest,
    getAccount: async () => ({first_name: 'Тест', last_name: '', email: userA.email}),
    logout: async () => guest,
    login: async () => userB,
    ...overrides,
  };
  const app = new FoodTinderApp({root: element(), dialog, toast: element(), api, browser});
  app.account.setSession(userA);
  app.messages = [];
  app.toast = (message) => app.messages.push(message);
  return app;
}

for (const resource of ['plan', 'shopping']) {
  for (const staleOutcome of ['success', 'network error', '403']) {
    test(`${resource}: ignore stale ${staleOutcome} when A → B resolves B → A`, async () => {
      const a = deferred();
      const b = deferred();
      let sessionReads = 0;
      const apiMethod = resource === 'plan' ? 'getPlan' : 'getShoppingList';
      const app = createApp({
        [apiMethod]: (id) => id === 1 ? a.promise : b.promise,
        getSession: async () => { sessionReads += 1; return guest; },
      });
      const select = async (id) => {
        if (resource === 'plan') {
          app.state.activePlanId = id;
          return app.plans.loadActivePlan();
        }
        app.state.shoppingPlanId = id;
        return app.shopping.loadShopping();
      };
      const pendingA = select(1);
      const pendingB = select(2);
      const resultB = resource === 'plan'
        ? {id: 2, start_date: '2026-10-16', duration_days: 1, enabled_meals: ['lunch'], slots: []}
        : {plan_id: 2, items: [{name: 'Рис', quantity: '100.000', unit: 'g'}]};
      b.resolve(resultB);
      await pendingB;
      if (staleOutcome === 'success') a.resolve(resource === 'plan' ? {id: 1} : {plan_id: 1, items: []});
      else a.reject(staleOutcome === '403' ? new ApiError({type: 'auth', status: 403}) : networkError());
      await pendingA;
      assert.deepEqual(resource === 'plan' ? app.state.activePlan : app.state.shopping, resultB);
      assert.equal(resource === 'plan' ? app.state.activePlanStatus : app.state.shoppingStatus, 'ready');
      assert.equal(app.state.error, null);
      assert.equal(app.state.session.id, userA.id);
      assert.equal(sessionReads, 0, 'A stale 403 must not trigger session reconciliation');
    });
  }
}

test('a newer request for the same plan wins even when the selection ID has not changed', async () => {
  const old = deferred();
  let calls = 0;
  const app = createApp({getPlan: () => ++calls === 1 ? old.promise : Promise.resolve({id: 1, slots: ['new']})});
  app.state.activePlanId = 1;
  const first = app.plans.loadActivePlan();
  await app.plans.loadActivePlan();
  old.resolve({id: 1, slots: ['old']});
  await first;
  assert.deepEqual(app.state.activePlan.slots, ['new']);
});

test('plan save and shopping export refuse a mismatch between displayed and selected data', async () => {
  const calls = [];
  const app = createApp(Object.fromEntries(['updatePlan', 'createPlan', 'deletePlan', 'downloadShoppingList']
    .map((key) => [key, async (...args) => calls.push({key, args})])));
  editSavedPlan(app, savedPlan(1));
  app.state.activePlanId = 2;
  app.state.shoppingStatus = 'ready';
  app.state.shoppingPlanId = 2;
  app.state.shopping = {plan_id: 1, items: []};
  await app.plans.savePlan();
  await app.plans.deletePlan(2);
  await app.shopping.exportShopping('csv');
  assert.deepEqual(calls, []);
});

test('plan save is bound to the open editor and blocks duplicate saves or navigation', async () => {
  const save = deferred();
  const calls = [];
  const app = createApp({
    updatePlan: (id) => { calls.push(id); return save.promise; },
    getPlan: () => assert.fail('Changed editor before the save finished'),
  });
  editSavedPlan(app, savedPlan(1));
  editTitle(app, 'Новая версия');
  const saving = app.plans.savePlan();
  await app.plans.savePlan();
  await app.plans.openPlanEditor('edit', 2);
  assert.equal(app.state.activePlanId, 1);
  save.resolve({...savedPlan(1), version: 2});
  await saving;
  assert.deepEqual(calls, [1]);
  assert.equal(app.state.planDraft.plan.version, 2);
});

for (const outcome of ['success', 'error']) {
  test(`late favorites ${outcome} from A cannot overwrite B after logout → login`, async () => {
    const delayedA = deferred();
    let reads = 0;
    const app = createApp({getFavorites: () => ++reads === 1 ? delayedA.promise : Promise.resolve([{id: 22}])});
    const oldRequest = app.recipes.loadFavorites();
    await app.account.logout();
    await app.account.login({email: userB.email, password: 'TestPassword_1'});
    const snapshot = structuredClone(app.state);
    if (outcome === 'success') delayedA.resolve([{id: 11}]);
    else delayedA.reject(new ApiError({type: 'auth', status: 403}));
    await oldRequest;
    assert.deepEqual(app.state, snapshot);
    assert.equal(app.state.session.id, userB.id);
    assert.deepEqual([...app.state.favoriteIds], [22]);
  });
}

for (const resource of ['plans', 'activePlan', 'shopping', 'feed']) {
  test(`${resource}: responses from a previous session are discarded`, async () => {
    const old = deferred();
    const methods = {plans: 'getPlans', activePlan: 'getPlan', shopping: 'getShoppingList', feed: 'getFeed'};
    const app = createApp({[methods[resource]]: () => old.promise});
    app.state.activePlanId = 1;
    app.state.shoppingPlanId = 1;
    const loaders = {
      plans: () => app.plans.loadPlans(),
      activePlan: () => app.plans.loadActivePlan(),
      shopping: () => app.shopping.loadShopping(),
      feed: () => app.recipes.loadFeed(),
    };
    const loading = loaders[resource]();
    app.account.setSession(guest, true);
    app.account.setSession(userB, true);
    const snapshot = structuredClone(app.state);
    old.resolve(resource === 'plans' ? [{id: 1}] : resource === 'feed' ? {results: [{id: 11}]} : {id: 1, plan_id: 1});
    await loading;
    assert.deepEqual(app.state, snapshot);
  });
}

test('re-login to the same user also invalidates old private requests', async () => {
  const old = deferred();
  const app = createApp({getFavorites: () => old.promise});
  const loading = app.recipes.loadFavorites();
  app.account.setSession(userA, true);
  setFavorites(app.state, [{id: 22}]);
  old.resolve([{id: 11}]);
  await loading;
  assert.deepEqual([...app.state.favoriteIds], [22]);
});

test('a delayed session check for an old 403 cannot clear a newer login', async () => {
  const session = deferred();
  const app = createApp({getSession: () => session.promise});
  const handling = app.handleError(new ApiError({type: 'auth', status: 403}));
  app.account.setSession(userB, true);
  session.resolve(guest);
  await handling;
  assert.equal(app.state.session.id, userB.id);
});

test('logout 204 clears private state even if the subsequent GET session fails', async () => {
  const calls = [];
  const client = {
    async request(path) {
      calls.push(path);
      if (path === 'auth/logout/') return null;
      if (path === 'auth/session/') throw networkError();
      return {results: []};
    },
  };
  const app = createApp();
  app.api = new RealApi(client);
  setFavorites(app.state, [{id: 11}]);
  app.state.plans = [{id: 1}];
  app.state.activePlan = {id: 1};
  app.state.shopping = {plan_id: 1, items: ['private']};
  await app.account.logout();
  assert.equal(app.state.session.authenticated, false);
  assert.equal(app.state.favorites, null);
  assert.equal(app.state.favoriteIds.size, 0);
  assert.equal(app.state.plans, null);
  assert.equal(app.state.activePlan, null);
  assert.equal(app.state.shopping, null);
  assert.equal(app.state.error.type, 'network');
  assert.ok(app.messages.includes('Вы вышли из аккаунта'));
  assert.deepEqual(calls.slice(0, 2), ['auth/logout/', 'auth/session/']);
});

test('a failed logout POST keeps the session and does not announce success', async () => {
  const app = createApp({logout: async () => { throw networkError(); }});
  setFavorites(app.state, [{id: 11}]);
  await app.account.logout();
  assert.equal(app.state.session.authenticated, true);
  assert.deepEqual([...app.state.favoriteIds], [11]);
  assert.equal(app.state.error.type, 'network');
  assert.deepEqual(app.messages, []);
});

test('logout clears private data immediately while optional session refresh is still pending', async () => {
  const refresh = deferred();
  const app = createApp({getSession: () => refresh.promise});
  setFavorites(app.state, [{id: 11}]);
  const logout = app.account.logout();
  await new Promise(setImmediate);
  assert.equal(app.state.session.authenticated, false);
  assert.equal(app.state.favorites, null);
  assert.match(app.root.innerHTML, /data-action="navigate" data-view="auth"[^>]*>\s*Войти<span class="nav-underline" aria-hidden="true"><\/span>\s*<\/button>/);
  refresh.resolve(guest);
  await logout;
});

test('shopping invalidation also discards an already pending response for the same plan', async () => {
  const old = deferred();
  const app = createApp({getShoppingList: () => old.promise});
  app.state.shoppingPlanId = 1;
  const loading = app.shopping.loadShopping();
  app.shopping.invalidateShopping();
  old.resolve({plan_id: 1, items: ['outdated']});
  await loading;
  assert.equal(app.state.shopping, null);
  assert.equal(app.state.shoppingStatus, 'idle');
});

for (const plansAfter of [[savedPlan(2)], []]) {
  test(`deleting a plan invalidates an in-flight shopping read with ${plansAfter.length} plans remaining`, async () => {
    const mutation = deferred();
    const stale = deferred();
    const reads = [];
    let deleted = false;
    const selected = plansAfter[0]?.id ?? null;
    const fresh = {plan_id: selected, items: [{name: 'Свежий список', quantity: '2', unit: 'pcs'}]};
    const app = createApp({
      deletePlan: async () => { await mutation.promise; deleted = true; },
      getPlans: async () => deleted ? plansAfter : [savedPlan(1), ...plansAfter],
      getShoppingList: (id) => {
        reads.push(id);
        return reads.length === 1 ? stale.promise : Promise.resolve(fresh);
      },
    });
    app.navigation.askConfirmation = async () => true;
    Object.assign(app.state, {
      initialLoading: false, view: 'plans', plans: [savedPlan(1), ...plansAfter],
      plansStatus: 'ready', shoppingPlanId: 1,
    });
    const deleting = app.plans.deletePlan(1);
    const navigating = app.navigation.navigate('shopping');
    await new Promise(setImmediate);
    assert.deepEqual(reads, [1]);
    mutation.resolve();
    await deleting;
    stale.resolve({plan_id: 1, items: [{name: 'Старый список', quantity: '1', unit: 'pcs'}]});
    await navigating;
    assert.equal(app.state.shoppingPlanId, selected);
    assert.equal(app.state.error, null);
    if (selected === null) {
      assert.deepEqual(reads, [1]);
      assert.equal(app.state.shopping, null);
      assert.match(app.root.innerHTML, /Сначала создайте рацион/);
    } else {
      assert.deepEqual(reads, [1, selected]);
      assert.deepEqual(app.state.shopping, fresh);
      assert.match(app.root.innerHTML, /Свежий список/);
      assert.doesNotMatch(app.root.innerHTML, /Рассчитываем покупки|Старый список/);
    }
  });
}

for (const outcome of ['success', '403']) {
  test(`recipe detail ignores late ${outcome} after dismissal and reopening`, async () => {
    const a = deferred();
    const b = deferred();
    let sessionReads = 0;
    const app = createApp({
      getRecipe: (id) => id === 1 ? a.promise : b.promise,
      getSession: async () => { sessionReads += 1; return guest; },
    });
    const old = app.recipes.openRecipeDetail(1);
    app.dialog.close();
    const next = app.recipes.openRecipeDetail(2);
    app.dialog.dispatchEvent(new Event('close'));
    b.resolve({title: 'Новый рецепт'});
    await next;
    assert.match(app.dialog.innerHTML, /Новый рецепт/);
    if (outcome === 'success') a.resolve({title: 'Старый рецепт'});
    else a.reject(new ApiError({type: 'auth', status: 403}));
    await old;
    assert.match(app.dialog.innerHTML, /Новый рецепт/);
    assert.doesNotMatch(app.dialog.innerHTML, /Старый рецепт|Рецепт не загрузился/);
    assert.equal(app.state.error, null);
    assert.equal(app.state.session.id, userA.id);
    assert.equal(sessionReads, 0);
  });
}

test('plans 404 is kept with its resource and a successful retry clears only that error', async () => {
  let calls = 0;
  const missing = new ApiError({type: 'not_found', status: 404});
  const app = createApp({getPlans: async () => {
    if (++calls === 1) throw missing;
    return [];
  }});
  await app.plans.loadPlans();
  assert.equal(app.state.plansError, missing);
  assert.equal(app.state.error, missing);
  assert.equal(app.state.plansStatus, 'error');
  await app.plans.loadPlans();
  assert.equal(app.state.plansError, null);
  assert.equal(app.state.error, null);
  assert.equal(app.state.plansStatus, 'ready');
  assert.deepEqual(app.state.plans, []);
});

test('liking a recipe refreshes favorites in the frontend', async () => {
  const calls = [];
  const app = createApp({
    swipe: async (id, action) => { calls.push({id, action}); },
    getFavorites: async () => [{id: 11, title: 'Борщ'}],
  });
  await app.recipes.swipe(11, 'like');
  assert.deepEqual(calls, [{id: 11, action: 'like'}]);
  assert.deepEqual([...app.state.favoriteIds], [11]);
  assert.ok(app.messages.includes('Добавлено в избранное'));
});

test('catalog search debounces and immediately invalidates an older response without replacing the input', async (t) => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const stale = deferred();
  const fresh = deferred();
  const calls = [];
  const app = createApp({getRecipes: (request) => {
    calls.push(request);
    return calls.length === 1 ? stale.promise : fresh.promise;
  }});
  app.state.catalogOffset = 30;
  const pending = app.recipes.loadCatalog();
  const results = {innerHTML: ''};
  const count = {textContent: ''};
  app.root.querySelector = (selector) => ({
    '[data-catalog-results]': results, '[data-catalog-count]': count,
  })[selector];
  for (const value of ['ом', 'омле', 'омлет']) {
    app.onInput({target: {dataset: {input: 'recipe-search'}, value}});
    t.mock.timers.tick(60);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
  stale.resolve(recipePage([{id: 1, title: 'Борщ'}]));
  await pending;
  assert.match(results.innerHTML, /Загружаем каталог/);
  t.mock.timers.tick(200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].query, 'омлет');
  assert.equal(calls[1].offset, 0);
  fresh.resolve(recipePage([{id: 2, title: 'Омлет с сыром'}]));
  await new Promise(setImmediate);
  assert.match(results.innerHTML, /Омлет с сыром/);
  assert.equal(count.textContent, 'Показано: 1–1 из 1');
  assert.equal(app.root.innerHTML, '');
});

test('catalog sends combined filters and clears user-specific results on session change', async () => {
  const requests = [];
  const app = createApp({getRecipes: async (request) => {
    requests.push(request);
    return recipePage([{id: 1, title: 'Суп с копчёностями'}]);
  }});
  app.state.view = 'recipes';
  app.onInput({target: {dataset: {input: 'recipe-search'}, value: '  СУП  '}});
  await app.onChange({target: {dataset: {change: 'catalog-meal'}, value: 'lunch'}});
  await app.onChange({target: {dataset: {change: 'catalog-time'}, value: '60'}});
  await app.onChange({target: {dataset: {change: 'catalog-sort'}, value: 'time'}});
  await app.onChange({target: {dataset: {change: 'catalog-favorites'}, checked: true}});
  const {query, meal, maxTime, favorites, sort} = requests.at(-1);
  assert.deepEqual({query, meal, maxTime, favorites, sort}, {query: 'СУП', meal: 'lunch', maxTime: 60, favorites: true, sort: 'time'});
  await app.navigation.navigate('feed');
  await app.navigation.navigate('recipes');
  assert.equal(requests.at(-1).favorites, true);
  app.account.setSession(userB);
  assert.equal(app.state.catalogFavoritesOnly, false);
  assert.equal(app.state.catalog, null);
  assert.equal(app.state.catalogMeal, 'lunch');
  await app.onClick({target: {closest: () => ({dataset: {action: 'reset-catalog'}})}});
  assert.deepEqual([app.state.catalogQuery, app.state.catalogMeal, app.state.catalogMaxTime, app.state.catalogSort], ['', '', 0, 'id']);
});

test('guests use the server for swipes and undo without restoring earlier hides', async () => {
  const hidden = new Set();
  const app = createApp({
    swipe: async (id, action) => { assert.equal(action, 'dislike'); hidden.add(id); return {undo_token: String(id)}; },
    undoSwipe: async (token) => hidden.delete(Number(token)),
    getFeed: async () => recipePage([1, 2, 3].filter(id => !hidden.has(id)).map(id => ({id, title: 'Блюдо'}))),
  });
  app.account.setSession(guestWorkspace);
  await app.recipes.loadFeed();
  await app.recipes.swipe(1, 'dislike');
  await app.recipes.swipe(2, 'dislike');
  await app.recipes.undoSwipe();
  assert.deepEqual([...hidden], [1]);
  assert.deepEqual(app.state.feed.results.map(({id}) => id), [2, 3]);
  assert.equal(app.state.lastSwipe, null);
});

test('successful undo refreshes the feed, applies the returned favorite and writes once', async () => {
  const pending = deferred();
  const calls = [];
  const recipe = {id: 3, title: 'Омлет'};
  let undone = false;
  const app = createApp({
    swipe: async () => ({undo_token: 'latest'}),
    undoSwipe: (token) => { calls.push(token); return pending.promise; },
    getFavorites: async () => assert.fail('Undo already returned the favorite state.'),
    getFeed: async () => ({results: undone ? [recipe] : []}),
  });
  await app.recipes.swipe(recipe.id, 'like');
  assert.ok(app.state.favoriteIds.has(recipe.id));
  const undo = app.recipes.undoSwipe();
  await app.recipes.undoSwipe();
  undone = true;
  pending.resolve({recipe_id: recipe.id, is_favorite: false, favorited_at: null});
  await undo;
  assert.deepEqual(calls, ['latest']);
  assert.deepEqual(app.state.feed.results, [recipe]);
  assert.equal(app.state.favoriteIds.size, 0);
  assert.equal(app.state.lastSwipe, null);
});

test('late swipe response from old session cannot create an undo action or reload private data', async () => {
  const pending = deferred();
  const app = createApp({
    swipe: () => pending.promise,
    getFavorites: () => assert.fail('Old user triggered a refresh'),
  });
  const swipe = app.recipes.swipe(11, 'like');
  app.account.setSession(userB);
  const snapshot = structuredClone(app.state);
  pending.resolve({undo_token: 'old'});
  await swipe;
  assert.deepEqual(app.state, snapshot);
});

function preparePicker(app, slot) {
  editSavedPlan(app, savedPlan(1, slot ? [slot] : []));
  app.state.favoritesStatus = 'ready';
  const fields = new Map();
  app.dialog.querySelector = (selector) => {
    if (!fields.has(selector)) fields.set(selector, {disabled: false, focus() {}});
    return fields.get(selector);
  };
  setFavorites(app.state, [
    {id: 5, title: 'Суп с чечевицей', cooking_time_minutes: 25, image_url: '/media/soup.webp', meal_types: ['lunch']},
    {id: 6, title: 'Омлет', cooking_time_minutes: 10, meal_types: ['breakfast']},
  ]);
}

test('visual picker stages the exact slot, rejects stale triggers and writes only with a plan save', async () => {
  const calls = [];
  const app = createApp({
    updatePlan: async (id, payload) => {
      calls.push([id, payload]);
      return {...app.state.planDraft.plan, version: 2};
    },
  });
  preparePicker(app);
  app.state.planDraft.generationServings = 4;
  app.plans.openSlotPicker(2, 1, 'lunch');
  assert.equal(app.dialog.open, false);
  app.plans.openSlotPicker(1, 1, 'lunch');
  assert.match(app.dialog.innerHTML, /Суп с чечевицей/);
  assert.match(app.dialog.innerHTML, /\/media\/soup.webp/);
  assert.match(app.dialog.innerHTML, /25 мин/);
  assert.match(app.dialog.innerHTML, /aria-label="Закрыть выбор блюда"/);
  assert.match(app.dialog.innerHTML, /min="1" max="20" step="1" value="4"/);
  assert.doesNotMatch(app.dialog.innerHTML, /Омлет/);
  app.onInput({target: {dataset: {input: 'picker-search'}, value: 'омлет'}});
  assert.match(app.dialog.querySelector('[data-picker-results]').innerHTML, /Ничего не найдено/);
  app.onInput({target: {dataset: {input: 'picker-search'}, value: 'СУП'}});
  await app.onChange({target: {dataset: {change: 'picker-recipe'}, value: '5'}});
  await app.plans.savePickedSlot(21);
  assert.equal(app.state.planDraft.plan.slots.length, 0);
  await app.plans.savePickedSlot(2);
  await app.plans.savePickedSlot(2);
  assert.equal(app.dialog.open, false);
  assert.equal(app.state.activePlan.slots.length, 0);
  assert.deepEqual(calls, []);
  await app.plans.savePlan();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 1);
  assert.deepEqual(calls[0][1].slots, [{day_index: 1, meal_type: 'lunch', recipe_id: 5, servings: 2}]);
});

test('a saved recipe removed from favorites remains editable without becoming a picker choice', async () => {
  const app = createApp();
  preparePicker(app, {day_index: 0, meal_type: 'lunch', recipe_id: 7, recipe_title: 'Щи', servings: 2});
  app.plans.openSlotPicker(1, 0, 'lunch');
  assert.match(app.dialog.innerHTML, /Текущее блюдо можно оставить/);
  assert.doesNotMatch(app.dialog.innerHTML, /value="7"/);
  await app.plans.savePickedSlot(3);
  assert.equal(app.state.planDraft.plan.slots[0].servings, 3);
  assert.equal(app.state.activePlan.slots[0].servings, 2);
});

test('purchase mutation is bound to the displayed plan and late results cannot affect another session', async () => {
  const pending = deferred();
  const calls = [];
  const app = createApp({
    setPurchased: (...args) => { calls.push(args); return pending.promise; },
    getShoppingList: () => assert.fail('Old mutation triggered a refresh'),
  });
  const item = {ingredient_id: 7, quantity: '10.000', quantity_version: 'v1', unit: 'g', purchased: false};
  Object.assign(app.state, {shoppingPlanId: 1, shoppingStatus: 'ready', shopping: {plan_id: 1, items: [item]}});
  await app.shopping.setPurchased(2, 7, true);
  const mutation = app.shopping.setPurchased(1, 7, true);
  assert.equal(app.state.shopping.items[0].purchased, true);
  assert.ok(app.state.shoppingPending.has(7));
  await app.shopping.setPurchased(1, 7, true);
  assert.deepEqual(calls, [[1, 7, {purchased: true, quantity_version: 'v1'}]]);
  app.account.setSession(userB);
  const snapshot = structuredClone(app.state);
  pending.resolve();
  await mutation;
  assert.deepEqual(app.state, snapshot);
});

test('purchase conflict refreshes amounts before another attempt', async () => {
  const item = {ingredient_id: 7, quantity: '10.000', quantity_version: 'v1', unit: 'g', purchased: false};
  const updated = {plan_id: 1, items: [{...item, quantity: '20.000', quantity_version: 'v2'}]};
  const app = createApp({
    setPurchased: async () => { throw new ApiError({status: 409}); },
    getShoppingList: async () => updated,
  });
  Object.assign(app.state, {shoppingPlanId: 1, shoppingStatus: 'ready', shopping: {plan_id: 1, items: [item]}});
  await app.shopping.setPurchased(1, 7, true);
  assert.deepEqual(app.state.shopping, updated);
  assert.equal(app.state.error, null);
  assert.match(app.messages[0], /Список покупок изменился/);
});

function createBrowser(path) {
  const browser = new EventTarget();
  const origin = 'https://foodtinder.test';
  const entry = (url, data) => ({url: new URL(url, origin), data});
  const entries = [entry(path)];
  let cursor = 0;
  Object.defineProperty(browser, 'location', {get: () => entries[cursor].url});
  const traverse = (offset) => {
    cursor += offset;
    browser.dispatchEvent(new Event('popstate'));
  };
  browser.history = {
    get state() { return entries[cursor].data; },
    pushState(data, _title, url) { entries.splice(++cursor, entries.length, entry(url, data)); },
    replaceState(data, _title, url) { entries[cursor] = entry(url ?? entries[cursor].url, data); },
    back() { traverse(-1); },
    forward() { traverse(1); },
    go(offset) { traverse(offset); },
  };
  const storage = new Map();
  browser.sessionStorage = {
    get length() { return storage.size; },
    key: (index) => [...storage.keys()][index],
    getItem: (key) => storage.get(key) ?? null,
    removeItem: (key) => storage.delete(key),
    setItem: (key, value) => storage.set(key, value),
  };
  return browser;
}

test('private direct links and reload wait for the session before loading the requested data', async () => {
  const browser = createBrowser('/shopping');
  const session = deferred();
  const calls = [];
  const plan = {id: 2, start_date: '2026-11-20', duration_days: 1, enabled_meals: ['lunch'], slots: []};
  const app = createApp({
    getSession: () => { calls.push('session'); return session.promise; },
    getPlans: async () => { calls.push('plans'); return [plan]; },
    getPlan: async () => plan,
    getShoppingList: async (id) => { calls.push('shopping'); return {plan_id: id, items: []}; },
    getFeed: () => assert.fail('Requested shopping, not feed'),
  }, browser);
  app.account.setSession(guest);
  const starting = app.start();
  assert.deepEqual(calls, ['session']);
  assert.equal(app.state.view, 'shopping');
  session.resolve(userA);
  await starting;
  assert.deepEqual(calls, ['session', 'plans', 'shopping']);
  assert.equal(app.state.shopping.plan_id, 2);
  assert.equal(browser.location.pathname, '/shopping');
});

test('guest direct links load their workspace, and sign-in replaces it with account data', async () => {
  const browser = createBrowser('/favorites');
  const favorites = [{id: 42, title: 'Сырники'}];
  let signedIn = false;
  const app = createApp({
    getSession: async () => guestWorkspace,
    getFavorites: async () => signedIn ? favorites : [],
    login: async () => { signedIn = true; return userB; },
  }, browser);
  await app.start();
  assert.equal(app.state.session.id, guestWorkspace.id);
  assert.match(app.root.innerHTML, /В избранном пусто/);
  await app.account.showAuth();
  assert.equal(browser.location.pathname + browser.location.search, '/account?next=favorites');
  await app.account.login({});
  assert.equal(browser.location.pathname, '/favorites');
  assert.equal(app.state.view, 'favorites');
  assert.deepEqual(app.state.favorites, favorites);
});

test('catalog URL restores filters across reload and browser history without an entry per edit', async () => {
  const browser = createBrowser('/');
  const catalog = [
    {id: 1, title: 'Суп с копчёностями', meal_types: ['lunch'], cooking_time_minutes: 45},
    {id: 2, title: 'Суп с грибами', meal_types: ['lunch'], cooking_time_minutes: 25},
  ];
  const api = {getSession: async () => userA, getRecipes: async ({favorites, offset}) => recipePage(
    favorites ? catalog.slice(0, 1) : catalog, {count: 60, next: offset ? null : "next", previous: offset ? "prev" : null},
  ), getFavorites: async () => catalog.slice(0, 1)};
  const app = createApp(api, browser);
  app.root.querySelector = () => null;
  await app.start();
  await app.navigation.navigate('recipes');
  app.onInput({target: {dataset: {input: 'recipe-search'}, value: 'копчен'}});
  await app.onChange({target: {dataset: {change: 'catalog-meal'}, value: 'lunch'}});
  await app.onChange({target: {dataset: {change: 'catalog-time'}, value: '60'}});
  await app.onChange({target: {dataset: {change: 'catalog-favorites'}, checked: true}});
  await app.recipes.changeCatalogPage(30);
  assert.equal(browser.location.searchParams.get('offset'), '30');
  const filteredUrl = browser.location.pathname + browser.location.search;
  assert.equal(browser.location.searchParams.get('favorites'), '1');
  const reloaded = createApp(api, createBrowser(filteredUrl));
  await reloaded.start();
  assert.equal(reloaded.state.view, 'recipes');
  assert.equal(reloaded.state.catalogQuery, 'копчен');
  assert.equal(reloaded.state.catalogMeal, 'lunch');
  assert.equal(reloaded.state.catalogMaxTime, 60);
  assert.equal(reloaded.state.catalogFavoritesOnly, true);
  assert.equal(reloaded.state.catalogOffset, 30);
  assert.match(reloaded.root.innerHTML, /Показано: 31–31 из 60/);
  await app.navigation.navigate('plans');
  browser.history.back();
  assert.equal(app.state.view, 'recipes');
  assert.equal(app.state.catalogQuery, 'копчен');
  assert.equal(app.state.catalogOffset, 30);
  browser.history.back();
  assert.equal(app.state.catalogOffset, 0);
  browser.history.back();
  assert.equal(app.state.view, 'feed');
  browser.history.forward();
  browser.history.forward();
  browser.history.forward();
  assert.equal(app.state.view, 'plans');
  await new Promise(setImmediate);
});

test('logout removes private data and back navigation shows sign-in without private API calls', async () => {
  const browser = createBrowser('/favorites');
  let authenticated = true;
  let reads = 0;
  const app = createApp({
    getSession: async () => authenticated ? userA : guest,
    getFavorites: async () => { reads += 1; return [{id: 10, title: 'Личный рецепт'}]; },
    logout: async () => { authenticated = false; return guest; },
  }, browser);
  await app.start();
  assert.match(app.root.innerHTML, /Личный рецепт/);
  await app.navigation.navigate('auth');
  await app.account.logout();
  assert.equal(browser.location.pathname, '/');
  browser.history.back();
  assert.equal(browser.location.pathname, '/favorites');
  assert.equal(reads, 1);
  assert.match(app.root.innerHTML, /Не удалось открыть гостевое пространство/i);
  assert.doesNotMatch(app.root.innerHTML, /Личный рецепт/);
  assert.equal(app.state.favoriteIds.size, 0);
});

test('returning to plans shows loading before any stale slot buttons can be used', async () => {
  const plans = deferred();
  const app = createApp({getPlans: () => plans.promise});
  const plan = {
    id: 1, start_date: '2026-11-20', duration_days: 1, enabled_meals: ['lunch'], slots: [],
  };
  Object.assign(app.state, {
    initialLoading: false, plans: [plan], plansStatus: 'ready',
    activePlan: plan, activePlanId: plan.id, activePlanStatus: 'ready',
  });
  const navigating = app.navigation.navigate('plans');
  assert.match(app.root.innerHTML, /Загружаем рационы/);
  assert.doesNotMatch(app.root.innerHTML, /Выбрать блюдо/);
  plans.resolve([]);
  await navigating;
});

test('swipe clock updates in place, replaces the old deadline and expires on visibility change', async (t) => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const browser = createBrowser('/');
  browser.document = Object.assign(new EventTarget(), {hidden: false});
  browser.matchMedia = () => ({matches: true});
  const calls = [];
  const app = createApp({
    swipe: async (id) => { calls.push(id); return {undo_token: String(id)}; },
    undoSwipe: () => assert.fail('An expired undo must not call the server'),
  }, browser);
  app.account.setSession(guestWorkspace);
  app.state.initialLoading = false;
  let now = 0;
  app.now = () => now;
  let removed = 0;
  const number = {parentElement: {style: {setProperty() {}}}};
  const description = {};
  const nodes = {
    '[data-swipe-seconds]': number, '[data-swipe-description]': description,
    '[data-swipe-notice]': {remove() { removed++; }, contains: () => false},
  };
  app.root.querySelector = (selector) => app.state.lastSwipe ? nodes[selector] : null;

  await app.recipes.swipe(1, 'dislike');
  assert.equal(number.textContent, 5);
  const html = app.root.innerHTML;
  now = 1000;
  t.mock.timers.tick(1000);
  assert.equal(number.textContent, 4);
  assert.match(description.textContent, /4 сек/);
  assert.equal(app.root.innerHTML, html);

  await app.recipes.swipe(2, 'dislike');
  browser.document.hidden = true;
  now = 5000;
  browser.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(number.textContent, 1);
  now = 6000;
  browser.document.hidden = false;
  browser.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(removed, 1);
  assert.equal(app.state.lastSwipe, null);
  await app.recipes.undoSwipe();
  assert.deepEqual(calls, [1, 2]);
});

test('a late server rejection removes undo and refreshes both collections', async () => {
  let refreshed = 0;
  const app = createApp({
    swipe: async () => ({undo_token: 'current', undo_remaining_ms: 4800}),
    undoSwipe: async () => { throw new ApiError({status: 409}); },
    getFeed: async () => { refreshed++; return {results: []}; },
    getFavorites: async () => { refreshed++; return []; },
  });
  await app.recipes.swipe(1, 'like');
  await app.recipes.undoSwipe();
  assert.equal(refreshed, 3);
  assert.equal(app.state.lastSwipe, null);
  assert.match(app.messages.at(-1), /уже нельзя отменить/);
});

test('network time consumes the undo window before the notice is offered', async () => {
  for (const delay of [2550, 5200]) {
    let time = 10_000;
    const app = createApp({
      swipe: async () => {
        time += delay;
        return {undo_token: 'slow', undo_remaining_ms: 4900};
      },
    });
    app.now = () => time;
    await app.recipes.swipe(1, 'dislike');
    assert.equal(app.state.lastSwipe?.deadline, delay < 4900 ? 14_900 : undefined);
  }
});

test('favorite filters survive reload and removing a bookmark updates the count without another read', async () => {
  const browser = createBrowser('/favorites?q=%D0%B5%D0%B6&meal=lunch&time=30&sort=time');
  const recipes = [
    {id: 1, title: 'Ёжики', meal_types: ['lunch'], cooking_time_minutes: 28},
    {id: 2, title: 'Ёжики с рисом', meal_types: ['lunch'], cooking_time_minutes: 17},
    ...Array.from({length: 101}, (_, index) => ({
      id: index + 3, title: 'Ёжики', cooking_time_minutes: 31, meal_types: ['lunch'],
    })),
  ];
  let reads = 0;
  const app = createApp({
    getSession: async () => userA,
    getFavorites: async () => { reads++; return recipes; },
    setFavorite: async (id, value) => assert.deepEqual([id, value], [2, false]),
  }, browser);
  await app.start();
  assert.match(app.root.innerHTML, /Показано: 1–2 из 2/);
  assert.ok(app.root.innerHTML.indexOf('Ёжики с рисом') < app.root.innerHTML.lastIndexOf('Ёжики'));
  await app.recipes.toggleFavorite(2);
  assert.match(app.root.innerHTML, /Показано: 1–1 из 1/);
  assert.doesNotMatch(app.root.innerHTML, /Ёжики с рисом/);
  assert.equal(reads, 1);
  assert.equal(browser.location.searchParams.get('sort'), 'time');
});

test('new plan stays local until explicit save and survives a failed save with the same creation key', async () => {
  const browser = createBrowser('/plans');
  const attempts = [];
  const app = createApp({
    getSession: async () => userA,
    createPlan: async (payload) => {
      attempts.push(payload);
      if (attempts.length === 1) throw networkError();
      return {...payload, id: 9, version: 1};
    },
  }, browser);
  await app.start();
  await app.plans.openPlanEditor('new');
  app.onInput({target: {dataset: {input: 'plan-title'}, value: 'План на праздник'}});
  await app.onChange({target: {dataset: {change: 'plan-date'}, value: '2027-04-05'}});
  assert.match(app.root.innerHTML, /Есть несохранённые изменения/);
  assert.deepEqual(attempts, []);
  await app.plans.savePlan();
  assert.equal(browser.location.search, '?draft=new');
  assert.equal(app.state.planDraft.dirty, true);
  assert.equal(app.state.error.type, 'network');
  assert.equal(app.plans.planDrafts.get(userA.id, null).plan.title, 'План на праздник');
  await app.plans.savePlan();
  assert.equal(browser.location.search, '?plan_id=9');
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(app.plans.planDrafts.get(userA.id, null), null);
  assert.match(app.root.innerHTML, /Сохранено/);
});

test('unsaved navigation can be canceled and an accepted Back keeps the draft for Forward', async () => {
  const browser = createBrowser('/plans');
  const api = {getSession: async () => userA, getPlan: async () => savedPlan(),
    getPlans: async () => [savedPlan()]};
  const app = createApp(api, browser);
  await app.start();
  await app.plans.openPlanEditor('edit', 1);
  app.onInput({target: {dataset: {input: 'plan-title'}, value: 'Мой черновик'}});
  const reload = new Event('beforeunload', {cancelable: true});
  assert.equal(browser.dispatchEvent(reload), false);
  browser.history.back();
  assert.match(app.dialog.innerHTML, /Сохранить и перейти/);
  assert.equal(app.dialog.open, true);
  assert.equal(browser.location.search, '?plan_id=1');
  assert.equal(app.state.planDraft.plan.title, 'Мой черновик');
  app.dialog.dispatchEvent(new Event('cancel', {cancelable: true}));
  assert.equal(app.dialog.open, false);
  browser.history.back();
  await app.navigation.resolveNavigationDecision(false);
  assert.equal(browser.location.search, '');
  await new Promise(setImmediate);
  assert.match(app.root.innerHTML, /Продолжить черновик/);
  browser.history.forward();
  await new Promise(setImmediate);
  assert.equal(browser.location.search, '?plan_id=1');
  assert.equal(app.state.planDraft.plan.title, 'Мой черновик');
});

test('duplicate keeps active source recipes outside favorites, omits inactive recipes and clears private drafts on account change', async () => {
  const source = savedPlan(1, [
    {day_index: 0, meal_type: 'lunch', recipe_id: 2, recipe_title: 'Суп', servings: 3,
      recipe_is_active: true, recipe_meal_types: ['lunch']},
    {day_index: 1, meal_type: 'lunch', recipe_id: 3, recipe_title: 'Личный рецепт', servings: 1,
      recipe_is_active: true, recipe_meal_types: ['lunch']},
    {day_index: 2, meal_type: 'lunch', recipe_id: 4, recipe_title: 'Неактивный рецепт', servings: 1,
      recipe_is_active: false, recipe_meal_types: ['lunch']},
  ]);
  const browser = createBrowser('/plans');
  const app = createApp({
    getSession: async () => userA, getPlans: async () => [source], getPlan: async () => source,
    getFavorites: async () => [{id: 2, meal_types: ['lunch']}],
    createPlan: () => assert.fail('Duplication created a plan before Save'),
  }, browser);
  await app.start();
  await app.plans.duplicatePlan(1);
  assert.equal(browser.location.search, '?draft=new');
  assert.deepEqual(app.state.planDraft.plan.slots, source.slots.slice(0, 2));
  assert.equal(app.state.planDraft.duplicateFrom, source.id);
  assert.match(app.root.innerHTML, /Пропущено блюд · 1/);
  assert.match(app.root.innerHTML, /2 из 3 приёмов пищи заполнено/);
  assert.equal(browser.sessionStorage.length, 1);
  app.account.setSession(userB);
  app.render();
  assert.equal(browser.sessionStorage.length, 0);
  assert.equal(app.state.planDraft, null);
  assert.doesNotMatch(app.root.innerHTML, /Личный рецепт/);
});

test('shopping uses the same decision and preserves the draft and selected plan', async () => {
  const original = savedPlan(2);
  const browser = createBrowser('/plans?plan_id=2');
  const shoppingReads = [];
  const app = createApp({
    getSession: async () => userA, getPlan: async () => original,
    getPlans: async () => [savedPlan(9), original],
    updatePlan: () => assert.fail('Discard sent an editor write'),
    getShoppingList: async (id) => { shoppingReads.push(id); return {plan_id: id, items: []}; },
  }, browser);
  await app.start();
  app.onInput({target: {dataset: {input: 'plan-title'}, value: 'Останется в черновике'}});
  await app.shopping.openPlanShopping(2);
  assert.equal(app.state.view, 'plans');
  assert.match(app.dialog.innerHTML, /Сохранить и перейти/);
  assert.deepEqual(shoppingReads, []);
  await app.navigation.resolveNavigationDecision(false);
  assert.equal(browser.location.pathname + browser.location.search, '/shopping?plan_id=2');
  assert.deepEqual(shoppingReads, [2]);
  browser.history.back();
  await new Promise(setImmediate);
  assert.equal(app.state.planDraft.plan.title, 'Останется в черновике');
});

test('shortening a draft asks before dropping occupied days and keeps saved slots untouched', async () => {
  const original = savedPlan(1, [
    {day_index: 0, meal_type: 'lunch', recipe_id: 5, servings: 1},
    {day_index: 2, meal_type: 'lunch', recipe_id: 6, servings: 2},
  ]);
  const app = createApp({updatePlan: () => assert.fail('Changing duration sent a write')});
  app.state.initialLoading = false;
  editSavedPlan(app, original);
  const duration = {dataset: {change: 'plan-duration'}, value: '1'};
  app.navigation.askConfirmation = async () => false;
  await app.onChange({target: duration});
  assert.equal(app.state.planDraft.plan.duration_days, 3);
  app.navigation.askConfirmation = async (warning) => {
    assert.match(warning, /удалены блюда · 1/);
    return true;
  };
  await app.onChange({target: duration});
  assert.equal(app.state.planDraft.plan.duration_days, 1);
  assert.deepEqual(app.state.planDraft.plan.slots, original.slots.slice(0, 1));
  assert.equal(app.state.activePlan.slots.length, 2);
  assert.match(app.root.innerHTML, /1 из 1 приёмов пищи заполнено/);
});

test('auto-fill uses favorites only, fills draft without any writes and respects selected servings', async () => {
  const browser = createBrowser('/plans');
  const favorites = [
    {id: 4, title: 'Рис', meal_types: ['lunch'], image_url: '/media/4.webp'},
    {id: 5, title: 'Рагу', meal_types: ['lunch'], image_url: '/media/5.webp'},
    {id: 6, title: 'Суп', meal_types: ['lunch'], image_url: '/media/6.webp'},
  ];
  const app = createApp({
    getSession: async () => userA,
    getFavorites: async () => favorites,
    createPlan: () => assert.fail('Generation must not write to PostgreSQL'),
    updatePlan: () => assert.fail('Generation must not update an existing plan'),
  }, browser);
  await app.start();
  await app.plans.openPlanEditor('new');
  const draft = app.state.planDraft;
  draft.plan.enabled_meals = ['lunch'];
  draft.generationServings = 3;
  await app.plans.autoFillPlan();
  assert.equal(app.state.planDraft, draft);
  assert.equal(draft.plan.slots.length, 3);
  assert.deepEqual(new Set(draft.plan.slots.map(({recipe_id}) => recipe_id)), new Set([4, 5, 6]));
  assert.ok(draft.plan.slots.every(({servings}) => servings === 3));
  assert.equal(draft.dirty, true);
  assert.match(app.root.innerHTML, /Есть несохранённые изменения/);
  assert.equal(app.plans.planDrafts.get(userA.id, null).plan.slots.length, 3);
});

test('auto-fill refuses to overwrite existing draft without confirmation and keeps previous selection', async () => {
  const app = createApp({getFavorites: async () => [
    {id: 5, title: 'Рагу', meal_types: ['lunch']},
    {id: 6, title: 'Суп', meal_types: ['lunch']},
  ]});
  app.state.initialLoading = false;
  app.state.view = 'plans';
  app.state.planMode = 'edit';
  app.state.activePlanId = 8;
  app.state.activePlanStatus = 'ready';
  const draft = makePlanDraft({
    id: 8, version: 1, title: '', duration_days: 1, start_date: '2026-11-20',
    enabled_meals: ['lunch'], slots: [
      {day_index: 0, meal_type: 'lunch', recipe_id: 5, recipe_title: 'Рагу', servings: 2},
    ],
  });
  app.state.planDraft = draft;
  app.navigation.askConfirmation = async () => false;
  await app.plans.autoFillPlan({replace: true});
  assert.equal(draft.plan.slots[0].recipe_id, 5);
  app.navigation.askConfirmation = async () => true;
  await app.plans.autoFillPlan({replace: true});
  assert.equal(draft.plan.slots[0].recipe_id, 6);
  assert.equal(draft.dirty, true);
});

test('account data forms use API without changing auth status and clear after logout', async () => {
  const app = createApp({
    getAccount: async () => ({first_name: 'Саша', last_name: '', email: userA.email}),
    updateAccount: async ({first_name, last_name}) => ({first_name, last_name, email: userA.email}),
    changeEmail: async ({email, current_password}) => {
      assert.equal(current_password, 'Valid_pass123');
      return {first_name: 'Саша', last_name: 'Иванов', email};
    },
  });
  app.state.initialLoading = false;
  app.state.view = 'auth';
  await app.account.loadAccount();
  assert.match(app.root.innerHTML, /Личные данные/);
  await app.account.updateAccountNames({first_name: 'Саша', last_name: 'Иванов'});
  assert.equal(app.state.account.last_name, 'Иванов');
  await app.account.updateAccountEmail({email: 'new@example.com', current_password: 'Valid_pass123'});
  assert.equal(app.state.session.email, 'new@example.com');
  assert.equal(app.state.session.id, userA.id);
  app.account.setSession(guest);
  assert.equal(app.state.account, null);
  assert.equal(app.state.accountStatus, 'idle');
});

test('registration sends first name and immediately promotes the same guest owner', async () => {
  let payload;
  const app = createApp({register: async (value) => {
    payload = value;
    return {authenticated: true, id: guestWorkspace.id, email: value.email, first_name: value.first_name};
  }});
  app.account.setSession(guestWorkspace);
  app.state.view = 'auth';
  await app.account.register({first_name: 'Алиса', email: 'alice@example.com', password: 'Valid_pass123'});
  assert.equal(payload.first_name, 'Алиса');
  assert.deepEqual(app.state.session, {authenticated: true, id: guestWorkspace.id, email: 'alice@example.com'});
  assert.equal(app.state.registeredEmail, '');
});

function editTitle(app, value) {
  app.onInput({target: {dataset: {input: 'plan-title'}, value}});
}

function unloadIsBlocked(browser) {
  return !browser.dispatchEvent(new Event('beforeunload', {cancelable: true}));
}

test('beforeunload is registered exactly while the active draft is dirty, including after reload', async () => {
  const browser = createBrowser('/plans?plan_id=1');
  const original = savedPlan();
  const api = {getSession: async () => userA, getPlan: async () => original,
    updatePlan: async (_, data) => ({...original, ...data, version: 2})};
  const app = createApp(api, browser);
  await app.start();
  assert.equal(unloadIsBlocked(browser), false);
  editTitle(app, 'Первая правка');
  assert.equal(unloadIsBlocked(browser), true);
  editTitle(app, '');
  assert.equal(unloadIsBlocked(browser), false);
  editTitle(app, 'Последняя правка');
  const reloaded = createApp(api, browser);
  // A real reload removes listeners attached to the old document.
  browser.removeEventListener('beforeunload', app.navigation.confirmUnload);
  await reloaded.start();
  assert.match(reloaded.root.innerHTML, /Восстановлен несохранённый черновик/);
  assert.equal(reloaded.state.planDraft.plan.title, 'Последняя правка');
  assert.equal(unloadIsBlocked(browser), true);
  await reloaded.plans.savePlan();
  assert.equal(unloadIsBlocked(browser), false);
  assert.match(reloaded.root.innerHTML, /Сохранено/);
  editTitle(reloaded, 'Удаляемая правка');
  const discarding = reloaded.plans.discardDraft();
  assert.match(reloaded.dialog.innerHTML, /Удалить несохранённые изменения/);
  await reloaded.onClick({target: {closest: () => ({dataset: {action: 'accept-confirmation'}})}});
  await discarding;
  assert.equal(unloadIsBlocked(browser), false);
  assert.equal(reloaded.plans.planDrafts.get(userA.id, 1), null);
});

test('new drafts restore after reload without opening a new plan or changing the creation key', async () => {
  const browser = createBrowser('/plans?draft=new');
  const api = {getSession: async () => userA, createPlan: () => assert.fail('Reload sent a plan write')};
  const app = createApp(api, browser);
  await app.start();
  editTitle(app, 'Новый черновик после обновления');
  const key = app.state.planDraft.creationKey;
  const reloaded = createApp(api, browser);
  await reloaded.start();
  assert.match(reloaded.root.innerHTML, /Восстановлен несохранённый черновик/);
  assert.equal(reloaded.state.planDraft.plan.title, 'Новый черновик после обновления');
  assert.equal(reloaded.state.planDraft.creationKey, key);
});

for (const [count, view, options] of [
  [1, 'feed'], [2, 'recipes'], [5, 'favorites'], [5, 'auth'], [5, 'plans', {planMode: 'list'}],
  [5, 'plans', {planMode: 'edit', planId: 2}], [5, 'shopping', {shoppingPlanId: 1}],
]) {
  test(`after ${count} edits, ${view} uses one dialog and keeps all changes without a write`, async () => {
    const browser = createBrowser('/plans?plan_id=1');
    browser.confirm = () => assert.fail('Internal navigation opened a system dialog');
    const api = {
      getSession: async () => userA, getPlan: async (id) => savedPlan(id), getPlans: async () => [savedPlan()],
      getRecipes: async () => recipePage(), getShoppingList: async (id) => ({plan_id: id, items: []}),
      updatePlan: () => assert.fail('Leaving without saving sent a plan write'),
    };
    const app = createApp(api, browser);
    await app.start();
    for (let i = 1; i <= count; i++) editTitle(app, `Правка ${i}`);
    await app.navigation.navigate(view, options);
    await app.navigation.navigate('feed');
    assert.equal(app.navigation.navigationDecision.destination.view, view);
    assert.equal(app.dialog.open, true);
    assert.equal(browser.location.search, '?plan_id=1');
    await app.navigation.resolveNavigationDecision(false);
    assert.equal(app.dialog.open, false);
    assert.equal(app.state.view, view);
    assert.equal(app.plans.planDrafts.get(userA.id, 1).plan.title, `Правка ${count}`);
    assert.equal(unloadIsBlocked(browser), false);
  });
}

for (const error of [networkError(), new ApiError({status: 409}), new ApiError({status: 403, type: 'auth'}),
  new ApiError({status: 400, type: 'validation'})]) {
  test(`save and leave error (${error.status || error.type}) keeps route, undoable content and storage`, async () => {
    const browser = createBrowser('/plans?plan_id=1');
    const write = deferred();
    let writes = 0;
    const app = createApp({getSession: async () => userA, getPlan: async () => savedPlan(),
      updatePlan: () => { writes++; return write.promise; }}, browser);
    await app.start();
    editTitle(app, 'Мой рацион');
    await app.navigation.navigate('auth');
    const choosing = app.navigation.resolveNavigationDecision(true);
    await app.navigation.resolveNavigationDecision(true);
    await app.navigation.navigate('feed');
    assert.equal(writes, 1);
    assert.match(app.root.innerHTML, /Сохраняем рацион…/);
    write.reject(error);
    await choosing;
    assert.equal(browser.location.pathname + browser.location.search, '/plans?plan_id=1');
    assert.equal(app.state.planDraft.plan.title, 'Мой рацион');
    assert.equal(app.plans.planDrafts.get(userA.id, 1).plan.title, 'Мой рацион');
    assert.ok(app.state.error);
    await app.navigation.navigate('recipes');
    assert.equal(app.dialog.open, true);
  });
}

test('save and leave creates a new plan before opening its shopping list', async () => {
  const browser = createBrowser('/plans?draft=new');
  const app = createApp({
    getSession: async () => userA, getPlans: async () => [savedPlan(8)],
    createPlan: async (payload) => ({...payload, id: 8, version: 1}),
    getShoppingList: async (id) => ({plan_id: id, items: []}),
  }, browser);
  await app.start();
  editTitle(app, 'Поход за продуктами');
  await app.navigation.navigate('shopping');
  assert.match(app.dialog.innerHTML, /Покупки доступны после сохранения/);
  assert.doesNotMatch(app.dialog.innerHTML, /Перейти без сохранения/);
  await app.navigation.resolveNavigationDecision(true);
  assert.equal(browser.location.pathname + browser.location.search, '/shopping?plan_id=8');
  assert.equal(app.state.shopping.plan_id, 8);
  assert.equal(app.plans.planDrafts.get(userA.id, null), null);
});

test('transfer and undo use draft storage, older transfers cannot overwrite new edits', async () => {
  const browser = createBrowser('/plans?plan_id=1');
  const recipe = {id: 10, title: 'Рагу', meal_types: ['lunch'], image_url: '/media/10.webp'};
  const update = [];
  const app = createApp({getSession: async () => userA, getPlan: async () => savedPlan(),
    getFavorites: async () => [recipe],
    updatePlan: async (id, payload) => {
      update.push(payload);
      return {...payload, id, version: 2};
    },
  }, browser);
  await app.start();
  const source = {type: 'favorite', recipe_id: recipe.id};
  const lunch = {day_index: 0, meal_type: 'lunch'};
  const add = () => app.plans.applyTransfer(app.plans.transferSource(source), lunch);
  assert.equal(add().result, 'added');
  assert.equal(unloadIsBlocked(browser), true);
  assert.equal(app.plans.planDrafts.get(userA.id, 1).plan.slots[0].recipe_id, 10);
  assert.deepEqual(update, []);
  app.plans.undoTransfer();
  assert.equal(unloadIsBlocked(browser), false);
  assert.deepEqual(app.state.planDraft.plan.slots, []);
  assert.equal(add().result, 'added');
  const previousContext = app.plans.transferSource(source);
  editTitle(app, 'Новая правка');
  app.plans.undoTransfer();
  assert.equal(app.state.planDraft.plan.slots.length, 1);
  assert.equal(app.plans.applyTransfer(previousContext, {...lunch, day_index: 1}).result, 'blocked');
  assert.deepEqual(update, []);
  await app.plans.savePlan();
  assert.equal(update.length, 1);
  assert.deepEqual(update[0].slots, [{...lunch, recipe_id: 10, servings: 1}]);
});

test('session switch cancels the dialog and cannot commit a destination for the old user', async () => {
  const browser = createBrowser('/plans?plan_id=1');
  const app = createApp({getSession: async () => userA, getPlan: async () => savedPlan()}, browser);
  await app.start();
  editTitle(app, 'Первый аккаунт');
  await app.navigation.navigate('recipes');
  assert.equal(app.dialog.open, true);
  app.account.setSession(userB);
  await app.navigation.resolveNavigationDecision(false);
  assert.equal(app.dialog.open, false);
  assert.equal(app.state.view, 'plans');
  assert.equal(app.plans.planDrafts.get(userA.id, 1), null);
  assert.equal(unloadIsBlocked(browser), false);
});

test('Forward asks before leaving a dirty plan and replays the original destination once', async () => {
  const browser = createBrowser('/plans?plan_id=1');
  const app = createApp({
    getSession: async () => userA,
    getPlan: async (id) => savedPlan(id),
    getRecipes: async () => recipePage(),
    updatePlan: async (id, data) => ({...savedPlan(id), ...data, version: 2}),
  }, browser);
  await app.start();
  await app.navigation.navigate('recipes');
  browser.history.back();
  await new Promise(setImmediate);
  editTitle(app, 'Сохранить перед переходом вперёд');
  browser.history.forward();
  assert.equal(browser.location.search, '?plan_id=1');
  assert.equal(app.dialog.open, true);
  browser.history.forward();
  assert.equal(browser.location.search, '?plan_id=1');
  await app.navigation.resolveNavigationDecision(true);
  assert.equal(browser.location.pathname, '/recipes');
  assert.equal(app.dialog.open, false);
  browser.history.back();
  assert.equal(browser.location.search, '?plan_id=1');
});

test('a stale auto-fill response cannot replace later changes to editor settings', async () => {
  const read = deferred();
  const app = createApp({getFavorites: () => read.promise});
  editSavedPlan(app, savedPlan());
  const generating = app.plans.autoFillPlan();
  await app.plans.changePlanSettings({dataset: {change: 'plan-duration'}, value: '1'});
  read.resolve([{id: 4, title: 'Суп', meal_types: ['lunch']}]);
  await generating;
  assert.equal(app.state.planDraft.plan.duration_days, 1);
  assert.deepEqual(app.state.planDraft.plan.slots, []);
});

test('session expiry protects the draft until the original account signs in again', async () => {
  const browser = createBrowser('/plans?plan_id=1');
  const app = createApp({getSession: async () => userA, getPlan: async () => savedPlan()}, browser);
  await app.start();
  editTitle(app, 'Черновик после истечения сессии');
  app.account.setSession(guest);
  assert.equal(app.state.planDraft, null);
  assert.equal(unloadIsBlocked(browser), false);
  assert.equal(app.plans.planDrafts.get(userA.id, 1).plan.title, 'Черновик после истечения сессии');
  app.account.setSession(userA);
  await app.plans.openPlanEditor('edit', 1);
  assert.equal(app.state.planDraft.plan.title, 'Черновик после истечения сессии');
  assert.equal(app.state.restoredDraft, true);
});

test('catalog size resets the page, survives reload and browser history, and retains filters', async () => {
  const browser = createBrowser('/recipes?q=суп&limit=60&offset=60');
  const requests = [];
  const api = {getRecipes: async (request) => {
    requests.push(request);
    return recipePage([{id: 1, title: 'Суп'}], {count: 400});
  }};
  const app = createApp(api, browser);
  await app.start();
  assert.equal(app.state.catalogPageSize, 60);
  assert.equal(requests.at(-1).offset, 60);
  await app.onChange({target: {dataset: {change: 'catalog-page-size'}, value: '120'}});
  assert.equal(app.state.catalogOffset, 0);
  assert.equal(browser.location.searchParams.get('limit'), '120');
  assert.equal(requests.at(-1).query, 'суп');
  assert.equal(requests.at(-1).pageSize, 120);
  await app.recipes.changeCatalogPage(240);
  await app.onChange({target: {dataset: {change: 'catalog-page-size'}, value: 'all'}});
  assert.equal(app.state.catalogOffset, 0);
  assert.equal(browser.location.searchParams.get('limit'), 'all');
  assert.equal(browser.location.searchParams.has('offset'), false);
  assert.equal(requests.at(-1).pageSize, 'all');
  const reloaded = createApp(api, createBrowser('/recipes?limit=all&offset=120'));
  await reloaded.start();
  assert.equal(reloaded.state.catalogPageSize, 'all');
  assert.equal(reloaded.state.catalogOffset, 0);
  browser.history.back();
  assert.equal(app.state.catalogPageSize, 120);
  assert.equal(app.state.catalogOffset, 240);
});

test('favorites restore page and size from URL, preserve all bookmarks and reset on filtering', async () => {
  const browser = createBrowser('/favorites?limit=60&offset=60&sort=title');
  const favorites = Array.from({length: 125}, (_, index) => ({
    id: index + 1, title: index < 120 ? 'Суп' : 'Каша',
    cooking_time_minutes: 20, meal_types: ['lunch'],
  }));
  let reads = 0;
  const api = {getSession: async () => userA, getFavorites: async () => { reads++; return favorites; }};
  const app = createApp(api, browser);
  await app.start();
  assert.equal(app.state.favoriteFilters.pageSize, 60);
  assert.equal(app.state.favoriteFilters.offset, 60);
  assert.match(app.root.innerHTML, /Показано: 61–120 из 125/);
  await app.onChange({target: {dataset: {change: 'favorites-page-size'}, value: '120'}});
  assert.equal(app.state.favoriteFilters.offset, 0);
  assert.equal(browser.location.searchParams.get('limit'), '120');
  app.recipes.changeFavoritePage(120);
  assert.equal(browser.location.searchParams.get('offset'), '120');
  assert.equal(app.state.favorites.length, 125);
  assert.equal(app.state.favoriteIds.size, 125);
  assert.equal(reads, 1);
  browser.history.back();
  await new Promise(setImmediate);
  assert.equal(app.state.favoriteFilters.offset, 0);
  browser.history.forward();
  await new Promise(setImmediate);
  assert.equal(app.state.favoriteFilters.offset, 120);
  app.onInput({target: {dataset: {input: 'favorite-search'}, value: 'каша'}});
  assert.equal(app.state.favoriteFilters.offset, 0);
  assert.equal(browser.location.searchParams.has('offset'), false);
  await app.onChange({target: {dataset: {change: 'favorites-page-size'}, value: 'all'}});
  assert.equal(browser.location.searchParams.get('limit'), 'all');
  const reloaded = createApp(api, createBrowser(browser.location.pathname + browser.location.search));
  await reloaded.start();
  assert.equal(reloaded.state.favoriteFilters.pageSize, 'all');
  assert.equal(reloaded.state.favoriteFilters.query, 'каша');
  assert.match(reloaded.root.innerHTML, /Показано: 1–5 из 5/);
  await reloaded.onClick({target: {closest: () => ({dataset: {action: 'reset-favorites'}})}});
  assert.equal(reloaded.state.favoriteFilters.pageSize, 'all');
  assert.match(reloaded.root.innerHTML, /Показано: 1–125 из 125/);
});

test('removing the last favorite on a page returns to the preceding page', async () => {
  const browser = createBrowser('/favorites?offset=30');
  const favorites = Array.from({length: 31}, (_, index) => ({
    id: index + 1, title: 'Суп', meal_types: ['lunch'], cooking_time_minutes: 20,
  }));
  let reads = 0;
  const app = createApp({
    getSession: async () => userA,
    getFavorites: async () => { reads++; return favorites; },
    setFavorite: async (id, value) => assert.deepEqual([id, value], [31, false]),
  }, browser);
  await app.start();
  assert.match(app.root.innerHTML, /Показано: 31–31 из 31/);
  await app.recipes.toggleFavorite(31);
  assert.equal(app.state.favoriteFilters.offset, 0);
  assert.equal(browser.location.searchParams.has('offset'), false);
  assert.match(app.root.innerHTML, /Показано: 1–30 из 30/);
  assert.equal(reads, 1);
});

test('daily meal changes preserve other days, require confirmation and persist in draft', async () => {
  const original = savedPlan(1, [
    {day_index: 0, meal_type: 'lunch', recipe_id: 5, servings: 1},
    {day_index: 2, meal_type: 'lunch', recipe_id: 6, servings: 2},
  ]);
  const app = createApp({updatePlan: () => assert.fail('Changing meals must not send a write')});
  app.state.initialLoading = false;
  editSavedPlan(app, original);
  const control = (day, value, checked) => ({
    dataset: {change: 'plan-day-meal', dayIndex: String(day)}, value, checked,
  });
  await app.onChange({target: control(1, 'dinner', true)});
  assert.deepEqual(app.state.planDraft.plan.day_meals, [['lunch'], ['lunch', 'dinner'], ['lunch']]);
  app.navigation.askConfirmation = async () => false;
  await app.onChange({target: control(2, 'lunch', false)});
  assert.equal(app.state.planDraft.plan.slots.length, 2);
  app.navigation.askConfirmation = async () => true;
  await app.onChange({target: control(2, 'lunch', false)});
  assert.deepEqual(app.state.planDraft.plan.day_meals, [['lunch'], ['lunch', 'dinner'], []]);
  assert.equal(app.state.planDraft.plan.slots.length, 1);
  assert.equal(original.slots.length, 2);
  assert.match(app.root.innerHTML, /1 из 3 приёмов пищи заполнено/);
  assert.match(app.root.innerHTML, /На этот день приёмы пищи не запланированы/);
  assert.equal(app.state.planDraft.dirty, true);
  await app.onChange({target: {dataset: {change: 'plan-duration'}, value: '7'}});
  assert.deepEqual(app.state.planDraft.plan.day_meals.slice(3), [[], [], [], []]);
  await app.onChange({target: {dataset: {change: 'plan-meal'}, value: 'dinner', checked: true}});
  assert.ok(app.state.planDraft.plan.day_meals.every((day) => day.includes('dinner')));
});


test('all shopping scope supports loading and purchase mutations', async () => {
  const calls = [];
  const item = {ingredient_id: 7, name: 'Рис', unit: 'g', quantity: '67', quantity_version: 'v1', purchased: false};
  const app = createApp({
    getShoppingList: async (id) => {
      calls.push(['get', id]);
      return {plan_id: id, items: [item]};
    },
    setPurchased: async (...args) => { calls.push(['set', ...args]); },
  });
  app.state.shoppingPlanId = 'all';
  await app.shopping.loadShopping();
  assert.equal(app.shopping.editableShoppingPlanId(), 'all');
  await app.shopping.setPurchased('all', 7, true);
  assert.deepEqual(calls, [
    ['get', 'all'],
    ['set', 'all', 7, {purchased: true, quantity_version: 'v1'}],
  ]);
  assert.equal(app.state.shopping.items[0].purchased, true);
  assert.equal(app.state.shoppingPending.size, 0);
});


test('all shopping selection is preserved in the URL and auth return', () => {
  assert.deepEqual(readRoute({pathname: '/shopping', search: '?plan_id=all'}), {view: 'shopping', planId: 'all'});
  assert.equal(routeUrl('shopping', {shoppingPlanId: 'all'}), '/shopping?plan_id=all');
  assert.equal(readRoute({pathname: '/account', search: '?next=shopping&plan_id=all'}).planId, 'all');
  assert.equal(readRoute({pathname: '/plans', search: '?plan_id=all'}).planId, null);
});

test('shopping retry loads both the plan list and purchases after a network error', async () => {
  let attempts = 0;
  const reads = [];
  const app = createApp({
    getPlans: async () => {
      if (++attempts === 1) throw networkError();
      return [savedPlan(1)];
    },
    getShoppingList: async (id) => {
      reads.push(id);
      return {plan_id: id, items: []};
    },
  });
  Object.assign(app.state, {initialLoading: false, view: 'shopping'});
  await app.shopping.loadShoppingView();
  assert.equal(app.state.plansStatus, 'error');
  await app.onClick({target: {closest: () => ({dataset: {action: 'retry-plans'}})}});
  assert.deepEqual(reads, [1]);
  assert.equal(app.state.shoppingStatus, 'ready');
  assert.equal(app.state.error, null);
  assert.match(app.root.innerHTML, /Список покупок пуст/);
});

for (const plans of [[savedPlan(2)], []]) {
  test(`obsolete shopping URL is corrected with ${plans.length} remaining plans`, async () => {
    const browser = createBrowser('/shopping?plan_id=99');
    const reads = [];
    const app = createApp({
      getPlans: async () => plans,
      getShoppingList: async (id) => {
        reads.push(id);
        return {plan_id: id, items: []};
      },
    }, browser);
    Object.assign(app.state, {initialLoading: false, view: 'shopping', shoppingPlanId: 99});
    await app.shopping.loadShoppingView();
    const id = plans[0]?.id ?? null;
    assert.equal(app.state.shoppingPlanId, id);
    assert.equal(browser.location.search, id ? '?plan_id=2' : '');
    assert.deepEqual(reads, id ? [id] : []);
    assert.equal(app.state.shoppingStatus, id ? 'ready' : 'idle');
    assert.equal(app.state.error, null);
  });
}

test('shopping recovers from a plan deleted in another tab without retrying its ID', async () => {
  const reads = [];
  let planReads = 0;
  const browser = createBrowser('/shopping?plan_id=1');
  const app = createApp({
    getPlans: async () => ++planReads === 1 ? [savedPlan(1), savedPlan(2)] : [savedPlan(2)],
    getShoppingList: async (id) => {
      reads.push(id);
      if (id === 1) throw new ApiError({type: 'not_found', status: 404});
      return {plan_id: id, items: []};
    },
  }, browser);
  Object.assign(app.state, {initialLoading: false, view: 'shopping', shoppingPlanId: 1,
    plansStatus: 'ready', plans: [savedPlan(1), savedPlan(2)]});
  await app.shopping.loadShoppingView();
  assert.deepEqual(reads, [1, 2]);
  assert.equal(app.state.shoppingPlanId, 2);
  assert.equal(app.state.shoppingStatus, 'ready');
  assert.equal(app.state.error, null);
  assert.equal(browser.location.search, '?plan_id=2');
});

test('guest feed refetches the first server page after every swipe and keeps undo', async () => {
  const all = Array.from({length: 31}, (_, i) => ({id: i + 1, title: `Рецепт ${i + 1}`}));
  const hidden = new Set();
  const calls = [];
  const app = createApp({
    getFeed: async (url) => {
      calls.push(url ?? null);
      const visible = all.filter(({id}) => !hidden.has(id));
      return recipePage(visible.slice(0, 30), {count: visible.length});
    },
    swipe: async (id) => { hidden.add(id); return {undo_token: String(id)}; },
    undoSwipe: async (token) => hidden.delete(Number(token)),
  });
  app.account.setSession(guestWorkspace);
  app.state.initialLoading = false;
  await app.recipes.loadFeed();
  for (const recipe of all.slice(0, 30)) await app.recipes.swipe(recipe.id, 'dislike');
  assert.match(app.root.innerHTML, /Рецепт 31/);
  await app.recipes.undoSwipe();
  assert.equal(hidden.has(30), false);
  assert.match(app.root.innerHTML, /Рецепт 30/);
  await app.recipes.swipe(30, 'dislike');
  await app.recipes.swipe(31, 'dislike');
  assert.match(app.root.innerHTML, /В ленте пока пусто/);
  assert.ok(calls.every(url => url === null));
});

test('guest reload uses persisted server exclusions rather than local hides', async () => {
  const app = createApp({getSession: async () => guestWorkspace,
    getFeed: async () => recipePage([{id: 31, title: 'Новый рецепт'}]),
    getFavorites: async () => []});
  await app.start();
  assert.match(app.root.innerHTML, /Новый рецепт/);
  assert.equal(app.state.session.id, guestWorkspace.id);
  assert.equal(app.state.session.authenticated, false);
});

test('session mismatch clears old private state without replaying the rejected write', async () => {
  let writes = 0;
  const app = createApp({
    updateAccount: async () => {
      writes++;
      throw new ApiError({type: 'auth', status: 403, details: {code: 'session_changed'}});
    },
    getSession: async () => userB,
    getAccount: async () => ({first_name: 'New account', last_name: '', email: userB.email}),
  });
  Object.assign(app.state, {initialLoading: false, view: 'auth', accountStatus: 'ready'});
  setFavorites(app.state, [{id: 11}]);
  await app.account.updateAccountNames({first_name: 'Old account'});
  assert.equal(writes, 1);
  assert.equal(app.state.session.id, userB.id);
  assert.equal(app.state.favorites, null);
  assert.equal(app.state.account.email, userB.email);
  assert.match(app.messages.at(-1), /Сессия изменилась/);
});

test('shopping refreshes previously cached plan choices on entry and refresh', async () => {
  let plans = [savedPlan(1)];
  const reads = [];
  const app = createApp({
    getPlans: async () => plans,
    getShoppingList: async (id) => { reads.push(id); return {plan_id: id, items: []}; },
  });
  Object.assign(app.state, {initialLoading: false, view: 'shopping', plans: [], plansStatus: 'ready'});
  await app.shopping.loadShoppingView();
  assert.equal(app.state.shoppingPlanId, 1);
  plans = [savedPlan(2), savedPlan(1)];
  await app.onClick({target: {closest: () => ({dataset: {action: 'refresh-shopping'}})}});
  assert.deepEqual(app.state.plans.map(({id}) => id), [2, 1]);
  assert.deepEqual(reads, [1, 1]);
});

test('interaction motion retargets a running effect after render and respects reduced motion', async () => {
  const preference = {matches: false};
  let animated = 0;
  let cancelled = 0;
  const animation = {effect: {target: null}, finished: new Promise(() => {}),
    cancel() { cancelled++; }};
  const first = {animate() { animated++; animation.effect.target = first; return animation; }};
  const second = {};
  let element = first;
  const motion = new InterfaceMotion({querySelector: () => element}, {matchMedia: () => preference});
  motion.page('catalog');
  element = second;
  motion.sync();
  assert.equal(animation.effect.target, second);
  assert.equal(animated, 1);
  preference.matches = true;
  motion.sync();
  motion.page('catalog');
  assert.equal(cancelled, 1);
  assert.equal(animated, 1);
});

test('shopping marks update independently before API replies and a rejected mark rolls back only its row', async () => {
  const first = deferred();
  const second = deferred();
  const app = createApp({setPurchased: (_plan, id) => id === 1 ? first.promise : second.promise});
  Object.assign(app.state, {shoppingPlanId: 1, shoppingStatus: 'ready',
    shopping: {plan_id: 1, items: [1, 2].map(ingredient_id => ({ingredient_id, purchased: false, quantity_version: 'v1'}))}});
  const a = app.shopping.setPurchased(1, 1, true);
  const b = app.shopping.setPurchased(1, 2, true);
  assert.deepEqual(app.state.shopping.items.map(item => item.purchased), [true, true]);
  second.resolve();
  await b;
  first.reject(networkError());
  await a;
  assert.deepEqual(app.state.shopping.items.map(item => item.purchased), [false, true]);
  assert.equal(app.state.shoppingPending.size, 0);
});

test('guest bookmark is saved immediately, but never replayed into an existing account', async () => {
  let failed = true;
  let signedIn = false;
  const writes = [];
  const app = createApp({
    login: async () => {
      if (failed) throw new ApiError({type: 'validation', details: {non_field_errors: ['Invalid credentials.']}});
      signedIn = true;
      return userA;
    },
    setFavorite: async (id, value) => writes.push([id, value]),
    getFavorites: async () => !signedIn && writes.length ? [{id: 11, title: 'Омлет'}] : [],
  });
  app.account.setSession(guestWorkspace);
  app.state.initialLoading = false;
  await app.recipes.toggleFavorite(11);
  assert.deepEqual(writes, [[11, true]]);
  assert.ok(app.state.favoriteIds.has(11));
  await app.account.showAuth();
  await app.account.login({email: 'guest@example.com', password: 'wrong'});
  assert.equal(app.state.registeredEmail, 'guest@example.com');
  assert.match(app.root.innerHTML, /Неверный email или пароль/);
  assert.ok(app.state.favoriteIds.has(11));
  failed = false;
  await app.account.login({email: 'guest@example.com', password: 'Valid_pass123'});
  assert.deepEqual(writes, [[11, true]]);
  assert.equal(app.state.view, 'feed');
  assert.equal(app.state.favoriteIds.size, 0);
});

test('save and open shopping navigates only after successful creation and skips a redundant clean save', async () => {
  const browser = createBrowser('/plans?draft=new');
  let saves = 0;
  let saved;
  const app = createApp({
    getSession: async () => userA,
    createPlan: async (payload) => {
      saves++;
      saved = {...savedPlan(3), ...payload, id: 3};
      return saved;
    },
    getPlans: async () => saved ? [saved] : [],
    getPlan: async () => saved,
    getShoppingList: async (id) => ({plan_id: id, items: []}),
    updatePlan: () => assert.fail('Clean saved plan should not be written again'),
  }, browser);
  await app.start();
  assert.match(app.root.innerHTML, /Сохранить и перейти к покупкам/);
  await app.plans.saveAndOpenShopping();
  assert.equal(app.state.shoppingPlanId, 3);
  assert.equal(app.state.view, 'shopping');
  await app.plans.openPlanEditor('edit', 3);
  assert.match(app.root.innerHTML, /data-save-plan disabled/);
  assert.equal(await app.plans.savePlan(), 3);
  await app.plans.saveAndOpenShopping();
  assert.equal(saves, 1);
  assert.equal(app.state.view, 'shopping');
});

test('registration keeps a guest draft and returns to the new-plan editor', async () => {
  const browser = createBrowser('/plans?draft=new');
  const app = createApp({
    getSession: async () => guestWorkspace,
    register: async () => ({authenticated: true, id: guestWorkspace.id, email: 'new@example.com'}),
    getFavorites: async () => [],
  }, browser);
  await app.start();
  editTitle(app, 'Гостевой рацион');
  await app.navigation.navigate('auth');
  assert.equal(app.dialog.open, true);
  await app.navigation.resolveNavigationDecision(false);
  assert.equal(app.state.view, 'auth');
  assert.match(browser.location.search, /draft=new/);
  await app.account.register({first_name: 'Алиса', email: 'new@example.com', password: 'Valid_pass123'});
  assert.equal(app.state.session.id, guestWorkspace.id);
  assert.equal(app.state.view, 'plans');
  assert.equal(app.state.planMode, 'new');
  assert.equal(app.state.planDraft.plan.title, 'Гостевой рацион');
});

test('collection history restores the prior scroll after loading the correct results', async () => {
  const browser = createBrowser('/recipes?offset=30');
  browser.scrollY = 0;
  browser.scrollTo = (_x, y) => { browser.scrollY = y; };
  browser.history.scrollRestoration = 'auto';
  const page = recipePage([{id: 31, title: 'Суп'}], {count: 31});
  const app = createApp({getSession: async () => userA, getRecipes: async () => page}, browser);
  await app.start();
  assert.equal(browser.history.scrollRestoration, 'manual');
  browser.scrollY = 3651;
  await app.navigation.navigate('favorites');
  browser.scrollY = 208;
  browser.history.back();
  await new Promise(setImmediate);
  assert.equal(app.state.view, 'recipes');
  assert.equal(app.state.catalogOffset, 30);
  assert.equal(browser.scrollY, 3651);
  browser.history.forward();
  await new Promise(setImmediate);
  assert.equal(browser.scrollY, 208);
});

test('keyboard swipes keep the next action focused instead of Undo', async () => {
  const browser = createBrowser('/');
  browser.document = Object.assign(new EventTarget(), {hidden: false});
  const all = [{id: 1, title: 'Первое'}, {id: 2, title: 'Второе'}, {id: 3, title: 'Третье'}];
  const liked = new Set();
  const app = createApp({
    getSession: async () => guestWorkspace,
    getFeed: async () => recipePage(all.filter(({id}) => !liked.has(id))),
    swipe: async (id) => { liked.add(id); return {undo_token: String(id), undo_remaining_ms: 5000}; },
  }, browser);
  const action = {dataset: {action: 'swipe', swipe: 'like'}, focus() { browser.document.activeElement = this; }};
  const undo = {dataset: {action: 'undo-swipe'}, focus() { browser.document.activeElement = this; }};
  app.root.querySelector = (selector) => selector === '.feature-recipe [data-swipe="like"]' ? action
    : selector === '[data-action="undo-swipe"]' ? undo : null;
  await app.start();
  await app.recipes.swipe(1, 'like', {keyboard: true});
  assert.equal(browser.document.activeElement, action);
  await app.recipes.swipe(2, 'like', {keyboard: true});
  assert.equal(browser.document.activeElement, action);
  assert.deepEqual([...liked], [1, 2]);
  assert.equal(app.state.feed.results[0].id, 3);
});

test('mixed shopping marks roll back accurately and recalculation notices are consumed once', async () => {
  let failed = true;
  const mixed = {ingredient_id: 7, name: 'Рис', purchased: false, partially_purchased: true, quantity_version: 'v1'};
  const app = createApp({
    getShoppingList: async (plan_id) => ({plan_id, items: [mixed]}),
    setPurchased: async () => { if (failed) throw networkError(); },
  });
  app.state.view = 'shopping';
  app.state.shoppingPlanId = 'all';
  app.shopping.noteRecalculation(1, 2);
  await app.shopping.loadShopping();
  assert.match(app.messages.at(-1), /сброшено отметок: 2/);
  const count = app.messages.length;
  await app.shopping.loadShopping();
  assert.equal(app.messages.length, count);
  await app.shopping.setPurchased('all', 7, true);
  assert.equal(app.state.shopping.items[0].partially_purchased, true);
  assert.equal(app.state.shopping.items[0].purchased, false);
  failed = false;
  await app.shopping.setPurchased('all', 7, true);
  assert.equal(app.state.shopping.items[0].partially_purchased, false);
  assert.equal(app.state.shopping.items[0].purchased, true);
});

test('first-visit introduction waits for the feed rather than opening over a deep link', async () => {
  const browser = createBrowser('/shopping');
  const app = createApp({getSession: async () => guestWorkspace}, browser);
  app.introDialog = Object.assign(new EventTarget(), {
    open: false, showModal() { this.open = true; },
  });
  await app.start();
  assert.equal(app.introDialog.open, false);
  await app.navigation.navigate('feed');
  assert.equal(app.introDialog.open, true);
  app.introDialog.open = false;
  await app.navigation.navigate('recipes');
  await app.navigation.navigate('feed');
  assert.equal(app.introDialog.open, false);
});
