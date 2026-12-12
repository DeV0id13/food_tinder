import {apiErrorMessage} from '../api/errors.js';
import {escapeHtml, renderStatus} from '../utils/dom.js';
import {renderAuthView} from './auth-view.js';
import {renderFavoritesView} from './favorites-view.js';
import {renderFeedView} from './feed-view.js';
import {renderPlansView} from './plans-view.js';
import {renderRecipesView} from './recipes-view.js';
import {renderShoppingView} from './shopping-view.js';
import {renderSwipeNotice} from '../utils/swipe-notice.js';
import {plansUnavailable} from '../components/plans-error.js';

const NAV_ITEMS = [
  ['feed', 'Лента'],
  ['recipes', 'Рецепты'],
  ['favorites', 'Избранное'],
  ['plans', 'Рационы'],
  ['shopping', 'Покупки'],
];

function viewContent(state, library) {
  if (state.initialLoading) {
    return renderStatus({kind: 'loading', title: 'Загружаем FoodTinder'});
  }
  const renderers = {
    feed: renderFeedView,
    recipes: renderRecipesView,
    favorites: renderFavoritesView,
    plans: renderPlansView,
    shopping: renderShoppingView,
    auth: renderAuthView,
  };
  return (renderers[state.view] || renderFeedView)(state, library);
}

function errorBanner(state) {
  if (!state.error) return '';
  // The section explains a missing collection endpoint; do not add an unrelated "not found" banner.
  if (['plans', 'shopping'].includes(state.view) && plansUnavailable(state)
    && state.error === state.plansError) return '';
  const login = state.error.type === 'auth' && state.view !== 'auth'
    ? '<button class="banner-link" data-action="show-auth">Войти снова</button>'
    : '';
  return `<div class="error-banner" role="alert" tabindex="-1"><span id="form-server-error">${escapeHtml(apiErrorMessage(state.error))}</span>${login}<button class="banner-close" data-action="dismiss-error" aria-label="Закрыть">×</button></div>`;
}

export function renderShell(state, library) {
  if (state.checkingSession) {
    return `<main id="main-content" tabindex="-1">${state.error
      ? renderStatus({kind: 'error', title: 'Не удалось проверить сессию', action: 'recheck-session'})
      : renderStatus({kind: 'loading', title: 'Проверяем сессию'})}</main>`;
  }
  return `<a class="skip-link" href="#main-content">К содержимому</a>
    <div class="app-shell">
      <header class="site-header">
        <button class="brand" data-action="open-feed"${state.busy === 'save-plan' ? ' disabled' : ''} aria-label="FoodTinder, на главную">FoodTinder</button>
        <nav class="site-nav" aria-label="Основная навигация">
          ${NAV_ITEMS.map(([view, label]) => `<button class="nav-item" data-action="navigate" data-view="${view}"${state.busy === 'save-plan' ? ' disabled' : ''}${state.view === view ? ' aria-current="page"' : ''}>${label}<span class="nav-underline" aria-hidden="true"></span></button>`).join('')}
        </nav>
        <button class="account-button" title="${state.session.authenticated ? 'Аккаунт' : 'Гостевой режим — войти или зарегистрироваться'}" data-action="navigate" data-view="auth"${state.busy === 'save-plan' ? ' disabled' : ''}${state.view === 'auth' ? ' aria-current="page"' : ''}>
          ${state.session.authenticated ? 'Аккаунт' : 'Войти'}<span class="nav-underline" aria-hidden="true"></span>
        </button>
      </header>
      ${errorBanner(state)}
      <main id="main-content" tabindex="-1">${renderSwipeNotice(state.lastSwipe, state.busy)}${viewContent(state, library)}</main>
      <footer class="site-footer"><span>FoodTinder</span><a href="/assets/editorial/photo-credits.html">Авторы фотографий</a></footer>
    </div>`;
}
