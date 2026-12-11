import {hasWorkspace} from '../state/state.js';
import {renderRecipeFilters} from '../components/recipe-filters.js';
import {FAVORITE_SORTS} from '../constants.js';
import {renderRecipeTile} from '../components/recipe-card.js';
import {renderStatus} from '../utils/dom.js';
import {matchesRecipeFilters} from '../utils/search.js';
import {clampPageOffset, recipePageCount, renderPageSize, renderRecipePagination} from '../components/recipe-pagination.js';

const titleOrder = new Intl.Collator('ru', {sensitivity: 'base'});

export function favoriteMatches(state) {
  const matches = matchesRecipeFilters(state.favorites || [], state.favoriteFilters);
  return matches.sort((a, b) => {
    const order = state.favoriteFilters.sort === 'added'
      ? (b.favorited_at ? Date.parse(b.favorited_at) : -Infinity)
        - (a.favorited_at ? Date.parse(a.favorited_at) : -Infinity)
      : state.favoriteFilters.sort === 'time' ? a.cooking_time_minutes - b.cooking_time_minutes : 0;
    return order || titleOrder.compare(a.title, b.title) || a.id - b.id;
  });
}

export function favoritePage(state) {
  const matches = favoriteMatches(state);
  const {pageSize, offset} = state.favoriteFilters;
  const start = clampPageOffset(offset, pageSize, matches.length);
  const results = pageSize === 'all' ? matches : matches.slice(start, start + pageSize);
  return {count: matches.length, offset: start, results};
}

export function favoriteSearchCount(state) {
  const {offset, results, count} = favoritePage(state);
  return recipePageCount(offset, results.length, count);
}

export function renderFavoriteResults(state) {
  if (!state.favorites?.length) {
    return renderStatus({title: 'В избранном пусто', text: 'Сохраните рецепт закладкой, чтобы добавить его в рацион.', action: 'open-feed', actionLabel: 'Перейти в ленту'});
  }
  const {count, offset, results} = favoritePage(state);
  if (!results.length) {
    return renderStatus({title: 'Ничего не найдено', text: 'Измените условия поиска или сбросьте фильтры.'});
  }
  const pagination = (position) => renderRecipePagination({
    scope: 'favorites', size: state.favoriteFilters.pageSize, offset, count, position,
  });
  return `${pagination('top')}<div class="recipe-grid">${results.map((recipe) => renderRecipeTile(recipe, {
    isFavorite: true,
    busy: state.busy === `recipe-${recipe.id}`,
  })).join('')}</div>${pagination('bottom')}`;
}

export function renderFavoritesView(state) {
  if (!hasWorkspace(state.session)) {
    return renderStatus({kind: 'error', title: 'Не удалось открыть гостевое пространство',
      action: 'retry-session', actionLabel: 'Повторить'});
  }
  if (state.favoritesStatus === 'loading' || state.favoritesStatus === 'idle') {
    return renderStatus({kind: 'loading', title: 'Загружаем избранное'});
  }
  if (state.favoritesStatus === 'error') {
    return renderStatus({kind: 'error', title: 'Избранное не загрузилось', action: 'retry-favorites'});
  }
  return `<header class="page-heading"><h1>Избранное</h1></header>
    ${renderRecipeFilters('favorites', state.favoriteFilters, {
      extra: `<label>Сортировка<select data-change="favorites-sort" aria-controls="favorite-results">
        ${Object.entries(FAVORITE_SORTS).map(([id, label]) => `<option value="${id}" ${state.favoriteFilters.sort === id ? 'selected' : ''}>${label}</option>`).join('')}
      </select></label>`,
      summaryExtra: renderPageSize('favorites', state.favoriteFilters.pageSize),
      count: favoriteSearchCount(state), results: renderFavoriteResults(state),
    })}`;
}
