import {hasWorkspace} from '../state/state.js';
import {renderRecipeTile} from '../components/recipe-card.js';
import {renderRecipeFilters} from '../components/recipe-filters.js';
import {CATALOG_SORTS} from '../constants.js';
import {recipePageCount, renderPageSize, renderRecipePagination} from '../components/recipe-pagination.js';
import {renderStatus} from '../utils/dom.js';

export function catalogSearchCount(state) {
  if (state.catalogStatus !== 'ready') return '';
  const {count, results} = state.catalog;
  return recipePageCount(state.catalogOffset, results.length, count);
}

function renderCatalogPagination(state, position) {
  return renderRecipePagination({scope: 'catalog', size: state.catalogPageSize,
    offset: state.catalogOffset, count: state.catalog.count, position});
}

export function renderCatalogResults(state) {
  if (state.catalogStatus === 'loading' || state.catalogStatus === 'idle') {
    return renderStatus({kind: 'loading', title: 'Загружаем каталог'});
  }
  if (state.catalogStatus === 'error') {
    return renderStatus({kind: 'error', title: 'Каталог не загрузился', action: 'retry-recipes'});
  }
  const {results} = state.catalog;
  if (!results.length) {
    return renderStatus({title: 'Ничего не найдено', text: 'Измените условия поиска или сбросьте фильтры.'});
  }
  return `${renderCatalogPagination(state, 'top')}<div class="recipe-grid">${results.map((recipe) => renderRecipeTile(recipe, {
    isFavorite: state.catalogFavoritesOnly || state.favoriteIds.has(recipe.id),
    busy: Boolean(state.busy),
  })).join('')}</div>
    ${renderCatalogPagination(state, 'bottom')}`;
}

export function renderRecipesView(state) {
  const workspace = hasWorkspace(state.session);
  return `<header class="page-heading"><h1>Все рецепты</h1></header>
    ${renderRecipeFilters('catalog', {
      query: state.catalogQuery, meal: state.catalogMeal, maxTime: state.catalogMaxTime,
    }, {
      extra: `<label>Сортировка<select data-change="catalog-sort" aria-controls="recipe-results">
        ${Object.entries(CATALOG_SORTS).map(([value, label]) => `<option value="${value}" ${state.catalogSort === value ? 'selected' : ''}>${label}</option>`).join('')}
      </select></label>
      <label class="catalog-favorites"><input type="checkbox" data-change="catalog-favorites" aria-controls="recipe-results"
        ${workspace && state.catalogFavoritesOnly ? 'checked' : ''}
        ${workspace ? '' : 'disabled aria-describedby="catalog-sign-in"'} /> Только избранные</label>`,
      note: workspace ? '' : `<p id="catalog-sign-in"><button class="text-button" data-action="retry-session">Повторить подключение</button>, чтобы фильтровать избранное.</p>`,
      summaryExtra: renderPageSize('catalog', state.catalogPageSize),
      count: catalogSearchCount(state), results: renderCatalogResults(state),
    })}`;
}
