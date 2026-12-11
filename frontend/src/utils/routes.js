import {hasWorkspace} from '../state/state.js';
import {CATALOG_PAGE_SIZE, CATALOG_SORTS, COOKING_TIMES, FAVORITE_SORTS, MEAL_LABELS} from '../constants.js';
import {parsePageOffset, parsePageSize} from '../components/recipe-pagination.js';

const VIEW_PATHS = {
  feed: '/',
  recipes: '/recipes',
  favorites: '/favorites',
  plans: '/plans',
  shopping: '/shopping',
  auth: '/account',
};
const PATH_VIEWS = new Map(Object.entries(VIEW_PATHS).map(([view, path]) => [path, view]));

export function isAppPath(pathname) {
  return PATH_VIEWS.has(pathname.replace(/\/$/, '') || '/');
}

export function isReturnView(view) {
  return ['feed', 'recipes', 'favorites', 'plans', 'shopping'].includes(view);
}

export function readRoute({pathname, search}) {
  const view = PATH_VIEWS.get(pathname.replace(/\/$/, '') || '/') ?? 'feed';
  const params = new URLSearchParams(search);
  if (view === 'recipes' || view === 'favorites') {
    const meal = params.get('meal');
    const time = Number(params.get('time'));
    const query = params.get('q') ?? '';
    const mealType = Object.hasOwn(MEAL_LABELS, meal) ? meal : '';
    const maxTime = COOKING_TIMES.includes(time) ? time : 0;
    const sort = params.get('sort');
    const size = parsePageSize(params.get('limit'));
    const offset = parsePageOffset(params.get('offset'), size);
    if (view === 'favorites') {
      return {view, favoriteFilters: {
        query, meal: mealType, maxTime, sort: Object.hasOwn(FAVORITE_SORTS, sort) ? sort : 'added',
        pageSize: size, offset,
      }};
    }
    const catalogPageSize = size;
    const catalogOffset = offset;
    return {
      view,
      filters: {
        catalogQuery: Array.from(query).slice(0, 200).join(''), catalogMeal: mealType, catalogMaxTime: maxTime,
        catalogOffset, catalogPageSize,
        catalogSort: Object.hasOwn(CATALOG_SORTS, sort) ? sort : 'id',
        catalogFavoritesOnly: params.get('favorites') === '1',
      },
    };
  }
  const next = params.get('next');
  const rawPlanId = params.get('plan_id') ?? '';
  const planId = rawPlanId === 'all' && (view === 'shopping' || (view === 'auth' && next === 'shopping'))
    ? 'all' : /^\d+$/.test(rawPlanId) && Number.isSafeInteger(Number(rawPlanId))
    ? Number(rawPlanId) || null : null;
  if (view === 'plans') return {view, planId, planMode: planId ? 'edit' : params.get('draft') === 'new' ? 'new' : 'list'};
  if (view === 'shopping') return {view, planId};
  return {view, next: view === 'auth' && isReturnView(next) ? next : null, planId,
    ...(view === 'auth' && next === 'plans' && params.get('draft') === 'new' ? {nextPlanMode: 'new'} : {})};
}

export function routeUrl(view, state, next, nextPlanId, nextPlanMode) {
  const params = new URLSearchParams();
  if (view === 'recipes') {
    if (state.catalogQuery) params.set('q', state.catalogQuery);
    if (state.catalogMeal) params.set('meal', state.catalogMeal);
    if (state.catalogMaxTime) params.set('time', state.catalogMaxTime);
    if (state.catalogSort !== 'id') params.set('sort', state.catalogSort);
    if (state.catalogPageSize !== CATALOG_PAGE_SIZE) params.set('limit', state.catalogPageSize);
    if (state.catalogPageSize !== 'all' && state.catalogOffset) params.set('offset', state.catalogOffset);
    if (hasWorkspace(state.session) && state.catalogFavoritesOnly) params.set('favorites', '1');
  }
  if (view === 'favorites') {
    const {query, meal, maxTime, sort, pageSize, offset} = state.favoriteFilters;
    if (query) params.set('q', query);
    if (meal) params.set('meal', meal);
    if (maxTime) params.set('time', maxTime);
    if (sort !== 'added') params.set('sort', sort);
    if (pageSize !== CATALOG_PAGE_SIZE) params.set('limit', pageSize);
    if (pageSize !== 'all' && offset) params.set('offset', offset);
  }
  if (view === 'plans' && state.planMode === 'new') params.set('draft', 'new');
  if (view === 'plans' && state.planMode === 'edit') params.set('plan_id', state.activePlanId);
  if (view === 'shopping' && state.shoppingPlanId) params.set('plan_id', state.shoppingPlanId);
  if (view === 'auth' && isReturnView(next)) {
    params.set('next', next);
    if (nextPlanId) params.set('plan_id', nextPlanId);
    if (next === 'plans' && nextPlanMode === 'new') params.set('draft', 'new');
  }
  return (VIEW_PATHS[view] ?? '/') + (params.size ? `?${params}` : '');
}
