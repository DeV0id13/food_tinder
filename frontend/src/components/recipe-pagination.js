import {CATALOG_PAGE_SIZE, CATALOG_PAGE_SIZES} from '../constants.js';

export function parsePageSize(value) {
  const size = value === 'all' ? 'all' : Number(value);
  return CATALOG_PAGE_SIZES.includes(size) ? size : CATALOG_PAGE_SIZE;
}

export function parsePageOffset(value, size) {
  const offset = Number(value);
  return size !== 'all' && Number.isInteger(offset) && offset > 0
    && offset <= 2_147_483_647 && offset % size === 0 ? offset : 0;
}

export function clampPageOffset(offset, size, count) {
  return size === 'all' ? 0 : Math.min(offset, Math.floor(Math.max(0, count - 1) / size) * size);
}

export function renderPageSize(scope, size) {
  const resultsId = scope === 'catalog' ? 'recipe-results' : 'favorite-results';
  return `<label class="catalog-page-size">Рецептов на странице
    <select data-change="${scope}-page-size" aria-controls="${resultsId}">
      ${CATALOG_PAGE_SIZES.map((value) => `<option value="${value}" ${value === size ? 'selected' : ''}>${value === 'all' ? 'Все' : value}</option>`).join('')}
    </select></label>`;
}

export function recipePageCount(offset, length, count) {
  return `Показано: ${length ? offset + 1 : 0}–${offset + length} из ${count}`;
}

export function renderRecipePagination({scope, size, offset, count, position}) {
  if (size === 'all') return '';
  const total = Math.ceil(count / size);
  if (total <= 1) return '';
  const current = Math.floor(offset / size) + 1;
  const pages = [...new Set([1, total, current - 1, current, current + 1,
    ...(current <= 3 ? [2, 3, 4] : []),
    ...(current >= total - 2 ? [total - 3, total - 2, total - 1] : []),
  ])].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
  const button = (page, label, title, disabled = false, active = false) =>
    `<button type="button" class="catalog-page-button" data-action="${scope}-page"
      data-offset="${(page - 1) * size}" aria-label="${title}" ${active ? 'aria-current="page"' : ''}
      ${disabled ? 'disabled' : ''}>${label}</button>`;
  return `<nav class="catalog-pages catalog-pages-${position}" aria-label="${scope === 'catalog' ? 'Страницы каталога' : 'Страницы избранного'} (${position === 'top' ? 'сверху' : 'снизу'})">
    ${button(Math.max(1, current - 1), '‹', 'Предыдущая страница', current === 1)}
    ${pages.map((page, index) => `${index && page - pages[index - 1] > 1 ? '<span class="catalog-page-gap" aria-hidden="true">…</span>' : ''}${button(page, page, `Страница ${page}`, false, page === current)}`).join('')}
    ${button(Math.min(total, current + 1), '›', 'Следующая страница', current === total)}
  </nav>`;
}

