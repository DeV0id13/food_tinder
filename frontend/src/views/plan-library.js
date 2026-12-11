import {picture} from '../components/recipe-card.js';
import {escapeAttr, escapeHtml, renderUnbrokenTitle} from '../utils/dom.js';
import {filterRecipes} from '../utils/search.js';

export function transferHandle(address, title, label, disabled) {
  return `<button type="button" class="plan-drag-handle" data-transfer-source ${address} ${disabled ? 'disabled' : ''}
    title="${escapeAttr(label)}" aria-label="${label}: ${escapeAttr(title)}" aria-describedby="plan-transfer-help" aria-pressed="false">
    <span aria-hidden="true">⠿</span></button>`;
}

export function renderLibraryResults(state, query) {
  if (state.favoritesStatus === 'loading' || state.favoritesStatus === 'idle') return '<p>Загружаем избранное…</p>';
  if (state.favoritesStatus === 'error') {
    return '<p>Избранное не загрузилось.</p><button class="text-button" data-action="retry-favorites">Повторить</button>';
  }
  const recipes = filterRecipes((state.favorites ?? []).filter((recipe) => recipe.is_active !== false), query);
  if (!recipes.length) {
    if (query.trim()) return '<p>По вашему запросу ничего не найдено.</p>';
    return `<div class="library-empty"><p>Сохраните блюда в избранное — из них можно составить меню.</p>
      <button type="button" class="button button-secondary button-small" data-action="open-recipes" ${state.busy ? 'disabled' : ''}>Выбрать рецепты</button></div>`;
  }
  return recipes.map((recipe) => `<article class="plan-library-card">
    <div class="plan-library-photo">${picture(recipe, 'slot-photo', true, '')}</div>
    <div><button id="library-recipe-${recipe.id}" type="button" class="plan-recipe-title" data-action="recipe-detail"
      data-recipe-id="${recipe.id}" aria-haspopup="dialog">${renderUnbrokenTitle(recipe.title)}</button>
      <p class="muted">${escapeHtml(recipe.cooking_time_minutes ?? '—')} мин</p></div>
    ${transferHandle(`data-recipe-id="${recipe.id}"`, recipe.title, 'Добавить в рацион', state.busy)}
  </article>`).join('');
}

export function renderPlanLibrary(state, {query, open}) {
  return `<details class="plan-library" data-plan-library ${open ? 'open' : ''}>
    <summary>Избранные рецепты</summary>
    <div class="plan-library-content">
      <label>Поиск рецептов<input type="search" data-library-search value="${escapeAttr(query)}" ${state.busy ? 'disabled' : ''}></label>
      <p id="plan-transfer-help" class="muted">Потяните за ⠿ или нажмите на него и выберите слот.</p>
      <div class="plan-library-results" data-library-results>${renderLibraryResults(state, query)}</div>
    </div>
  </details>`;
}
