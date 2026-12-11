import {clearPrivateState, hasWorkspace} from '../state/state.js';

export class AccountController {
  constructor(app) {
    this.app = app;
    this.browser = app.browser;
    this.dialog = app.dialog;
    this.state = app.state;
    this.sessionGeneration = 0;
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

  async updateAccountNames(payload) {
    if (!this.state.session.authenticated || this.state.busy) return;
    const context = this.sessionContext();
    await this.app.runMutation('account', async () => {
      const account = await this.app.api.updateAccount(payload);
      if (!this.isCurrentSession(context)) return;
      this.app.beginRequest('account');
      this.state.account = account;
      this.state.accountStatus = 'ready';
      this.app.toast('Личные данные сохранены');
    });
  }

  async updateAccountEmail(payload) {
    if (!this.state.session.authenticated || this.state.busy) return;
    if (payload.email.toLowerCase() === this.state.session.email.toLowerCase()) {
      this.app.toast('Новый email совпадает с текущим');
      return;
    }
    const context = this.sessionContext();
    await this.app.runMutation('account', async () => {
      const account = await this.app.api.changeEmail(payload);
      if (!this.isCurrentSession(context)) return;
      this.app.beginRequest('account');
      this.state.account = account;
      this.state.accountStatus = 'ready';
      this.state.session = {...this.state.session, email: account.email};
      this.app.toast('Email изменён');
    });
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
    const context = this.sessionContext();
    const next = this.app.navigation.authReturnView || 'feed';
    const planId = this.app.navigation.authReturnPlanId;
    const planMode = this.app.navigation.authReturnPlanMode;
    await this.app.runMutation('auth', async () => {
      // Finish submitted guest marks before converting the owner or discarding it.
      if (this.app.shopping.pending.size) await this.app.shopping.waitForPending();
      if (!this.isCurrentSession(context)) return;
      const result = await (registering ? this.app.api.register(payload) : this.app.api.login(payload));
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
  }

  async logout() {
    if (this.state.busy) return;
    const context = this.sessionContext();
    await this.app.runMutation('auth', async () => {
      if (this.app.shopping.pending.size) await this.app.shopping.waitForPending();
      if (!this.isCurrentSession(context)) return;
      await this.app.api.logout();
      if (!this.isCurrentSession(context)) return;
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
        if (!this.isCurrentSession(guestContext)) return;
        this.setSession(session);
      } catch (error) {
        if (this.isCurrentSession(guestContext)) await this.app.handleError(error);
      }
      if (!hasWorkspace(this.state.session)) await this.app.recipes.loadFeed(false);
      else await this.app.loadView(this.state.view);
    });
  }
}
