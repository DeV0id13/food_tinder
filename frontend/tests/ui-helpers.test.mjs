import test from 'node:test';
import assert from 'node:assert/strict';
import {compatibleFavorites, buildPlanDays, slotFor, duplicatePlanDraft, planDraftPayload, planContentKey, planProgress} from '../src/utils/plans.js';
import {apiErrorMessage, validationMessages} from '../src/api/errors.js';
import {renderFeedView, visibleFeedRecipes} from '../src/views/feed-view.js';
import {renderFeatureRecipe, renderRecipeDetail} from '../src/components/recipe-card.js';
import {FEED_INTRO_KEY, showFeedIntroduction} from '../src/utils/feed-introduction.js';
import {formatIngredientQuantity, formatQuantity, formatShoppingQuantity} from '../src/utils/format.js';
import {filterRecipes} from '../src/utils/search.js';
import {renderRecipesView} from '../src/views/recipes-view.js';
import {favoriteMatches, renderFavoritesView} from '../src/views/favorites-view.js';
import {renderAuthView} from '../src/views/auth-view.js';
import {renderShell} from '../src/views/shell.js';
import {createInitialState, clearPrivateState} from '../src/state/state.js';
import {ApiError} from '../src/api/errors.js';
import {groupShoppingItems} from '../src/utils/shopping.js';

test('account screens keep forms concise while registration explains password requirements', () => {
  const state = createInitialState();
  for (const [tab, title] of [['login', 'Вход'], ['register', 'Регистрация']]) {
    state.authTab = tab;
    const html = renderAuthView(state);
    assert.match(html, new RegExp(`<h1(?:\\s[^>]*)?>\\s*${title}\\s*</h1>`));
    assert.match(html, /<label(?:\s[^>]*)?>\s*Электронная почта/);
    assert.match(html, new RegExp(`data-form="${tab}"`));
    assert.doesNotMatch(html, /backend|CSRF|cookie|localStorage|reload|Session/i);
    assert.doesNotMatch(html, /Все функции доступны без входа|Гостевые данные сохраняются|данные гостя будут удалены|После регистрации вход выполнится автоматически|рационы и покупки сохранятся/);
  }
  const register = renderAuthView(state);
  assert.match(register, /name="first_name"[^>]*required/);
  assert.match(register, /aria-describedby="password-help"/);
  assert.match(register, /id="password-help"[^>]*>[^<]*10\s+символов[^<]*латинск[^<]*цифр[^<]*_/);
  state.session = {authenticated: true, id: 1, email: 'person@example.com'};
  assert.doesNotMatch(renderAuthView(state), /Django|cookie|localStorage/i);
});

test('missing plans endpoint has one clear unavailable state in plans and shopping', () => {
  const state = createInitialState();
  Object.assign(state, {
    initialLoading: false,
    session: {authenticated: true, id: 1, email: 'person@example.com'},
    plansStatus: 'error',
    plansError: new ApiError({type: 'not_found', status: 404}),
  });
  state.error = state.plansError;
  for (const view of ['plans', 'shopping']) {
    state.view = view;
    const html = renderShell(state);
    assert.match(html, /пока недоступ/);
    assert.match(html, /data-action="open-recipes"[^>]*>\s*Перейти к рецептам/);
    assert.doesNotMatch(html, /Запрошенные данные не найдены|error-banner|retry-plans|Рационов пока нет/);
  }
  clearPrivateState(state);
  assert.equal(state.plansError, null);
});

test('network, server and auth errors remain actionable and are not called unavailable features', () => {
  for (const [type, status] of [['network', 0], ['server', 500], ['auth', 403]]) {
    const state = createInitialState();
    Object.assign(state, {
      view: 'plans', initialLoading: false,
      session: {authenticated: true, id: 1, email: 'person@example.com'},
      plansStatus: 'error', plansError: new ApiError({type, status}),
    });
    state.error = state.plansError;
    const html = renderShell(state);
    assert.match(html, /error-banner/);
    assert.match(html, /retry-plans/);
    assert.doesNotMatch(html, /Рационы пока недоступны/);
    if (status === 403) assert.match(html, /Войти снова/);
  }
});

test('favorite recipe choices are filtered by meal type', () => {
  const recipes = [
    {id: 1, meal_types: ['breakfast', 'snack']},
    {id: 2, meal_types: ['lunch', 'dinner']},
    {id: 3, meal_types: ['dinner']},
  ];
  assert.deepEqual(compatibleFavorites(recipes, 'dinner').map(({id}) => id), [2, 3]);
  assert.deepEqual(compatibleFavorites(recipes, 'breakfast').map(({id}) => id), [1]);
});

test('plan days contain enabled meals and matching slots', () => {
  const plan = {
    start_date: '2026-10-16',
    duration_days: 3,
    enabled_meals: ['breakfast', 'dinner'],
    slots: [{day_index: 1, meal_type: 'dinner', recipe_id: 4, recipe_title: 'Лосось', servings: 2}],
  };
  const days = buildPlanDays(plan);
  assert.equal(days.length, 3);
  assert.deepEqual(days[0].meals.map(({id}) => id), ['breakfast', 'dinner']);
  assert.equal(days[1].meals[1].slot.recipe_id, 4);
  assert.equal(slotFor(plan, 2, 'breakfast'), null);
});

test('guest feed displays exactly the server-filtered collection', () => {
  const state = {session: {authenticated: false, id: 99}, feed: {results: [{id: 2}]}};
  assert.deepEqual(visibleFeedRecipes(state).map(({id}) => id), [2]);
});

test('empty and unavailable Django results render different states', () => {
  const state = createInitialState();
  Object.assign(state, {feed: {results: []}, feedStatus: 'ready', catalog: {results: [], count: 0}, catalogStatus: 'ready'});
  assert.match(renderFeedView(state), /В ленте пока пусто/);
  assert.match(renderRecipesView(state), /Ничего не найдено/);
  state.catalogStatus = 'error';
  assert.match(renderRecipesView(state), /data-action="retry-recipes"/);
});

test('recipe detail uses the media URL from Django and renders a fallback without one', () => {
  const recipe = {title: 'Каша', image_url: '/media/recipes/oats.webp', ingredients: [], steps: []};
  const pending = renderRecipeDetail(recipe);
  assert.match(pending, /data-photo-url="\/media\/recipes\/oats\.webp"/);
  assert.doesNotMatch(pending, /<img[^>]*\ssrc=/);
  assert.match(pending, /role="progressbar"/);
  const noPhoto = renderRecipeDetail({...recipe, image_url: ''});
  assert.doesNotMatch(noPhoto, /<img\b/);
  assert.match(noPhoto, /Без фотографии/);
});

test('DRF validation mappings become readable messages', () => {
  assert.deepEqual(validationMessages({email: ['Already used.'], non_field_errors: ['Try again.']}), [
    'email: Already used.',
    'Try again.',
  ]);
});

test('recipe search filters by title without case or ё differences and escapes input', () => {
  const recipes = [
    {id: 1, title: 'Борщ с говядиной', meal_types: ['lunch'], cooking_time_minutes: 50, difficulty: 2},
    {id: 2, title: 'Творожная запеканка', meal_types: ['breakfast'], cooking_time_minutes: 40, difficulty: 1},
    {id: 3, title: 'Ёжики с рисом', meal_types: ['dinner'], cooking_time_minutes: 45, difficulty: 2},
  ];
  assert.deepEqual(filterRecipes(recipes, '  БОРЩ ').map(({id}) => id), [1]);
  assert.deepEqual(filterRecipes(recipes, 'ежики').map(({id}) => id), [3]);
  assert.equal(filterRecipes(recipes, '').length, 3);

  const state = createInitialState();
  state.catalog = {results: recipes.slice(0, 1), count: 1};
  state.catalogStatus = 'ready';
  state.catalogQuery = 'борщ';
  const html = renderRecipesView(state);
  assert.match(html, /Поиск по названию/);
  assert.match(html, /Борщ с говядиной/);
  assert.doesNotMatch(html, /Творожная запеканка/);
  assert.match(html, /Показано: 1–1 из 1/);

  state.catalogQuery = '<img src=x onerror=alert(1)>';
  state.catalog = {results: [], count: 0};
  const safe = renderRecipesView(state);
  assert.doesNotMatch(safe, /value="<img/);
  assert.match(safe, /value="&lt;img/);
  assert.match(safe, /Ничего не найдено/);
});

test('shopping checklist groups known ingredients, uses a fallback and labels purchased items', () => {
  const state = createInitialState();
  const plan = {id: 3, start_date: '2026-11-20', duration_days: 1};
  Object.assign(state, {
    view: 'shopping', initialLoading: false, session: {authenticated: true},
    plans: [plan], plansStatus: 'ready', shoppingStatus: 'ready', shoppingPlanId: plan.id,
    shopping: {plan_id: plan.id, items: [
      {ingredient_id: 1, name: 'Рис', unit: 'g', quantity: '200.000', purchased: true},
      {ingredient_id: 2, name: 'Трюфель', unit: 'g', quantity: '10.000', purchased: false},
    ]},
  });
  const html = renderShell(state);
  assert.match(html, /Куплено 1 из 2/);
  assert.match(html, /Бакалея/);
  assert.match(html, /Прочее/);
  assert.match(html, /aria-label="Куплено: Рис" checked/);
  assert.match(html, /data-action="clear-purchases"\s+data-plan-id="3"/);
  assert.match(html, /<progress[^>]+value="1" max="2"/);
  state.hidePurchased = true;
  const filtered = renderShell(state);
  assert.match(filtered, /<li class="is-purchased" hidden>[\s\S]*?Куплено: Рис/);
  assert.match(filtered, /Куплено 1 из 2/);
  state.shoppingPlanId = 'all';
  state.shopping.plan_id = 'all';
  state.shopping.items[1].partially_purchased = true;
  const mixed = renderShell(state);
  assert.match(mixed, /aria-label="Частично куплено: Трюфель"[^>]*data-partial-purchase/);
  assert.match(mixed, /Снять отметки во всех рационах/);
  assert.match(mixed, /Куплено 1 из 2/);
});

test('shopping categories match ingredient words, including yogurt and cucumbers', () => {
  const groups = groupShoppingItems(['Греческий йогурт', 'Огурец', 'Молотая корица', 'Сладкий перец', 'Филе судака',
    'Томатный соус', 'Кокосовое молоко', 'Молоко', 'Сливки кокосовые'].map((name) => ({name})));
  assert.deepEqual(groups.map(([label, items]) => [label, items.map(({name}) => name)]), [
    ['Овощи и фрукты', ['Огурец', 'Сладкий перец']],
    ['Мясо и рыба', ['Филе судака']],
    ['Молочные продукты и яйца', ['Греческий йогурт', 'Молоко']],
    ['Бакалея', ['Молотая корица', 'Томатный соус', 'Кокосовое молоко', 'Сливки кокосовые']],
  ]);
});

test('favorite date and title sorting are deterministic and missing dates come last', () => {
  const state = createInitialState();
  Object.assign(state, {
    session: {authenticated: true}, favoritesStatus: 'ready',
    favorites: [
      {id: 1, title: 'Яичница', favorited_at: '2026-11-20T00:00:00Z'},
      {id: 2, title: 'Борщ', favorited_at: null},
      {id: 3, title: 'Ёжики', favorited_at: '2026-11-21T00:00:00Z'},
    ],
  });
  assert.deepEqual(favoriteMatches(state).map(({id}) => id), [3, 1, 2]);
  state.favoriteFilters.sort = 'title';
  assert.deepEqual(favoriteMatches(state).map(({id}) => id), [2, 3, 1]);
  state.favoriteFilters.query = 'нет совпадений';
  assert.match(renderFavoritesView(state), /Ничего не найдено/);
  state.favorites = [];
  assert.match(renderFavoritesView(state), /В избранном пусто/);
});

test('account view renders editable first/last names and protected email change form', () => {
  const state = createInitialState();
  state.session = {authenticated: true, id: 1, email: 'reader@example.com'};
  state.accountStatus = 'ready';
  state.account = {first_name: 'Иван', last_name: 'Иванов', email: 'reader@example.com'};
  const html = renderAuthView(state);
  assert.match(html, /data-form="account-names"/);
  assert.match(html, /data-form="account-email"/);
  assert.match(html, /name="current_password" type="password"/);
  assert.match(html, /value="Иванов"/);
  assert.match(html, /Подтверждение нового адреса пока не настроено/);
});

test('ingredient quantities always round up to whole grams, millilitres and pieces', () => {
  for (const [value, expected] of [
    ['12.167', '13'], ['283.333', '284'], ['2.333', '3'],
    ['48.667', '49'], ['15.25', '16'], ['0.001', '1'],
    ['100.000', '100'], ['0', '0'], ['9007199254740992.001', '9007199254740993'],
  ]) {
    assert.equal(formatIngredientQuantity(value), expected);
  }
  assert.equal(formatQuantity('15.25'), '15,25', 'nutrition values keep their precision');
});

test('recipe detail displays whole ingredients without altering their raw values', () => {
  const recipe = {
    title: 'Ужин', cooking_time_minutes: 20, difficulty: 1,
    meal_types: ['dinner'], ingredients: [
      {name: 'Картофель', quantity: '283.333', unit: 'g'},
      {name: 'Лимон', quantity: '2.333', unit: 'pcs'},
      {name: 'Масло', quantity: '48.667', unit: 'ml'},
    ], steps: [],
  };
  const original = structuredClone(recipe);
  const html = renderRecipeDetail(recipe);
  for (const expected of ['284 г', '3 шт.', '49 мл']) {
    assert.ok(html.includes(expected), expected);
  }
  assert.doesNotMatch(html, /283,333|2,333|48,667/);
  assert.deepEqual(recipe, original);
});

test('shopping quantities change units without changing the displayed amount', () => {
  for (const [value, unit, expected] of [
    ['1254', 'g', '1,254 кг'], ['874', 'ml', '874 мл'], ['456', 'g', '456 г'],
    ['1000', 'g', '1 кг'], ['1001', 'ml', '1,001 л'], ['999', 'g', '999 г'],
    ['990', 'g', '990 г'], ['900', 'ml', '900 мл'], ['1', 'g', '1 г'],
    ['0', 'g', '0 г'], ['2.333', 'pcs', '2,333 шт.'], ['1254', 'pcs', '1254 шт.'],
    ['15.25', 'ml', '15,25 мл'], ['3520', 'g', '3,52 кг'],
  ]) {
    assert.equal(formatShoppingQuantity(value, unit), expected);
  }
});

test('shopping view shows fractional quantities directly and keeps checkboxes intact', () => {
  const state = createInitialState();
  Object.assign(state, {
    initialLoading: false, view: 'shopping',
    session: {authenticated: true, id: 1}, plansStatus: 'ready',
    plans: [{id: 7, start_date: '2026-11-20', duration_days: 1, enabled_meals: ['lunch']}],
    shoppingStatus: 'ready', shoppingPlanId: 7,
    shopping: {plan_id: 7, items: [
      {ingredient_id: 1, name: 'Масло', unit: 'ml', quantity: '15.25', purchased: false},
      {ingredient_id: 2, name: 'Лимон', unit: 'pcs', quantity: '2.333', purchased: true},
    ]},
  });
  const html = renderShell(state);
  assert.match(html, />15,25 мл<\/b>/);
  assert.match(html, /2,333 шт\./);
  assert.match(html, /Куплено 1 из 2/);
});

test('numbered pagination marks the active page and all mode hides navigation', () => {
  const state = createInitialState();
  Object.assign(state, {
    catalogStatus: 'ready', catalogOffset: 60, catalogPageSize: 60,
    catalog: {count: 900, results: [{id: 1, title: 'Суп', meal_types: ['lunch'], cooking_time_minutes: 20}]},
  });
  const html = renderRecipesView(state);
  assert.match(html, /data-change="catalog-page-size"/);
  assert.match(html, /value="60" selected/);
  assert.match(html, /value="120"/);
  assert.match(html, /value="all"/);
  assert.match(html, /aria-label="Страница 2" aria-current="page"/);
  assert.match(html, /aria-label="Страница 15"/);
  assert.match(html, /catalog-page-gap/);
  state.catalogPageSize = 'all';
  state.catalogOffset = 0;
  assert.doesNotMatch(renderRecipesView(state), /data-action="catalog-page"/);
});

test('catalog and favorites share the search toolbar and numbered pagination', () => {
  const state = createInitialState();
  const recipes = Array.from({length: 125}, (_, index) => ({
    id: index + 1, title: 'Суп', meal_types: ['lunch'], cooking_time_minutes: 20,
  }));
  Object.assign(state, {
    session: {authenticated: true}, favoritesStatus: 'ready', favorites: recipes,
    catalogStatus: 'ready', catalog: {count: recipes.length, results: recipes.slice(0, 30)},
  });
  const catalog = renderRecipesView(state);
  assert.match(catalog, /recipe-search-top[\s\S]*recipe-search-input[\s\S]*catalog-summary[\s\S]*catalog-filters/);
  assert.match(catalog, /Только избранные/);
  for (const size of [30, 60, 120, 'all']) {
    state.favoriteFilters.pageSize = size;
    const html = renderFavoritesView(state);
    assert.match(html, /recipe-search-top[\s\S]*recipe-search-input[\s\S]*catalog-summary[\s\S]*catalog-filters/);
    assert.match(html, /data-change="favorites-page-size"/);
    assert.doesNotMatch(html, /Только избранные/);
    assert.equal((html.match(/<article class="recipe-tile"/g) || []).length, size === 'all' ? 125 : size);
    assert.equal((html.match(/aria-current="page"/g) || []).length, size === 'all' ? 0 : 2);
    assert.match(html, new RegExp(`Показано: 1–${size === 'all' ? 125 : size} из 125`));
  }
  assert.equal(state.favorites.length, 125);
});

test('daily schedule survives duplication and serialization and contributes to progress', () => {
  const plan = {
    id: 8, version: 1, title: 'План', start_date: '2027-04-05', duration_days: 3,
    enabled_meals: ['breakfast', 'lunch', 'dinner'],
    day_meals: [['breakfast', 'lunch'], [], ['dinner']],
    slots: [{day_index: 2, meal_type: 'dinner', recipe_id: 1, servings: 2}],
  };
  assert.deepEqual(buildPlanDays(plan).map((day) => day.meals.length), [2, 0, 1]);
  assert.deepEqual(planProgress(plan), {filled: 1, total: 3});
  plan.slots[0].recipe_is_active = true;
  plan.slots[0].recipe_meal_types = ['dinner'];
  const copy = duplicatePlanDraft(plan, []);
  assert.deepEqual(copy.plan.slots, plan.slots);
  assert.equal(planDraftPayload(copy).duplicate_from, plan.id);
  assert.deepEqual(copy.plan.day_meals, plan.day_meals);
  assert.notEqual(copy.plan.day_meals, plan.day_meals);
  assert.deepEqual(planDraftPayload(copy).day_meals, plan.day_meals);
  assert.notEqual(planContentKey(plan), planContentKey({
    ...plan, day_meals: [['breakfast'], ['lunch'], ['dinner']],
  }));
  const {slots, ...summary} = plan;
  assert.deepEqual(planProgress({...summary, filled_slots: slots.length}), {filled: 1, total: 3});
});

test('recipe details keep compound words intact without adding discretionary hyphens', () => {
  const html = renderRecipeDetail({title: 'Судак с картофельно-огуречным салатом <тест>', ingredients: [], steps: []});
  assert.match(html, /<h2 id="dialog-title"><span class="recipe-title-text"/);
  assert.match(html, /<span class="recipe-title-word">картофельно-огуречным<\/span>/);
  assert.match(html, /&lt;тест&gt;/);
  assert.doesNotMatch(html, /&shy;|\u00ad/);
});

test('account errors are localized and recipe detail exposes bookmark and nutrition', () => {
  assert.equal(apiErrorMessage(new ApiError({type: 'validation',
    details: {non_field_errors: ['Invalid credentials.']}})), 'Неверный email или пароль.');
  assert.match(apiErrorMessage(new ApiError({type: 'validation', details: {email: ['This email is already registered.']}})), /уже зарегистрирован/);
  const html = renderRecipeDetail({id: 42, title: 'Омлет', kcal_per_serving: 200,
    estimated_price_rub_per_serving: 100}, {isFavorite: true});
  assert.match(html, /data-action="toggle-favorite" data-recipe-id="42" aria-pressed="true"/);
  assert.match(html, /aria-label="На одну порцию"/);
  assert.match(html, /100&nbsp;₽/);
});

test('feed rules are shown on the first visit only and never take space in the recipe card', () => {
  const values = new Map();
  const browser = {localStorage: {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  }};
  const makeDialog = () => Object.assign(new EventTarget(), {
    open: false, showModal() { this.open = true; },
  });
  const first = makeDialog();
  assert.equal(showFeedIntroduction(first, browser), true);
  assert.equal(first.open, true);
  assert.equal(values.get(FEED_INTRO_KEY), '1');
  first.open = false;
  assert.equal(showFeedIntroduction(first, browser), false);
  assert.equal(showFeedIntroduction(makeDialog(), browser), false);
  assert.equal(showFeedIntroduction(makeDialog(), {localStorage: {
    getItem: () => null, setItem() {},
  }}), true);
  const html = renderFeatureRecipe({id: 1, title: 'Омлет', cooking_time_minutes: 10,
    difficulty: 'easy', meal_types: ['breakfast'], base_servings: 1});
  assert.doesNotMatch(html, /swipe-help|сохраняет блюдо и листает дальше/);
  assert.match(html, /data-swipe="like"/);
  assert.match(html, /data-swipe="dislike"/);
});

test('feed introduction falls back to tab storage when persistent storage is blocked', () => {
  const values = new Map();
  const browser = {
    get localStorage() { throw new Error('Storage disabled'); },
    sessionStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  };
  const makeDialog = () => Object.assign(new EventTarget(), {
    open: false, showModal() { this.open = true; },
  });
  assert.equal(showFeedIntroduction(makeDialog(), browser), true);
  assert.equal(showFeedIntroduction(makeDialog(), browser), false);
  const blocked = makeDialog();
  assert.equal(showFeedIntroduction(blocked, {}), true);
  blocked.open = false;
  assert.equal(showFeedIntroduction(blocked, {}), false);
});
