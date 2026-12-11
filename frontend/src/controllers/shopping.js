import {saveBlob} from '../utils/download.js';
import {invalidateShopping} from '../utils/plans.js';

export class ShoppingController {
  constructor(app) {
    this.app = app;
    this.root = app.root;
    this.state = app.state;
  }

  invalidateShopping() {
    this.app.beginRequest('shopping');
    invalidateShopping(this.state);
  }

  async loadShoppingView() {
    const view = 'shopping';
    const request = this.app.beginRequest('shopping-view');
    const current = () => this.app.isCurrentRequest('shopping-view', request) && this.state.view === view;
    // Another tab may have added or deleted plans since the cached list was loaded.
    this.invalidateShopping();
    await this.app.plans.loadPlans();
    if (!current()) return;
    if (this.state.plansStatus === 'ready') {
      this.reconcileSelection();
      if (this.state.plans.length) await this.loadShopping();
      else this.invalidateShopping();
    }
    if (current()) this.app.render();
  }

  reconcileSelection() {
    const {shoppingPlanId, plans} = this.state;
    if (shoppingPlanId === 'all' || plans.some(({id}) => id === shoppingPlanId)) return false;
    this.state.shoppingPlanId = plans[0]?.id ?? null;
    if (shoppingPlanId === this.state.shoppingPlanId) return false;
    this.app.navigation.writeRoute(true);
    if (shoppingPlanId) this.app.toast('Рацион больше недоступен.');
    return true;
  }

  async loadShopping(shouldRender = true, recoverMissing = true) {
    if (!this.state.session.authenticated || !this.state.shoppingPlanId) return;
    const planId = this.state.shoppingPlanId;
    const request = this.app.beginRequest('shopping');
    const current = () => this.app.isCurrentRequest('shopping', request)
      && this.state.shoppingPlanId === planId;
    this.state.shopping = null;
    this.state.shoppingStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      const shopping = await this.app.api.getShoppingList(planId);
      if (!current()) return;
      this.state.shopping = shopping;
      this.state.shoppingStatus = 'ready';
    } catch (error) {
      if (!current()) return;
      // Another tab may have deleted the selected plan after the list was loaded.
      if (error.status === 404 && recoverMissing && planId !== 'all' && this.state.view === 'shopping') {
        await this.app.plans.loadPlans(false);
        if (!current() || this.state.view !== 'shopping') return;
        if (this.state.plansStatus !== 'ready') {
          this.state.shoppingStatus = 'error';
          if (shouldRender) this.app.render();
          return;
        }
        if (this.reconcileSelection()) {
          this.invalidateShopping();
          if (this.state.plans.length) return this.loadShopping(shouldRender, false);
          if (shouldRender) this.app.render();
          return;
        }
      }
      this.state.shoppingStatus = 'error';
      await this.app.handleError(error, current);
    }
    if (shouldRender && current()) this.app.render();
  }

  openPlanShopping(planId) {
    if (!this.state.session.authenticated || !planId) return;
    return this.app.navigation.navigate('shopping', {shoppingPlanId: planId});
  }

  editableShoppingPlanId() {
    return this.state.session.authenticated && this.state.shoppingStatus === 'ready'
      && this.state.shopping?.plan_id === this.state.shoppingPlanId
      ? this.state.shopping.plan_id : null;
  }

  async setPurchased(planId, ingredientId, purchased) {
    if (this.state.busy || planId !== this.editableShoppingPlanId()) return;
    const item = this.state.shopping.items.find((entry) => entry.ingredient_id === ingredientId);
    if (!item) return;
    await this.changePurchases(planId, async () => {
      await this.app.api.setPurchased(planId, ingredientId, {purchased, quantity_version: item.quantity_version});
    }, `#purchase-${ingredientId}`);
  }

  async clearPurchases(planId) {
    if (this.state.busy || planId !== this.editableShoppingPlanId()
      || (planId !== 'all' && !this.state.shopping.items.some((item) => item.purchased))) return;
    const message = planId === 'all' ? 'Снять все отметки о покупках во всех рационах?'
      : 'Снять все отметки о покупках в выбранном рационе?';
    if (!await this.app.navigation.askConfirmation(message, 'Снять отметки')
      || this.state.view !== 'shopping' || planId !== this.editableShoppingPlanId()) return;
    await this.changePurchases(planId, () => this.app.api.clearPurchases(planId), '[data-action="refresh-shopping"]');
  }

  async changePurchases(planId, write, focusSelector) {
    const context = this.app.account.sessionContext();
    const current = () => this.app.account.isCurrentSession(context) && this.state.shoppingPlanId === planId;
    const previous = new Map(this.state.shopping.items.map((item) => [item.ingredient_id, item.purchased]));
    let saved = false;
    await this.app.runMutation('purchases', async () => {
      let stale = false;
      try {
        await write();
        saved = true;
      } catch (error) {
        if (![404, 409].includes(error.status)) {
          if (current()) throw error;
          return;
        }
        stale = true;
      }
      if (!current()) return;
      await this.loadShopping(false);
      if (stale && current() && this.state.shoppingStatus === 'ready') {
        this.app.toast('Список покупок изменился. Проверьте количество и повторите отметку.');
      }
    });
    if (current() && this.state.view === 'shopping') {
      if (saved && this.state.shoppingStatus === 'ready') {
        for (const item of this.state.shopping?.items || []) {
          if (previous.has(item.ingredient_id) && previous.get(item.ingredient_id) !== item.purchased) {
            this.app.motion.purchase(item.ingredient_id, item.purchased);
          }
        }
      }
      this.root.querySelector?.(focusSelector)?.focus();
    }
  }

  async exportShopping(fileType) {
    const planId = this.editableShoppingPlanId();
    if (!planId) return;
    const context = this.app.account.sessionContext();
    await this.app.runMutation(`export-${fileType}`, async () => {
      const file = await this.app.api.downloadShoppingList(planId, fileType);
      if (!this.app.account.isCurrentSession(context) || this.state.shoppingPlanId !== planId) return;
      saveBlob(file);
      this.app.toast(`Файл ${fileType.toUpperCase()} готов`);
    });
  }
}
