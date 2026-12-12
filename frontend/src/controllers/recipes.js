import {renderRecipeDetail, renderRecipeDialog} from '../components/recipe-card.js';
import {CATALOG_PAGE_SIZES} from '../constants.js';
import {hasWorkspace, setFavorites} from '../state/state.js';
import {renderStatus} from '../utils/dom.js';
import {UNDO_WINDOW_MS} from '../utils/swipe-notice.js';
import {favoritePage, favoriteSearchCount, renderFavoriteResults} from '../views/favorites-view.js';
import {catalogSearchCount, renderCatalogResults} from '../views/recipes-view.js';
import {renderLibraryResults} from '../views/plan-library.js';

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
    this.detailRecipe = null;
    this.favoriteChanges = new Map();
    this.favoriteReadChanges = null;
    this.pendingFavoriteChecks = new Set();
    this.browser?.document?.addEventListener('visibilitychange', () => {
      this.updateSwipeNotice();
      if (!this.browser.document.hidden) {
        for (const id of [...this.pendingFavoriteChecks]) this.finishFavoriteCheck(id);
      }
    });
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

  async loadFeed(shouldRender = true) {
    const request = this.app.beginRequest('feed');
    const current = () => this.app.isCurrentRequest('feed', request);
    this.state.feedStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      const feed = await this.app.api.getFeed();
      if (!current()) return;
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

  async loadCatalog({animate = false, background = false} = {}) {
    this.invalidateCatalog();
    const abort = new AbortController();
    this.catalogAbort = abort;
    const request = this.app.beginRequest('catalog');
    const current = () => !abort.signal.aborted && this.app.isCurrentRequest('catalog', request);
    const state = this.state;
    if (!background) {
      state.catalogStatus = 'loading';
      this.paintCatalog();
    }
    try {
      const page = await this.app.api.getRecipes({
        query: state.catalogQuery.trim(), meal: state.catalogMeal, maxTime: state.catalogMaxTime,
        favorites: hasWorkspace(state.session) && state.catalogFavoritesOnly, sort: state.catalogSort,
        offset: state.catalogOffset, pageSize: state.catalogPageSize, signal: abort.signal,
      });
      if (!current()) return;
      if (state.catalogPageSize !== 'all' && !page.results.length && state.catalogOffset >= page.count && state.catalogOffset) {
        state.catalogOffset = Math.floor(Math.max(0, page.count - 1) / state.catalogPageSize) * state.catalogPageSize;
        this.app.navigation.writeRoute(true);
        return this.loadCatalog({animate, background});
      }
      state.catalog = page;
      state.catalogStatus = 'ready';
    } catch (error) {
      if (!current()) return;
      if (background && error?.details?.code !== 'session_changed') return;
      state.catalogStatus = 'error';
      if (error?.details?.code === 'session_changed') await this.app.handleError(error, current);
    }
    if (current()) {
      this.paintCatalogPreservingBookmark();
      this.app.navigation.restoreScroll();
      if (animate && this.state.view === 'recipes' && state.catalogStatus === 'ready') {
        this.app.motion.page('catalog');
      }
    }
  }

  async loadFavorites(shouldRender = true) {
    if (!hasWorkspace(this.state.session)) return;
    const request = this.app.beginRequest('favorites');
    const current = () => this.app.isCurrentRequest('favorites', request);
    const changes = new Map();
    this.favoriteReadChanges = changes;
    this.state.favoritesStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      const favorites = await this.app.api.getFavorites();
      if (!current()) return;
      const merged = new Map(favorites.map((recipe) => [recipe.id, recipe]));
      for (const [id, recipe] of changes) {
        if (recipe) merged.set(id, recipe);
        else merged.delete(id);
      }
      setFavorites(this.state, [...merged.values()]);
      this.state.favoritesStatus = 'ready';
      this.normalizeFavoritePage();
    } catch (error) {
      if (!current()) return;
      this.state.favoritesStatus = 'error';
      await this.app.handleError(error, current);
    } finally {
      if (this.favoriteReadChanges === changes) this.favoriteReadChanges = null;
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

  async swipe(recipeId, action, {keyboard = false} = {}) {
    if (this.state.busy) return;
    const context = this.app.account.sessionContext();
    if (!hasWorkspace(this.state.session)) return this.app.account.retrySession();
    let succeeded = false;
    await this.app.runMutation(`recipe-${recipeId}`, async () => {
      const started = this.app.now();
      const result = await this.app.api.swipe(recipeId, action);
      if (!this.app.account.isCurrentSession(context)) return;
      const until = result?.disliked_until
        ? new Intl.DateTimeFormat('ru', {day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit'})
          .format(new Date(result.disliked_until))
        : 'следующей полуночи UTC';
      const message = action === 'like' ? 'Добавлено в избранное' : `Скрыто до ${until}`;
      const remaining = result?.undo_remaining_ms ?? UNDO_WINDOW_MS;
      // The server started its clock during this request. Using the local send
      // time as the lower bound also covers response delay, without clock sync.
      const deadline = started + Math.min(UNDO_WINDOW_MS, remaining);
      const outgoing = this.app.motion.leaveFeed(recipeId, action);
      if (outgoing) await outgoing.finished.catch(() => {});
      if (!this.app.account.isCurrentSession(context)) return;
      this.state.lastSwipe = result?.undo_token && deadline > this.app.now()
        ? {recipeId, token: result.undo_token, message, deadline} : null;
      if (action === 'like') this.confirmFavorite(result, recipeId, true);
      if (this.state.feed) {
        const previous = this.state.feed;
        const results = previous.results.filter(({id}) => id !== recipeId);
        this.state.feed = {...previous, results,
          count: Math.max(results.length, (previous.count ?? previous.results.length) - 1)};
      }
      succeeded = true;
      if (!this.state.lastSwipe) this.app.toast(message);
    });
    this.finishFavoriteCheck(recipeId);
    if (!succeeded || !this.app.account.isCurrentSession(context)) return;
    const entered = this.app.motion.enterFeed(recipeId);
    if (keyboard) this.focusSwipeAction(action);
    else this.focusUndo();
    await this.loadFeed(false);
    if (this.app.account.isCurrentSession(context) && !this.state.busy && this.state.view === 'feed') {
      const focused = this.browser?.document?.activeElement?.dataset;
      const focusedUndo = focused?.action === 'undo-swipe';
      const focusedSwipe = focused?.action === 'swipe' ? focused.swipe : null;
      const focusedFallback = ['open-recipes', 'retry-feed'].includes(focused?.action);
      this.app.render();
      this.app.motion.enterFeed(entered);
      if (focusedUndo) this.focusUndo();
      else if (focusedSwipe || (keyboard && focusedFallback)) this.focusSwipeAction(focusedSwipe || action);
    }
  }

  focusSwipeAction(action) {
    if (this.state.view !== 'feed') return;
    const target = this.root.querySelector?.(`.feature-recipe [data-swipe="${action}"]`)
      ?? this.root.querySelector?.('[data-action="open-recipes"], [data-action="retry-feed"]')
      ?? this.root.querySelector?.('#main-content');
    target?.focus({preventScroll: true});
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
    if (!hasWorkspace(this.state.session)) return this.app.account.retrySession();
    let completed = false;
    await this.app.runMutation('undo-swipe', async () => {
      let message = 'Действие отменено';
      try {
        const result = await this.app.api.undoSwipe(swipe.token);
        if (!this.app.account.isCurrentSession(context)) return;
        if (result?.is_favorite !== undefined) this.confirmFavorite(result, swipe.recipeId, result.is_favorite);
      } catch (error) {
        if (error.status !== 409) throw error;
        message = 'Это действие уже нельзя отменить';
      }
      if (!this.app.account.isCurrentSession(context)) return;
      this.clearSwipeNotice();
      await Promise.all([
        this.loadFeed(false),
        message === 'Действие отменено' ? undefined : this.loadFavorites(false),
      ]);
      if (!this.app.account.isCurrentSession(context)) return;
      this.app.toast(message);
      completed = true;
    });
    this.finishFavoriteCheck(swipe.recipeId);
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

  resetFavorites() {
    this.favoriteChanges.clear();
    this.favoriteReadChanges = null;
    this.pendingFavoriteChecks.clear();
    this.detailRecipe = null;
  }

  knownRecipe(id) {
    return this.state.favorites?.find((recipe) => recipe.id === id)
      ?? this.state.feed?.results.find((recipe) => recipe.id === id)
      ?? this.state.catalog?.results.find((recipe) => recipe.id === id)
      ?? (this.detailRecipe?.id === id ? this.detailRecipe : null);
  }

  confirmFavorite(result, id, desired) {
    this.app.beginRequest(`favorite-${id}`);
    const change = {id, selected: result?.is_favorite ?? desired, date: result?.favorited_at ?? null};
    this.receiveFavorite(change);
    this.app.account.publish({type: 'favorite', owner: this.state.session.id, id});
  }

  async checkFavorite(id) {
    if (!Number.isInteger(id) || id < 1) return;
    if (this.state.busy === `recipe-${id}` || (this.state.busy === 'undo-swipe' && this.state.lastSwipe?.recipeId === id)) {
      this.pendingFavoriteChecks.add(id);
      return;
    }
    const key = `favorite-${id}`;
    const request = this.app.beginRequest(key);
    const current = () => this.app.isCurrentRequest(key, request);
    try {
      const result = await this.app.api.getFavorite(id);
      if (current()) this.receiveFavorite({id, selected: result.is_favorite, date: result.favorited_at});
    } catch (error) {
      if (!current()) return;
      if (error?.details?.code === 'session_changed') await this.app.handleError(error, current);
      else this.pendingFavoriteChecks.add(id);
    }
  }

  finishFavoriteCheck(id) {
    if (this.pendingFavoriteChecks.delete(id)) this.checkFavorite(id);
  }

  async receiveFavorite(change) {
    const {id, selected, date} = change;
    if (!Number.isInteger(id) || typeof selected !== 'boolean') return;
    this.favoriteChanges.set(id, change);
    const context = this.app.account.sessionContext();
    const current = () => this.app.account.isCurrentSession(context) && this.favoriteChanges.get(id) === change;
    const known = this.knownRecipe(id);
    if (selected) this.state.favoriteIds.add(id);
    else this.state.favoriteIds.delete(id);
    this.applyFavorite(id, selected && known ? {...known, favorited_at: date} : null, selected);
    if (selected && !known) {
      try {
        const recipe = await this.app.api.getRecipe(id);
        if (current()) this.applyFavorite(id, {...recipe, favorited_at: date}, true);
      } catch (error) {
        if (current() && error?.details?.code === 'session_changed') await this.app.handleError(error, current);
      }
    }
    if (current()) this.favoriteChanges.delete(id);
  }

  applyFavorite(id, recipe, selected) {
    const state = this.state;
    if (!selected || recipe) {
      this.favoriteReadChanges?.set(id, recipe);
      if (state.favorites) {
        const favorites = state.favorites.filter((entry) => entry.id !== id);
        if (recipe) favorites.push(recipe);
        state.favorites = favorites;
      }
    }
    this.paintFavorites();
    const library = this.root.querySelector?.('[data-library-results]');
    if (library) {
      this.app.plans.transfer.cancel();
      const focused = this.browser?.document?.activeElement;
      const focusedId = library.contains(focused) ? focused.id : null;
      library.innerHTML = renderLibraryResults(state, this.app.plans.libraryQuery);
      if (focusedId) (this.browser.document.getElementById(focusedId)
        ?? this.root.querySelector('[data-library-search]'))?.focus({preventScroll: true});
    }
    if (state.view === 'recipes' && state.catalogFavoritesOnly && state.catalog && (!selected || recipe)) {
      if (!selected && state.catalog.results.some((entry) => entry.id === id)) {
        state.catalog = {...state.catalog, count: state.catalog.count - 1,
          results: state.catalog.results.filter((entry) => entry.id !== id)};
        this.paintCatalogPreservingBookmark();
      }
      this.loadCatalog({background: true});
    }
  }

  bookmarkFocusIndex(section, active) {
    const results = this.root.querySelector?.(`[data-${section}-results]`);
    return Math.max(0, [...(results?.querySelectorAll?.('[data-action="toggle-favorite"]') ?? [])].indexOf(active));
  }

  paintCatalogPreservingBookmark() {
    const active = this.browser?.document?.activeElement;
    const id = active?.dataset?.action === 'toggle-favorite' ? active.dataset.recipeId : null;
    const index = this.bookmarkFocusIndex('catalog', active);
    this.paintCatalog();
    this.restoreBookmarkFocus(id, 'catalog', index);
  }

  restoreBookmarkFocus(id, section, index = 0) {
    if (!id) return;
    const results = this.root.querySelector?.(`[data-${section}-results]`);
    const exact = results?.querySelector?.(`[data-action="toggle-favorite"][data-recipe-id="${id}"]`);
    const buttons = [...(results?.querySelectorAll?.('[data-action="toggle-favorite"]') ?? [])];
    const next = exact ?? buttons[Math.min(index, buttons.length - 1)]
      ?? results?.querySelector?.('[data-action]') ?? results;
    (next ?? this.root.querySelector?.('#main-content'))?.focus({preventScroll: true});
  }

  paintFavorites() {
    if (this.state.view === 'favorites' && this.state.favoritesStatus === 'ready') {
      this.normalizeFavoritePage();
      if (!this.root.querySelector?.('[data-favorites-results]')) return this.app.render();
      const active = this.browser?.document?.activeElement;
      const results = this.root.querySelector?.('[data-favorites-results]');
      const focusedBookmark = active?.dataset?.action === 'toggle-favorite' && results?.contains?.(active);
      const index = this.bookmarkFocusIndex('favorites', active);
      this.updateFavoriteResults({reset: false});
      if (focusedBookmark) this.restoreBookmarkFocus(active.dataset.recipeId, 'favorites', index);
    } else {
      for (const button of this.root.querySelectorAll?.('[data-action="toggle-favorite"]') ?? []) {
        this.syncBookmark(button);
      }
    }
    this.syncDetailFavorite();
  }

  syncBookmark(button) {
    const selected = Boolean(this.isFavoriteRecipe(Number(button.dataset.recipeId)));
    const label = selected ? 'Убрать из избранного' : 'Добавить в избранное';
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('aria-disabled', String(Boolean(this.state.busy)));
  }

  syncDetailFavorite() {
    const button = this.dialog.open && this.dialog.querySelector?.('.detail-intro [data-action="toggle-favorite"]');
    if (!button?.dataset?.recipeId) return;
    this.syncBookmark(button);
  }

  async toggleFavorite(recipeId, {desired} = {}) {
    if (this.state.busy) return;
    if (!hasWorkspace(this.state.session)) return this.app.account.retrySession();
    const selected = Boolean(this.isFavoriteRecipe(recipeId));
    const shouldFavorite = desired ?? !selected;
    if (desired !== undefined && selected === desired) return;
    const context = this.app.account.sessionContext();
    const view = this.state.view;
    let succeeded = false;
    await this.app.runMutation(`recipe-${recipeId}`, async () => {
      const result = await this.app.api.setFavorite(recipeId, shouldFavorite);
      if (!this.app.account.isCurrentSession(context)) return;
      if (this.state.lastSwipe?.recipeId === recipeId) this.clearSwipeNotice();
      this.confirmFavorite(result, recipeId, shouldFavorite);
      if (this.app.account.isCurrentSession(context)) {
        succeeded = true;
        this.app.toast(shouldFavorite ? 'Добавлено в избранное' : 'Удалено из избранного');
      }
    }, () => this.paintFavorites());
    this.finishFavoriteCheck(recipeId);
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

  async openRecipeDetail(recipeId, trigger) {
    this.app.plans.slotPicker = null;
    const request = this.app.beginRequest('recipe-detail');
    const current = () => this.dialog.open
      && this.app.isCurrentRequest('recipe-detail', request);
    this.detailRecipe = null;
    this.app.navigation.recipeOpener = {id: recipeId, trigger, view: this.state.view};
    this.dialog.setAttribute?.('aria-label', 'Рецепт');
    this.dialog.removeAttribute?.('aria-labelledby');
    this.dialog.innerHTML = renderRecipeDialog();
    const body = this.dialog.querySelector?.('[data-recipe-dialog-body]') ?? this.dialog;
    body.innerHTML = renderStatus({kind: 'loading', title: 'Загружаем рецепт'});
    if (!this.dialog.open) this.dialog.showModal();
    this.dialog.querySelector?.('[data-action="close-dialog"]')?.focus();
    try {
      const recipe = await this.app.api.getRecipe(recipeId);
      if (current()) {
        this.detailRecipe = recipe;
        body.innerHTML = renderRecipeDetail(recipe, {isFavorite: Boolean(this.isFavoriteRecipe(recipeId)),
          busy: Boolean(this.state.busy)});
        this.dialog.setAttribute?.('aria-labelledby', 'dialog-title');
        this.syncDetailFavorite();
      }
    } catch (error) {
      if (!current()) return;
      if (error?.details?.code === 'session_changed') await this.app.handleError(error, current);
      if (!current()) return;
      body.innerHTML = renderStatus({kind: 'error', title: 'Рецепт не загрузился', text: 'Закройте окно и попробуйте снова.'});
    }
  }
}
