import {renderRecipeTile} from '../components/recipe-card.js';
import {renderRecipeFilters} from '../components/recipe-filters.js';
import {CATALOG_PAGE_SIZES, CATALOG_SORTS} from '../constants.js';
import {renderStatus} from '../utils/dom.js';

export function catalogSearchCount(state) {
  if (state.catalogStatus !== 'ready') return '';
  const {count, results} = state.catalog;
  const first = results.length ? state.catalogOffset + 1 : 0;
  return `Показано: ${first}–${state.catalogOffset + results.length} из ${count}`;
}

function renderCatalogPagination(state, position) {
  const size = state.catalogPageSize;
  if (size === 'all') return '';
  const total = Math.ceil(state.catalog.count / size);
  if (total <= 1) return '';
  const current = Math.floor(state.catalogOffset / size) + 1;
  const pages = [...new Set([1, total, current - 1, current, current + 1,
    ...(current <= 3 ? [2, 3, 4] : []),
    ...(current >= total - 2 ? [total - 3, total - 2, total - 1] : []),
  ])].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
  const button = (page, label, title, disabled = false, active = false) =>
    `<button type="button" class="catalog-page-button" data-action="catalog-page"
      data-offset="${(page - 1) * size}" aria-label="${title}" ${active ? 'aria-current="page"' : ''}
      ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<nav class="catalog-pages catalog-pages-${position}" aria-label="Страницы каталога (${position === 'top' ? 'сверху' : 'снизу'})">
    ${button(Math.max(1, current - 1), '‹', 'Предыдущая страница', current === 1)}
    ${pages.map((page, index) => `${index && page - pages[index - 1] > 1 ? '<span class="catalog-page-gap" aria-hidden="true">…</span>' : ''}${button(page, page, `Страница ${page}`, false, page === current)}`).join('')}
    ${button(Math.min(total, current + 1), '›', 'Следующая страница', current === total)}
  </nav>`;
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
  const signedIn = state.session.authenticated;
  return `<header class="page-heading"><h1>Все рецепты</h1></header>
    ${renderRecipeFilters('catalog', {
      query: state.catalogQuery, meal: state.catalogMeal, maxTime: state.catalogMaxTime,
    }, {
      extra: `<label>Сортировка<select data-change="catalog-sort" aria-controls="recipe-results">
        ${Object.entries(CATALOG_SORTS).map(([value, label]) => `<option value="${value}" ${state.catalogSort === value ? 'selected' : ''}>${label}</option>`).join('')}
      </select></label>
      <label class="catalog-favorites"><input type="checkbox" data-change="catalog-favorites" aria-controls="recipe-results"
        ${signedIn && state.catalogFavoritesOnly ? 'checked' : ''}
        ${signedIn ? '' : 'disabled aria-describedby="catalog-sign-in"'} /> Только избранные</label>`,
      note: signedIn ? '' : `<p id="catalog-sign-in"><button class="text-button" data-action="navigate" data-view="auth">Войдите</button>, чтобы фильтровать избранное.</p>`,
      summaryExtra: `<label class="catalog-page-size">Рецептов на странице
        <select data-change="catalog-page-size" aria-controls="recipe-results">
          ${CATALOG_PAGE_SIZES.map((size) => `<option value="${size}" ${size === state.catalogPageSize ? 'selected' : ''}>${size === 'all' ? 'Все' : size}</option>`).join('')}
        </select></label>`,
      count: catalogSearchCount(state), results: renderCatalogResults(state),
    })}`;
}
