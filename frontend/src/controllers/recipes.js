import {renderRecipeDetail} from '../components/recipe-card.js';
import {CATALOG_PAGE_SIZES} from '../constants.js';
import {setFavorites} from '../state/state.js';
import {renderStatus} from '../utils/dom.js';
import {UNDO_WINDOW_MS} from '../utils/swipe-notice.js';
import {favoritePage, favoriteSearchCount, renderFavoriteResults} from '../views/favorites-view.js';
import {catalogSearchCount, renderCatalogResults} from '../views/recipes-view.js';
import {visibleFeedRecipes} from '../views/feed-view.js';

export class RecipesController {
  constructor(app) {
    this.app = app;
    this.browser = app.browser;
    this.dialog = app.dialog;
    this.root = app.root;
    this.state = app.state;
    this.swipeTimer = null;
    this.catalogTimer = null;
    this.catalogAbort = null;
    this.browser?.document?.addEventListener('visibilitychange', () => this.updateSwipeNotice());
  }

  clearSwipeNotice() {
    clearTimeout(this.swipeTimer);
    this.swipeTimer = null;
    this.state.lastSwipe = null;
  }

  expireSwipeNotice() {
    if (this.state.lastSwipe?.deadline > this.app.now()) return;
    const notice = this.root.querySelector?.('[data-swipe-notice]');
    const focused = notice?.contains(this.browser?.document?.activeElement);
    this.clearSwipeNotice();
    notice?.remove();
    if (focused) this.focusFeedRecipe() || this.root.querySelector('#main-content')?.focus();
  }

  updateSwipeNotice() {
    clearTimeout(this.swipeTimer);
    this.expireSwipeNotice();
    if (!this.state.lastSwipe) return;
    const remaining = this.state.lastSwipe.deadline - this.app.now();
    const seconds = Math.ceil(remaining / 1000);
    const number = this.root.querySelector?.('[data-swipe-seconds]');
    const description = this.root.querySelector?.('[data-swipe-description]');
    if (number) {
      if (number.textContent !== String(seconds)) number.textContent = seconds;
      number.parentElement.style.setProperty('--swipe-progress', remaining / UNDO_WINDOW_MS);
    }
    if (description) {
      const text = `До окончания отмены — ${seconds} сек.`;
      if (description.textContent !== text) description.textContent = text;
    }
    const reducedMotion = this.browser?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const interval = reducedMotion || this.browser?.document?.hidden ? 1000 : 32;
    this.swipeTimer = setTimeout(() => this.updateSwipeNotice(), Math.min(interval, remaining % 1000 || 1000));
    this.swipeTimer?.unref?.();
  }

  async loadFeed(shouldRender = true, {continueGuest = false} = {}) {
    const request = this.app.beginRequest('feed');
    const current = () => this.app.isCurrentRequest('feed', request);
    this.state.feedStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      let feed = continueGuest && !request.session.authenticated && this.state.feed
        ? this.state.feed : await this.app.api.getFeed();
      if (!current()) return;
      if (!request.session.authenticated) {
        const visited = new Set();
        while (feed.next && !feed.results.some(({id}) => !this.state.guestHidden.has(id))) {
          if (visited.has(feed.next)) throw new Error('Pagination returned the same page twice.');
          visited.add(feed.next);
          const page = await this.app.api.getFeed(feed.next);
          if (!current()) return;
          // Keep the previous page so Undo can restore the last hidden recipe.
          const recipes = new Map([...feed.results, ...page.results].map((recipe) => [recipe.id, recipe]));
          feed = {...page, results: [...recipes.values()]};
        }
      }
      this.state.feed = feed;
      this.state.feedStatus = 'ready';
    } catch (error) {
      if (!current()) return;
      this.state.feedStatus = 'error';
      await this.app.handleError(error, current);
    }
    if (shouldRender && current()) this.app.render();
  }

  invalidateCatalog() {
    clearTimeout(this.catalogTimer);
    this.catalogAbort?.abort();
    this.catalogAbort = null;
  }

  paintCatalog() {
    const results = this.root.querySelector?.('[data-catalog-results]');
    if (results) results.innerHTML = renderCatalogResults(this.state);
    const count = this.root.querySelector?.('[data-catalog-count]');
    if (count) count.textContent = catalogSearchCount(this.state);
  }

  changeCatalogFilters({debounce = false} = {}) {
    this.state.catalogOffset = 0;
    this.app.navigation.writeRoute(true);
    if (!debounce) return this.loadCatalog();
    this.invalidateCatalog();
    this.state.catalogStatus = 'loading';
    this.paintCatalog();
    this.catalogTimer = setTimeout(() => this.loadCatalog(), 250);
  }

  changeCatalogPageSize(value) {
    const size = value === 'all' ? 'all' : Number(value);
    if (!CATALOG_PAGE_SIZES.includes(size) || size === this.state.catalogPageSize) return;
    this.state.catalogPageSize = size;
    this.state.catalogOffset = 0;
    this.app.navigation.writeRoute();
    return this.loadCatalog({animate: true});
  }

  async changeCatalogPage(offset) {
    const size = this.state.catalogPageSize;
    if (size === 'all' || !Number.isInteger(offset) || offset < 0
      || offset % size !== 0 || offset === this.state.catalogOffset) return;
    this.state.catalogOffset = offset;
    this.app.navigation.writeRoute();
    await this.loadCatalog({animate: true});
    if (this.state.view === 'recipes' && this.state.catalogOffset === offset) {
      this.root.querySelector?.('[data-catalog-results]')?.focus?.();
    }
  }

  async loadCatalog({animate = false} = {}) {
    this.invalidateCatalog();
    const abort = new AbortController();
    this.catalogAbort = abort;
    const request = this.app.beginRequest('catalog');
    const current = () => !abort.signal.aborted && this.app.isCurrentRequest('catalog', request);
    const state = this.state;
    state.catalogStatus = 'loading';
    this.paintCatalog();
    try {
      const page = await this.app.api.getRecipes({
        query: state.catalogQuery.trim(), meal: state.catalogMeal, maxTime: state.catalogMaxTime,
        favorites: state.session.authenticated && state.catalogFavoritesOnly, sort: state.catalogSort,
        offset: state.catalogOffset, pageSize: state.catalogPageSize, signal: abort.signal,
      });
      if (!current()) return;
      if (state.catalogPageSize !== 'all' && !page.results.length && state.catalogOffset >= page.count && state.catalogOffset) {
        state.catalogOffset = Math.floor(Math.max(0, page.count - 1) / state.catalogPageSize) * state.catalogPageSize;
        this.app.navigation.writeRoute(true);
        return this.loadCatalog({animate});
      }
      state.catalog = page;
      state.catalogStatus = 'ready';
    } catch (error) {
      if (!current()) return;
      state.catalogStatus = 'error';
      if (error?.details?.code === 'session_changed') await this.app.handleError(error, current);
    }
    if (current()) {
      this.paintCatalog();
      if (animate && this.state.view === 'recipes' && state.catalogStatus === 'ready') {
        this.app.motion.page('catalog');
      }
    }
  }

  async loadFavorites(shouldRender = true) {
    if (!this.state.session.authenticated) return;
    const request = this.app.beginRequest('favorites');
    const current = () => this.app.isCurrentRequest('favorites', request);
    this.state.favoritesStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      const favorites = await this.app.api.getFavorites();
      if (!current()) return;
      setFavorites(this.state, favorites);
      this.state.favoritesStatus = 'ready';
      this.normalizeFavoritePage();
    } catch (error) {
      if (!current()) return;
      this.state.favoritesStatus = 'error';
      await this.app.handleError(error, current);
    }
    if (shouldRender && current()) this.app.render();
  }

  normalizeFavoritePage() {
    if (this.state.favoritesStatus !== 'ready') return;
    const offset = favoritePage(this.state).offset;
    if (offset === this.state.favoriteFilters.offset) return;
    this.state.favoriteFilters.offset = offset;
    if (this.state.view === 'favorites') this.app.navigation.writeRoute(true);
  }

  changeFavoritePageSize(value) {
    const size = value === 'all' ? 'all' : Number(value);
    const filters = this.state.favoriteFilters;
    if (!CATALOG_PAGE_SIZES.includes(size) || filters.pageSize === size) return;
    filters.pageSize = size;
    filters.offset = 0;
    this.updateFavoriteResults({replace: false, reset: false, animate: true});
  }

  changeFavoritePage(offset) {
    const filters = this.state.favoriteFilters;
    if (filters.pageSize === 'all' || !Number.isInteger(offset) || offset < 0
      || offset % filters.pageSize !== 0 || offset === filters.offset) return;
    filters.offset = offset;
    this.updateFavoriteResults({replace: false, reset: false, animate: true});
    this.root.querySelector?.('[data-favorites-results]')?.focus?.();
  }

  updateFavoriteResults({replace = true, reset = true, animate = false} = {}) {
    if (reset) this.state.favoriteFilters.offset = 0;
    // Clamp before writing history, including after a filter shrinks the list.
    if (this.state.favoritesStatus === 'ready') this.state.favoriteFilters.offset = favoritePage(this.state).offset;
    this.app.navigation.writeRoute(replace);
    const results = this.root.querySelector?.('[data-favorites-results]');
    if (results) results.innerHTML = renderFavoriteResults(this.state);
    const count = this.root.querySelector?.('[data-favorites-count]');
    if (count) count.textContent = favoriteSearchCount(this.state);
    if (animate && this.state.view === 'favorites') this.app.motion.page('favorites');
  }

  async swipe(recipeId, action) {
    if (this.state.busy) return;
    const context = this.app.account.sessionContext();
    if (!this.state.session.authenticated) {
      if (action === 'dislike') {
        let completed = false;
        await this.app.runMutation(`recipe-${recipeId}`, async () => {
          const outgoing = this.app.motion.leaveFeed(recipeId, action);
          if (outgoing) await outgoing.finished.catch(() => {});
          if (!this.app.account.isCurrentSession(context)) return;
          this.state.guestHidden.add(recipeId);
          this.state.lastSwipe = {recipeId, message: 'Скрыто до перезагрузки', deadline: this.app.now() + UNDO_WINDOW_MS};
          completed = true;
        });
        if (!completed || !this.app.account.isCurrentSession(context)) return;
        this.app.motion.enterFeed(recipeId);
        this.focusUndo();
        if (this.state.feed?.next && !visibleFeedRecipes(this.state).length) {
          await this.loadFeed(true, {continueGuest: true});
          if (this.app.account.isCurrentSession(context) && this.state.lastSwipe?.recipeId === recipeId) {
            this.app.motion.enterFeed(recipeId);
            this.focusUndo();
          }
        }
        return;
      }
      return this.app.account.showAuth('Войдите, чтобы сохранить выбранный рецепт.', {action: 'like', recipeId});
    }
    let succeeded = false;
    await this.app.runMutation(`recipe-${recipeId}`, async () => {
      const result = await this.app.api.swipe(recipeId, action);
      if (!this.app.account.isCurrentSession(context)) return;
      const message = action === 'like' ? 'Добавлено в избранное' : 'Скрыто до завтра';
      const remaining = result?.undo_remaining_ms ?? UNDO_WINDOW_MS;
      const deadline = this.app.now() + Math.min(UNDO_WINDOW_MS, remaining);
      const outgoing = this.app.motion.leaveFeed(recipeId, action);
      if (outgoing) await outgoing.finished.catch(() => {});
      if (!this.app.account.isCurrentSession(context)) return;
      this.state.lastSwipe = result?.undo_token ? {recipeId, token: result.undo_token, message, deadline} : null;
      if (this.state.feed) {
        const previous = this.state.feed;
        const results = previous.results.filter(({id}) => id !== recipeId);
        this.state.feed = {...previous, results,
          count: Math.max(results.length, (previous.count ?? previous.results.length) - 1)};
      }
      succeeded = true;
      if (!this.state.lastSwipe) this.app.toast(message);
    });
    if (!succeeded || !this.app.account.isCurrentSession(context)) return;
    const entered = this.app.motion.enterFeed(recipeId);
    this.focusUndo();
    await Promise.all([
      this.loadFeed(false),
      action === 'like' ? this.loadFavorites(false) : undefined,
    ]);
    if (this.app.account.isCurrentSession(context) && !this.state.busy && this.state.view === 'feed') {
      const focusedUndo = this.browser?.document?.activeElement?.dataset?.action === 'undo-swipe';
      this.app.render();
      this.app.motion.enterFeed(entered);
      if (focusedUndo) this.focusUndo();
    }
  }

  focusUndo() {
    if (this.state.view === 'feed') {
      this.root.querySelector?.('[data-action="undo-swipe"]')?.focus({preventScroll: true});
    }
  }

  async undoSwipe() {
    this.expireSwipeNotice();
    const swipe = this.state.lastSwipe;
    if (!swipe || this.state.busy) return;
    const context = this.app.account.sessionContext();
    if (!context.authenticated) {
      this.state.guestHidden.delete(swipe.recipeId);
      this.clearSwipeNotice();
      this.app.render();
      this.app.toast('Действие отменено');
      this.focusFeedRecipe();
      return;
    }
    let completed = false;
    await this.app.runMutation('undo-swipe', async () => {
      let message = 'Действие отменено';
      try {
        await this.app.api.undoSwipe(swipe.token);
      } catch (error) {
        if (error.status !== 409) throw error;
        message = 'Это действие уже нельзя отменить';
      }
      if (!this.app.account.isCurrentSession(context)) return;
      this.clearSwipeNotice();
      await Promise.all([this.loadFeed(false), this.loadFavorites(false)]);
      if (!this.app.account.isCurrentSession(context)) return;
      this.app.toast(message);
      completed = true;
    });
    if (completed && this.app.account.isCurrentSession(context)) this.focusFeedRecipe();
  }

  focusFeedRecipe() {
    const recipe = this.state.view === 'feed'
      && this.root.querySelector?.('.feature-recipe [data-action="recipe-detail"]');
    if (recipe) recipe.focus();
    return Boolean(recipe);
  }

  isFavoriteRecipe(recipeId) {
    return this.state.favoriteIds.has(recipeId) || (this.state.view === 'recipes'
      && this.state.catalogFavoritesOnly && this.state.catalog?.results.some(({id}) => id === recipeId));
  }

  syncDetailFavorite() {
    const button = this.dialog.open && this.dialog.querySelector?.('.detail-intro [data-action="toggle-favorite"]');
    if (!button?.dataset?.recipeId) return;
    const selected = Boolean(this.isFavoriteRecipe(Number(button.dataset.recipeId)));
    const label = selected ? 'Убрать из избранного' : 'Добавить в избранное';
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute('aria-label', label);
    button.title = label;
    button.disabled = Boolean(this.state.busy || (this.state.session.authenticated
      && this.state.favoritesStatus === 'loading'));
  }

  async toggleFavorite(recipeId, {desired} = {}) {
    if (this.state.busy) return;
    if (!this.state.session.authenticated) {
      return this.app.account.showAuth('Войдите, чтобы сохранить выбранный рецепт.', {action: 'favorite', recipeId});
    }
    const selected = Boolean(this.isFavoriteRecipe(recipeId));
    const shouldFavorite = desired ?? !selected;
    if (desired !== undefined && selected === desired) return;
    const context = this.app.account.sessionContext();
    const view = this.state.view;
    let succeeded = false;
    await this.app.runMutation(`recipe-${recipeId}`, async () => {
      await this.app.api.setFavorite(recipeId, shouldFavorite);
      if (!this.app.account.isCurrentSession(context)) return;
      if (this.state.lastSwipe?.recipeId === recipeId) this.clearSwipeNotice();
      if (!shouldFavorite && this.state.favoritesStatus === 'ready') {
        this.app.beginRequest('favorites');
        setFavorites(this.state, this.state.favorites.filter(({id}) => id !== recipeId));
        this.normalizeFavoritePage();
      } else {
        await this.loadFavorites(false);
      }
      if (this.state.view === 'recipes' && this.state.catalogFavoritesOnly) await this.loadCatalog();
      if (this.app.account.isCurrentSession(context)) {
        succeeded = true;
        this.app.toast(shouldFavorite ? 'Добавлено в избранное' : 'Удалено из избранного');
      }
    });
    if (this.app.account.isCurrentSession(context) && this.state.view === view) {
      if (succeeded) this.app.motion.favorite(recipeId, shouldFavorite);
      const button = this.dialog.open && this.dialog.querySelector?.('.detail-intro [data-action="toggle-favorite"]');
      const feedback = button?.dataset?.recipeId === String(recipeId)
        && this.dialog.querySelector?.('[data-detail-feedback]');
      if (feedback) feedback.textContent = succeeded
        ? (shouldFavorite ? 'Добавлено в избранное' : 'Удалено из избранного')
        : 'Не удалось сохранить изменение. Попробуйте ещё раз.';
    }
  }

  async openRecipeDetail(recipeId) {
    this.app.plans.slotPicker = null;
    const request = this.app.beginRequest('recipe-detail');
    const current = () => this.dialog.open
      && this.app.isCurrentRequest('recipe-detail', request);
    this.dialog.innerHTML = renderStatus({kind: 'loading', title: 'Загружаем рецепт'});
    if (!this.dialog.open) this.dialog.showModal();
    try {
      const recipe = await this.app.api.getRecipe(recipeId);
      if (current()) {
        this.dialog.innerHTML = renderRecipeDetail(recipe, {isFavorite: Boolean(this.isFavoriteRecipe(recipeId)),
          busy: Boolean(this.state.busy)});
        this.syncDetailFavorite();
      }
    } catch (error) {
      if (!current()) return;
      await this.app.handleError(error, () => current() && this.app.account.isCurrentSession(request.session));
      if (!current()) return;
      this.dialog.innerHTML = `${renderStatus({kind: 'error', title: 'Рецепт не загрузился', text: 'Закройте окно и попробуйте снова.'})}<button class="button button-secondary" data-action="close-dialog">Закрыть</button>`;
      this.app.render();
    }
  }
}
