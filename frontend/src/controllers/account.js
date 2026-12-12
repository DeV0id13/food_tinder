import {clearPrivateState, hasWorkspace} from '../state/state.js';
import {readRoute} from '../utils/routes.js';

export class AccountController {
  constructor(app) {
    this.app = app;
    this.browser = app.browser;
    this.dialog = app.dialog;
    this.state = app.state;
    this.sessionGeneration = 0;
    this.rechecking = null;
    this.sessionSignals = 0;
    this.channel = this.browser?.BroadcastChannel
      ? new this.browser.BroadcastChannel('foodtinder-workspace') : null;
    this.channel?.addEventListener('message', ({data}) => this.receive(data));
    this.browser?.addEventListener('storage', (event) => {
      if (event.key !== 'foodtinder-workspace' || !event.newValue) return;
      try { this.receive(JSON.parse(event.newValue).message); } catch { /* Invalid storage value. */ }
    });
    this.browser?.addEventListener('pageshow', (event) => {
      if (event.persisted) this.recheckSession(true);
    });
    this.browser?.document?.addEventListener('visibilitychange', () => {
      if (!this.browser.document.hidden && this.state.sessionKnown) this.recheckSession();
    });
    this.browser?.addEventListener('online', () => {
      if (this.state.checkingSession) this.recheckSession(true);
    });
  }

  publish(message) {
    if (this.channel) this.channel.postMessage(message);
    else {
      try {
        this.browser?.localStorage.setItem('foodtinder-workspace', JSON.stringify({
          message, nonce: this.browser.crypto?.randomUUID?.() ?? Math.random(),
        }));
      } catch { /* The next visible session check still uses the server. */ }
    }
  }

  receive(message) {
    if (message?.type === 'session') this.recheckSession(true);
    if (message?.type === 'favorite' && !this.state.checkingSession
      && message.owner === this.state.session.id) this.app.recipes.checkFavorite(message.id);
  }

  withSessionLock(operation) {
    // A cookie-less pair of tabs must not bootstrap two different owners, and
    // logout must finish creating its replacement guest before another bootstrap.
    const locks = this.browser?.navigator?.locks;
    return locks ? locks.request('foodtinder-session', operation) : operation();
  }

  getSession() {
    return this.withSessionLock(() => this.app.api.getSession());
  }

  recheckSession(conceal = false) {
    if (conceal) this.sessionSignals += 1;
    if (conceal && !this.state.checkingSession) {
      this.sessionGeneration += 1;
      this.state.checkingSession = true;
      this.state.error = null;
      this.app.mutation = null;
      this.state.busy = null;
      this.app.recipes.invalidateCatalog();
      this.app.recipes.clearSwipeNotice();
      if (this.state.favoritesStatus === 'loading') this.state.favoritesStatus = 'idle';
      if (this.dialog.open) this.app.navigation.dismissDialog();
      this.app.render();
    }
    if (this.rechecking) return this.rechecking;
    const checking = this.refreshSession();
    this.rechecking = checking;
    checking.finally(() => {
      if (this.rechecking === checking) this.rechecking = null;
    });
    return this.rechecking;
  }

  async refreshSession() {
    try {
      let session;
      let received;
      do {
        received = this.sessionSignals;
        session = await this.getSession();
      } while (received !== this.sessionSignals);
      const previous = this.state.session;
      const changed = previous.id !== session.id || previous.authenticated !== session.authenticated;
      const concealed = this.state.checkingSession;
      if (!changed && !concealed) return;
      const sameOwner = previous.id === session.id;
      this.setSession(session);
      this.state.checkingSession = false;
      this.state.error = null;
      // Requests below can detect a newer transition and initiate a fresh check.
      this.rechecking = null;
      if (!sameOwner && this.state.view === 'plans') {
        await this.app.navigation.commitNavigation('plans', {replace: true, planMode: 'list'});
      } else if (!sameOwner && this.state.view === 'shopping') {
        await this.app.navigation.commitNavigation('shopping', {replace: true});
      } else {
        if (changed && this.browser) {
          this.app.navigation.applyRoute(readRoute(this.browser.location));
        }
        this.app.render();
        await this.app.loadView(this.state.view);
      }
    } catch (error) {
      if (!this.state.checkingSession) return;
      this.state.error = error;
      this.app.render();
    }
  }

  sessionContext() {
    return {
      generation: this.sessionGeneration,
      userId: this.state.session.id,
      authenticated: this.state.session.authenticated,
    };
  }

  isCurrentSession(context) {
    return context.generation === this.sessionGeneration
      && context.userId === this.state.session.id
      && context.authenticated === this.state.session.authenticated;
  }

  setSession(session, reset = false) {
    const previous = this.state.session;
    if (reset || session.id !== this.state.session.id
      || session.authenticated !== this.state.session.authenticated) {
      this.sessionGeneration += 1;
      if (previous.id !== session.id) this.app.navigation.historyScroll.clear();
      this.app.motion.reset();
      this.app.shopping.resetPending();
      this.app.plans.transfer.cancel();
      this.app.plans.clearTransferUndo();
      this.app.navigation.historyReplay = null;
      if (this.app.navigation.historyReturn) this.app.navigation.historyReturn.destination = null;
      this.app.navigation.navigationDecision = null;
      if (this.dialog.open) this.app.navigation.dismissDialog();
      this.app.plans.slotPicker = null;
      if (this.state.busy !== 'auth') {
        this.app.mutation = null;
        this.state.busy = null;
      }
      this.app.recipes.clearSwipeNotice();
      this.app.recipes.resetFavorites();
      this.app.recipes.invalidateCatalog();
      clearPrivateState(this.state);
      this.state.feed = null;
      this.state.feedStatus = 'idle';
    }
    // Promotion keeps the very same owner ID, including unsaved tab drafts.
    // Switching accounts or explicitly signing out discards the old guest namespace.
    if (session.authenticated || reset || !previous.authenticated) {
      this.app.plans.planDrafts.keepOnly(session.id ?? null);
    }
    this.state.session = session;
    this.app.api.setSession?.(session);
    this.state.sessionKnown = true;
    this.app.navigation.watchUnsavedChanges();
    if (previous.authenticated && previous.id !== session.id && this.state.view === 'recipes') {
      this.app.navigation.writeRoute(true);
    }
  }

  async loadAccount(shouldRender = true) {
    if (!this.state.session.authenticated) return;
    const request = this.app.beginRequest('account');
    const current = () => this.app.isCurrentRequest('account', request);
    this.state.accountStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      const account = await this.app.api.getAccount();
      if (!current()) return;
      this.state.account = account;
      this.state.accountStatus = 'ready';
    } catch (error) {
      if (!current()) return;
      this.state.accountStatus = 'error';
      await this.app.handleError(error, current);
    }
    if (shouldRender && current()) this.app.render();
  }

  rememberField(input) {
    const form = input.closest?.('form[data-form]')?.dataset.form;
    if (!['register', 'account-names', 'account-email'].includes(form)
      || !['first_name', 'last_name', 'email'].includes(input.name)) return;
    const draft = this.state.accountForms[form] ??= {};
    draft[input.name] = input.value;
    if (form === 'register' && input.name === 'email') this.state.registeredEmail = input.value;
    input.removeAttribute('aria-invalid');
  }

  focusFormError(form, context) {
    if (!this.isCurrentSession(context) || this.state.view !== 'auth'
      || this.state.accountErrorForm !== form || !this.state.error) return;
    const selector = `[data-form="${form}"] [aria-invalid="true"]`;
    (this.app.root.querySelector?.(selector) ?? this.app.root.querySelector?.('.error-banner'))?.focus();
  }

  async updateAccountNames(payload) {
    if (!this.state.session.authenticated || this.state.busy) return;
    this.state.accountForms['account-names'] = {...payload};
    this.state.accountErrorForm = 'account-names';
    const context = this.sessionContext();
    await this.app.runMutation('account', async () => {
      const account = await this.app.api.updateAccount(payload);
      if (!this.isCurrentSession(context)) return;
      this.app.beginRequest('account');
      this.state.account = account;
      this.state.accountStatus = 'ready';
      delete this.state.accountForms['account-names'];
      this.app.toast('Личные данные сохранены');
    });
    this.focusFormError('account-names', context);
  }

  async updateAccountEmail(payload) {
    if (!this.state.session.authenticated || this.state.busy) return;
    this.state.accountForms['account-email'] = {email: payload.email};
    if (payload.email.toLowerCase() === this.state.session.email.toLowerCase()) {
      this.app.toast('Новый email совпадает с текущим');
      return;
    }
    this.state.accountErrorForm = 'account-email';
    const context = this.sessionContext();
    await this.app.runMutation('account', async () => {
      const account = await this.app.api.changeEmail(payload);
      if (!this.isCurrentSession(context)) return;
      this.app.beginRequest('account');
      this.state.account = account;
      this.state.accountStatus = 'ready';
      this.state.session = {...this.state.session, email: account.email};
      delete this.state.accountForms['account-email'];
      this.app.toast('Email изменён');
    });
    this.focusFormError('account-email', context);
  }

  showAuth(message) {
    this.state.authTab = 'login';
    this.state.authNotice = message || 'Войдите или зарегистрируйтесь, чтобы сохранить данные в аккаунте.';
    return this.app.navigation.navigate('auth');
  }

  async retrySession() {
    if (this.app.initializingSession || this.state.busy) return;
    this.state.initialLoading = true;
    this.state.error = null;
    await this.app.start();
  }

  async login(payload) {
    return this.authenticate(payload, false);
  }

  async register(payload) {
    return this.authenticate(payload, true);
  }

  async authenticate(payload, registering) {
    if (this.state.busy) return;
    this.state.registeredEmail = String(payload.email ?? this.state.registeredEmail);
    const form = registering ? 'register' : 'login';
    this.state.accountErrorForm = form;
    if (registering) this.state.accountForms.register = {first_name: payload.first_name};
    const context = this.sessionContext();
    const next = this.app.navigation.authReturnView || 'feed';
    const planId = this.app.navigation.authReturnPlanId;
    const planMode = this.app.navigation.authReturnPlanMode;
    await this.app.runMutation('auth', async () => {
      // Finish submitted guest marks before converting the owner or discarding it.
      if (this.app.shopping.pending.size) await this.app.shopping.waitForPending();
      if (!this.isCurrentSession(context)) return;
      const result = await this.withSessionLock(() => {
        if (!this.isCurrentSession(context)) return null;
        return registering ? this.app.api.register(payload) : this.app.api.login(payload);
      });
      if (!result) return;
      this.publish({type: 'session'});
      if (!this.isCurrentSession(context)) return;
      this.setSession({authenticated: true, id: result.id, email: result.email}, true);
      this.state.registeredEmail = '';
      this.state.authNotice = null;
      const promoted = registering && result.id === context.userId && !context.authenticated;
      if (this.state.view === 'auth') {
        // Only a promoted guest can reuse their previous plan IDs. Logging into
        // an existing account must never replay guest operations or routes.
        const destination = next === 'plans'
          ? (promoted && planId ? {planMode: 'edit', planId}
            : promoted && planMode === 'new' ? {planMode: 'new'} : {planMode: 'list'})
          : next === 'shopping' && promoted && planId ? {shoppingPlanId: planId} : {};
        await this.app.navigation.navigate(next, {replace: true, ...destination});
      } else await this.app.loadView(this.state.view);
      if (this.state.session.id === result.id && this.state.session.authenticated) {
        this.app.toast(registering ? 'Аккаунт создан. Ваши данные сохранены.' : 'Вход выполнен');
      }
    });
    this.focusFormError(form, context);
  }

  async logout() {
    if (this.state.busy) return;
    const context = this.sessionContext();
    await this.app.runMutation('auth', async () => {
      if (this.app.shopping.pending.size) await this.app.shopping.waitForPending();
      if (!this.isCurrentSession(context)) return;
      let completed = false;
      await this.withSessionLock(async () => {
        if (!this.isCurrentSession(context)) return;
        await this.app.api.logout();
        if (!this.isCurrentSession(context)) {
          this.publish({type: 'session'});
          return;
        }
        this.setSession({authenticated: false, id: null, email: null}, true);
        this.state.view = 'feed';
        this.app.navigation.authReturnView = null;
        this.app.navigation.authReturnPlanId = null;
        this.app.navigation.authReturnPlanMode = null;
        this.app.navigation.writeRoute(true);
        this.app.render();
        this.app.toast('Вы вышли из аккаунта');
        const guestContext = this.sessionContext();
        try {
          const session = await this.app.api.getSession();
          if (this.isCurrentSession(guestContext)) {
            this.setSession(session);
            completed = true;
          }
        } catch (error) {
          if (this.isCurrentSession(guestContext)) {
            this.state.error = error;
            completed = true;
          }
        } finally {
          this.publish({type: 'session'});
        }
      });
      if (!completed || this.state.checkingSession) return;
      if (!hasWorkspace(this.state.session)) await this.app.recipes.loadFeed(false);
      else await this.app.loadView(this.state.view);
    });
  }
}
