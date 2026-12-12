import {hasWorkspace} from '../state/state.js';
import {saveBlob} from '../utils/download.js';
import {invalidateShopping} from '../utils/plans.js';

export class ShoppingController {
  constructor(app) {
    this.app = app;
    this.root = app.root;
    this.state = app.state;
    this.pending = new Map();
    this.recalculations = new Map();
  }

  resetPending() {
    this.pending.clear();
    this.recalculations.clear();
  }

  noteRecalculation(planId, count) {
    if (Number.isInteger(count) && count > 0) {
      this.recalculations.set(planId, (this.recalculations.get(planId) ?? 0) + count);
    }
  }

  reportRecalculation(planId) {
    const ids = planId === 'all' ? [...this.recalculations.keys()] : [planId];
    const count = ids.reduce((total, id) => total + (this.recalculations.get(id) ?? 0), 0);
    for (const id of ids) this.recalculations.delete(id);
    if (count) this.app.toast(`После изменения рациона сброшено отметок: ${count}. Проверьте покупки.`);
  }

  restoreMixedMarks() {
    for (const control of this.root.querySelectorAll?.('input[data-partial-purchase]') ?? []) {
      control.indeterminate = true;
    }
  }

  async waitForPending() {
    await Promise.all([...this.pending.values()]);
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
      const planIds = new Set(this.state.plans.map(({id}) => id));
      for (const id of this.recalculations.keys()) {
        if (!planIds.has(id)) this.recalculations.delete(id);
      }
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
    if (!hasWorkspace(this.state.session) || !this.state.shoppingPlanId) return;
    const planId = this.state.shoppingPlanId;
    const request = this.app.beginRequest('shopping');
    const current = () => this.app.isCurrentRequest('shopping', request)
      && this.state.shoppingPlanId === planId;
    this.state.shopping = null;
    this.state.shoppingStatus = 'loading';
    if (shouldRender) this.app.render();
    try {
      // A fresh list must not race with previously submitted optimistic marks.
      if (this.pending.size) await Promise.all([...this.pending.values()]);
      if (!current()) return;
      const shopping = await this.app.api.getShoppingList(planId);
      if (!current()) return;
      this.state.shopping = shopping;
      this.state.shoppingStatus = 'ready';
      if (this.state.view === 'shopping') this.reportRecalculation(planId);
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
    if (!hasWorkspace(this.state.session) || !planId) return;
    return this.app.navigation.navigate('shopping', {shoppingPlanId: planId});
  }

  editableShoppingPlanId() {
    return hasWorkspace(this.state.session) && this.state.shoppingStatus === 'ready'
      && this.state.shopping?.plan_id === this.state.shoppingPlanId
      ? this.state.shopping.plan_id : null;
  }

  async setPurchased(planId, ingredientId, purchased) {
    const control = this.root.querySelector?.(`#purchase-${ingredientId}`);
    const resetControl = () => {
      if (control) {
        const item = this.state.shopping?.items.find((entry) => entry.ingredient_id === ingredientId);
        control.checked = Boolean(item?.purchased);
        control.indeterminate = Boolean(item?.partially_purchased);
      }
    };
    if (this.state.busy || this.pending.has(ingredientId) || planId !== this.editableShoppingPlanId()) {
      resetControl();
      return;
    }
    const shopping = this.state.shopping;
    const item = shopping.items.find((entry) => entry.ingredient_id === ingredientId);
    if (!item || item.purchased === purchased && !item.partially_purchased) return;
    const context = this.app.account.sessionContext();
    const current = () => this.app.account.isCurrentSession(context);
    const displayed = () => current() && this.state.shopping === shopping && this.state.shoppingPlanId === planId;
    const updateMark = (value, partial = false) => {
      shopping.items = shopping.items.map((entry) => entry.ingredient_id === ingredientId
        ? {...entry, purchased: value, ...(entry.partially_purchased || partial ? {partially_purchased: partial} : {})} : entry);
    };
    this.state.shoppingPending.add(ingredientId);
    updateMark(purchased);
    this.paintPurchases();
    this.app.motion.purchase(ingredientId, purchased);

    // Keep distinct ingredients responsive, while preventing out-of-order writes
    // to the same ingredient. The API still checks the exact quantity version.
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    this.pending.set(ingredientId, pending);
    let error = null;
    try {
      await this.app.api.setPurchased(planId, ingredientId, {purchased, quantity_version: item.quantity_version});
    } catch (reason) {
      error = reason;
      if (displayed()) updateMark(item.purchased, item.partially_purchased);
    } finally {
      if (this.pending.get(ingredientId) === pending) this.pending.delete(ingredientId);
      if (current()) this.state.shoppingPending.delete(ingredientId);
      finish();
    }
    if (!current()) return;
    if (error && [404, 409].includes(error.status)) {
      if (this.state.shoppingPlanId === planId) {
        const active = this.app.browser?.document?.activeElement;
        const focusId = active?.dataset?.ingredientId;
        await this.loadShopping();
        if (current() && this.state.shoppingPlanId === planId && this.state.shoppingStatus === 'ready') {
          if (focusId && this.app.browser.document.activeElement === this.app.browser.document.body) {
            const replacement = this.root.querySelector?.(`#purchase-${focusId}`);
            (replacement && !replacement.closest('[hidden]') ? replacement
              : this.root.querySelector?.('[data-change="hide-purchased"]'))?.focus({preventScroll: true});
          }
          this.app.toast('Список покупок изменился. Проверьте количество и повторите отметку.');
        }
      }
    } else if (error) {
      if (error.type === 'auth') await this.app.handleError(error, current);
      else if (displayed()) this.app.toast('Не удалось сохранить отметку. Попробуйте ещё раз.');
    }
    if (displayed() && this.state.view === 'shopping') this.paintPurchases();
  }

  paintPurchases() {
    const progress = this.root.querySelector?.('[data-purchase-progress]');
    if (!progress || !this.state.shopping) return;
    const {items} = this.state.shopping;
    const marks = new Map(items.map((item) => [item.ingredient_id, item]));
    const controls = [...this.root.querySelectorAll('[data-change="purchase"]')];
    const active = this.app.browser?.document?.activeElement;
    const focused = controls.indexOf(active);
    const hidden = (control) => this.state.hidePurchased && marks.get(Number(control.dataset.ingredientId))?.purchased;
    if (focused >= 0 && hidden(active)) {
      const next = controls.slice(focused + 1).find((control) => !hidden(control))
        ?? controls.slice(0, focused).reverse().find((control) => !hidden(control))
        ?? this.root.querySelector('[data-change="hide-purchased"]');
      next?.focus();
    }
    for (const control of controls) {
      const ingredientId = Number(control.dataset.ingredientId);
      const mark = marks.get(ingredientId);
      control.checked = Boolean(mark?.purchased);
      control.indeterminate = Boolean(mark?.partially_purchased);
      control.toggleAttribute?.('data-partial-purchase', control.indeterminate);
      control.setAttribute('aria-label', `${control.indeterminate ? 'Частично куплено' : 'Куплено'}: ${mark?.name ?? ''}`);
      control.setAttribute('aria-disabled', String(this.state.shoppingPending.has(ingredientId)));
      const row = control.closest('li');
      row.hidden = Boolean(hidden(control));
      row.classList.toggle('is-purchased', control.checked);
    }
    for (const group of this.root.querySelectorAll('.shopping-group')) {
      group.hidden = !group.querySelector('li:not([hidden])');
    }
    const count = items.filter((item) => item.purchased).length;
    const label = `Куплено ${count} из ${items.length}`;
    if (progress.textContent !== label) progress.textContent = label;
    this.root.querySelector('.shopping-progress progress').value = count;
    this.root.querySelector('[data-all-purchased]').hidden = !(this.state.hidePurchased && count === items.length);
    const clear = this.root.querySelector('[data-action="clear-purchases"]');
    clear.hidden = !items.some((item) => item.purchased || item.partially_purchased);
    for (const control of this.root.querySelectorAll(
      '[data-change="shopping-plan"], [data-action="refresh-shopping"], [data-action="export-shopping"], [data-action="clear-purchases"]'
    )) control.disabled = Boolean(this.state.busy || this.state.shoppingPending.size);
  }

  async clearPurchases(planId) {
    if (this.state.busy || this.pending.size || planId !== this.editableShoppingPlanId()
      || !this.state.shopping.items.some((item) => item.purchased || item.partially_purchased)) return;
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
    if (!planId || this.pending.size) return;
    const context = this.app.account.sessionContext();
    await this.app.runMutation(`export-${fileType}`, async () => {
      const file = await this.app.api.downloadShoppingList(planId, fileType);
      if (!this.app.account.isCurrentSession(context) || this.state.shoppingPlanId !== planId) return;
      saveBlob(file);
      this.app.toast(`Файл ${fileType.toUpperCase()} готов`);
    });
  }
}
