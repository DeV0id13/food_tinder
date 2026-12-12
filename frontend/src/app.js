import {ApiError} from './api/errors.js';
import {createInitialState, defaultCatalogFilters, defaultFavoriteFilters, hasWorkspace} from './state/state.js';
import {readRoute} from './utils/routes.js';
import {InterfaceMotion} from './utils/motion.js';
import {showFeedIntroduction} from './utils/feed-introduction.js';
import {renderShell} from './views/shell.js';
import {renderLibraryResults} from './views/plan-library.js';
import {AccountController} from './controllers/account.js';
import {RecipesController} from './controllers/recipes.js';
import {PlansController} from './controllers/plans.js';
import {ShoppingController} from './controllers/shopping.js';
import {NavigationController} from './controllers/navigation.js';

export class FoodTinderApp {
  constructor({root, dialog, introDialog, toast, api, browser = globalThis.window, now = () => performance.now()}) {
    this.root = root;
    this.dialog = dialog;
    this.introDialog = introDialog;
    this.toastElement = toast;
    this.api = api;
    this.browser = browser;
    this.now = now;
    this.state = createInitialState();
    this.api.setSession?.(this.state.session);
    this.initializingSession = false;
    this.requestVersions = new Map();
    this.toastTimer = null;
    this.mutation = null;
    this.motion = new InterfaceMotion(root, browser);
    this.renderedSwipe = null;
    this.account = new AccountController(this);
    this.recipes = new RecipesController(this);
    this.plans = new PlansController(this);
    this.shopping = new ShoppingController(this);
    this.navigation = new NavigationController(this);
    this.root.addEventListener('click', (event) => this.onClick(event));
    this.root.addEventListener('submit', (event) => this.onSubmit(event));
    this.root.addEventListener('change', (event) => this.onChange(event));
    this.root.addEventListener('input', (event) => this.onInput(event));
    this.dialog.addEventListener('click', (event) => this.onClick(event));
    this.dialog.addEventListener('submit', (event) => this.onSubmit(event));
    this.dialog.addEventListener('input', (event) => this.onInput(event));
    this.dialog.addEventListener('change', (event) => this.onChange(event));
  }

  render() {
    this.recipes.expireSwipeNotice();
    this.navigation.watchUnsavedChanges();
    const {options, scroll} = this.plans.prepareRender();
    const previousNav = this.motion.captureNavigation(this.state.view);
    this.root.innerHTML = renderShell(this.state, options);
    this.plans.restoreRender(scroll);
    this.shopping.restoreMixedMarks();
    this.motion.animateNavigation(previousNav);
    this.motion.sync();
    if (this.state.lastSwipe && this.state.lastSwipe !== this.renderedSwipe) this.motion.notice();
    this.renderedSwipe = this.state.lastSwipe;
    this.recipes.updateSwipeNotice();
    this.recipes.syncDetailFavorite();
    this.navigation.restoreScroll();
    if (this.state.view === 'feed' && !this.state.initialLoading && !this.state.checkingSession
      && !this.dialog.open) {
      showFeedIntroduction(this.introDialog, this.browser);
    }
  }

  beginRequest(key) {
    const version = (this.requestVersions.get(key) || 0) + 1;
    this.requestVersions.set(key, version);
    return {version, session: this.account.sessionContext()};
  }

  isCurrentRequest(key, request) {
    return this.requestVersions.get(key) === request.version
      && this.account.isCurrentSession(request.session);
  }

  toast(message) {
    clearTimeout(this.toastTimer);
    this.toastElement.textContent = message;
    this.toastElement.classList.add('visible');
    this.toastTimer = setTimeout(() => this.toastElement.classList.remove('visible'), 3000);
  }

  async start() {
    if (this.browser) {
      this.navigation.applyRoute(readRoute(this.browser.location));
      this.browser.history.replaceState({
        ...this.browser.history.state, foodTinderIndex: this.navigation.historyIndex,
      }, '', this.browser.location.href);
    }
    this.initializingSession = true;
    this.render();
    const context = this.account.sessionContext();
    try {
      try {
        const session = await this.account.getSession();
        if (this.account.isCurrentSession(context)) this.account.setSession(session);
      } catch (error) {
        await this.handleError(error, () => this.account.isCurrentSession(context));
      } finally {
        this.initializingSession = false;
      }
      if (this.browser) this.navigation.applyRoute(readRoute(this.browser.location));
      await this.loadView(this.state.view);
    } catch (error) {
      await this.handleError(error);
    } finally {
      this.state.initialLoading = false;
      this.render();
    }
  }

  async handleError(error, isCurrent) {
    const context = this.account.sessionContext();
    const current = isCurrent || (() => this.account.isCurrentSession(context));
    const normalized = error instanceof ApiError
      ? error
      : new ApiError({type: 'http', details: String(error?.message || error)});
    if (!current()) return normalized;
    this.state.error = normalized;
    if (normalized.type === 'auth') {
      if (normalized.details?.code === 'session_changed') {
        await this.account.recheckSession(true);
        this.toast('Сессия изменилась в другой вкладке. Проверьте аккаунт и повторите действие.');
        return normalized;
      }
      try {
        const session = await this.account.getSession();
        if (!current()) return normalized;
        this.account.setSession(session);
        this.render();
      } catch {
        // Keep the original actionable error; show API errors without replacing server data.
      }
    }
    return normalized;
  }

  async runMutation(key, operation, paint = () => this.render()) {
    if (this.state.busy || this.state.checkingSession) return;
    const context = this.account.sessionContext();
    const mutation = {};
    this.mutation = mutation;
    this.state.busy = key;
    this.state.error = null;
    paint();
    try {
      await operation();
    } catch (error) {
      await this.handleError(error, () => this.account.isCurrentSession(context));
    } finally {
      if (this.mutation === mutation) {
        this.mutation = null;
        this.state.busy = null;
        if (this.state.error) this.render();
        else paint();
      }
    }
  }

  async loadView(view) {
    const workspace = hasWorkspace(this.state.session);
    const needsFavorites = workspace && !['ready', 'loading'].includes(this.state.favoritesStatus);
    if (view === 'feed') {
      await Promise.all([this.recipes.loadFeed(), needsFavorites ? this.recipes.loadFavorites() : undefined]);
    }
    if (view === 'recipes') {
      await Promise.all([
        this.recipes.loadCatalog(),
        needsFavorites ? this.recipes.loadFavorites() : undefined,
      ]);
    }
    if (view === 'favorites' && needsFavorites) await this.recipes.loadFavorites();
    if (view === 'auth' && this.state.session.authenticated) await this.account.loadAccount();
    if (view === 'plans' && workspace) await this.plans.loadEditorView();
    if (view === 'shopping' && workspace) await this.shopping.loadShoppingView();
  }

  async onClick(event) {
    const control = event.target.closest('[data-action]');
    if (!control) {
      const handle = event.target.closest('[data-transfer-source]');
      if (handle) return this.plans.transfer.choose(handle);
      return this.navigation.followInternalLink(event);
    }
    const {action} = control.dataset;
    if (action === 'navigate') return this.navigation.navigate(control.dataset.view);
    if (action === 'open-feed') return this.navigation.navigate('feed');
    if (action === 'open-recipes') return this.navigation.navigate('recipes');
    if (action === 'open-plans') return this.navigation.navigate('plans');
    if (action === 'show-auth') return this.account.showAuth('Войдите в существующий аккаунт или создайте новый.');
    if (action === 'retry-session') return this.account.retrySession();
    if (action === 'recheck-session') return this.account.recheckSession(true);
    if (this.state.checkingSession) return;
    if (action === 'dismiss-error') {
      this.state.error = null;
      return this.render();
    }
    if (action === 'auth-tab') {
      if (this.state.busy) return;
      const email = this.root.querySelector?.('.auth-form [name="email"]');
      if (email) this.state.registeredEmail = email.value;
      this.state.authTab = control.dataset.tab;
      this.state.authNotice = null;
      this.state.error = null;
      this.state.accountErrorForm = null;
      return this.render();
    }
    if (action === 'toggle-password') {
      const input = control.parentElement?.querySelector('input');
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      control.textContent = show ? 'Скрыть' : 'Показать';
      control.setAttribute('aria-pressed', String(show));
      control.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль');
      return;
    }
    if (action === 'retry-feed') return this.recipes.loadFeed();
    if (action === 'retry-recipes') return this.recipes.loadCatalog();
    if (action === 'catalog-page') return this.recipes.changeCatalogPage(Number(control.dataset.offset));
    if (action === 'favorites-page') return this.recipes.changeFavoritePage(Number(control.dataset.offset));
    if (action === 'reset-catalog') {
      Object.assign(this.state, defaultCatalogFilters(), {catalogPageSize: this.state.catalogPageSize});
      const loading = this.recipes.changeCatalogFilters();
      this.render();
      this.root.querySelector?.('#recipe-search')?.focus();
      return loading;
    }
    if (action === 'reset-favorites') {
      this.state.favoriteFilters = {...defaultFavoriteFilters(), pageSize: this.state.favoriteFilters.pageSize};
      this.navigation.writeRoute(true);
      this.render();
      this.root.querySelector?.('#favorite-search')?.focus();
      return;
    }
    if (action === 'retry-favorites') return this.recipes.loadFavorites();
    if (action === 'retry-account') return this.account.loadAccount();
    if (action === 'retry-plans') {
      return this.state.view === 'shopping' ? this.shopping.loadShoppingView() : this.plans.loadPlans();
    }
    if (action === 'retry-active-plan') return this.plans.loadActivePlan();
    if ((action === 'retry-shopping' || action === 'refresh-shopping') && !this.state.busy
      && !this.state.shoppingPending.size) return this.shopping.loadShoppingView();
    if (action === 'close-dialog') return this.navigation.dismissDialog();
    if (action === 'accept-confirmation' && this.navigation.confirmation) {
      this.navigation.settleConfirmation(true);
      return this.dialog.close();
    }
    if (action === 'recipe-detail') return this.recipes.openRecipeDetail(Number(control.dataset.recipeId), control);
    if (action === 'toggle-favorite') return this.recipes.toggleFavorite(Number(control.dataset.recipeId));
    if (action === 'swipe') return this.recipes.swipe(Number(control.dataset.recipeId), control.dataset.swipe, {keyboard: event.detail === 0});
    if (action === 'undo-swipe') return this.recipes.undoSwipe();
    if (action === 'logout') return this.account.logout();
    if (action === 'pick-slot') return this.plans.openSlotPicker(Number(control.dataset.planId), Number(control.dataset.dayIndex), control.dataset.mealType);
    if (action === 'retry-picker') return this.plans.loadPickerFavorites(this.plans.slotPicker);
    if (action === 'delete-slot') return this.plans.deleteSlot(Number(control.dataset.dayIndex), control.dataset.mealType, Number(control.dataset.planId));
    if (action === 'plan-list') return this.navigation.navigate('plans', {planMode: 'list'});
    if (action === 'new-plan') return this.plans.openPlanEditor('new');
    if (action === 'auto-fill-plan') return this.plans.autoFillPlan();
    if (action === 'regenerate-plan') return this.plans.autoFillPlan({replace: true});
    if (action === 'edit-plan') return this.plans.openPlanEditor('edit', Number(control.dataset.planId));
    if (action === 'duplicate-plan') return this.plans.duplicatePlan(Number(control.dataset.planId));
    if (action === 'delete-plan') return this.plans.deletePlan(Number(control.dataset.planId));
    if (action === 'discard-draft') return this.plans.discardDraft();
    if (action === 'view-server-plan') return this.plans.showServerPlan();
    if (action === 'jump-plan-day') {
      event.preventDefault();
      return this.plans.jumpToDay(control.dataset.dayIndex);
    }
    if (action === 'plan-shopping') return this.shopping.openPlanShopping(Number(control.dataset.planId));
    if (action === 'save-and-navigate' || action === 'keep-draft-and-navigate') {
      return this.navigation.resolveNavigationDecision(action === 'save-and-navigate');
    }
    if (action === 'place-transfer') return this.plans.transfer.place(control.closest('[data-transfer-target]'));
    if (action === 'cancel-transfer') return this.plans.transfer.cancel(true);
    if (action === 'undo-transfer') return this.plans.undoTransfer();
    if (action === 'export-shopping') return this.shopping.exportShopping(control.dataset.fileType);
    if (action === 'clear-purchases') return this.shopping.clearPurchases(control.dataset.planId === 'all' ? 'all' : Number(control.dataset.planId));
  }

  async onSubmit(event) {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    const data = new FormData(form);
    if (form.dataset.form === 'login') {
      return this.account.login({email: data.get('email'), password: data.get('password')});
    }
    if (form.dataset.form === 'register') {
      return this.account.register({
        first_name: data.get('first_name'), email: data.get('email'), password: data.get('password'),
      });
    }
    if (form.dataset.form === 'account-names') {
      return this.account.updateAccountNames({
        first_name: data.get('first_name'), last_name: data.get('last_name'),
      });
    }
    if (form.dataset.form === 'account-email') {
      return this.account.updateAccountEmail({
        email: data.get('email'), current_password: data.get('current_password'),
      });
    }
    if (form.dataset.form === 'plan-editor') {
      return event.submitter?.hasAttribute('data-save-shopping') ? this.plans.saveAndOpenShopping() : this.plans.savePlan();
    }
    if (form.dataset.form === 'slot-picker' && this.dialog.contains(form)) {
      return this.plans.savePickedSlot(Number(data.get('servings')));
    }
  }

  onInput(event) {
    this.account.rememberField(event.target);
    if (Object.hasOwn(event.target.dataset, 'librarySearch')) {
      this.plans.transfer.cancel();
      this.plans.libraryQuery = event.target.value;
      this.root.querySelector('[data-library-results]').innerHTML = renderLibraryResults(this.state, this.plans.libraryQuery);
      return;
    }
    if (event.target.dataset.input === 'plan-title' && this.state.planDraft && !this.state.busy) {
      if (this.state.planDraft.plan.title === event.target.value) return;
      this.state.planDraft.plan.title = event.target.value;
      this.plans.markDraftChanged();
      return;
    }
    if (event.target.dataset.input === 'picker-search' && this.plans.isCurrentPicker(this.plans.slotPicker)) {
      this.plans.slotPicker.query = event.target.value;
      this.plans.updatePickerResults();
      return;
    }
    if (event.target.dataset.input === 'favorite-search') {
      this.state.favoriteFilters.query = event.target.value;
      return this.recipes.updateFavoriteResults();
    }
    if (event.target.dataset.input !== 'recipe-search') return;
    this.state.catalogQuery = event.target.value;
    this.recipes.changeCatalogFilters({debounce: true});
  }

  async onChange(event) {
    const {change} = event.target.dataset;
    if (change === 'catalog-page-size') return this.recipes.changeCatalogPageSize(event.target.value);
    if (change === 'favorites-page-size') return this.recipes.changeFavoritePageSize(event.target.value);
    if (['catalog-meal', 'catalog-time', 'catalog-favorites', 'catalog-sort'].includes(change)) {
      if (change === 'catalog-meal') this.state.catalogMeal = event.target.value;
      if (change === 'catalog-time') this.state.catalogMaxTime = Number(event.target.value);
      if (change === 'catalog-favorites' && hasWorkspace(this.state.session)) {
        this.state.catalogFavoritesOnly = event.target.checked;
      }
      if (change === 'catalog-sort') this.state.catalogSort = event.target.value;
      return this.recipes.changeCatalogFilters();
    }
    if (['favorites-meal', 'favorites-time', 'favorites-sort'].includes(change)) {
      const {value} = event.target;
      if (change === 'favorites-meal') this.state.favoriteFilters.meal = value;
      if (change === 'favorites-time') this.state.favoriteFilters.maxTime = Number(value);
      if (change === 'favorites-sort') this.state.favoriteFilters.sort = value;
      this.recipes.updateFavoriteResults();
      return;
    }
    if (this.state.busy) return;
    if (event.target.dataset.change === 'picker-recipe' && this.plans.isCurrentPicker(this.plans.slotPicker)) {
      this.plans.slotPicker.recipeId = Number(event.target.value);
      this.plans.updatePickerSelection();
      return;
    }
    if (change === 'plan-auto-servings') {
      if (!this.state.planDraft || this.state.busy) return;
      const servings = Number(event.target.value);
      if (servings === this.state.planDraft.generationServings) return;
      this.plans.editRevision += 1;
      this.plans.clearTransferUndo();
      this.plans.transfer.cancel();
      this.state.planDraft.generationServings = servings;
      this.plans.persistDraft();
      return;
    }
    if (['plan-date', 'plan-duration', 'plan-meal', 'plan-day-meal'].includes(change)) return this.plans.changePlanSettings(event.target);
    if (change === 'hide-purchased') {
      this.state.hidePurchased = event.target.checked;
      this.shopping.paintPurchases();
      return;
    }
    if (change === 'shopping-plan') {
      if (this.state.shoppingPending.size) return;
      this.state.error = null;
      this.state.shoppingPlanId = event.target.value === 'all' ? 'all' : Number(event.target.value);
      this.navigation.writeRoute();
      return this.shopping.loadShopping();
    }
    if (change === 'purchase') {
      const {planId, ingredientId} = event.target.dataset;
      return this.shopping.setPurchased(planId === 'all' ? 'all' : Number(planId), Number(ingredientId), event.target.checked);
    }
  }
}
