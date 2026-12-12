import {hasWorkspace} from '../state/state.js';
import {escapeAttr, escapeHtml, renderStatus} from '../utils/dom.js';
import {formatShoppingQuantity} from '../utils/format.js';
import {renderPlansError} from '../components/plans-error.js';
import {planTitle} from '../utils/plans.js';
import {groupShoppingItems} from '../utils/shopping.js';

function planSelect(state) {
  return `<label class="select-label">Рацион
    <select data-change="shopping-plan" ${state.busy || state.shoppingPending.size ? 'disabled' : ''}>
      <option value="all" ${state.shoppingPlanId === 'all' ? 'selected' : ''}>Все рационы</option>
      ${state.plans.map((plan) => `<option value="${plan.id}" ${Number(state.shoppingPlanId) === plan.id ? 'selected' : ''}>${escapeHtml(planTitle(plan))}</option>`).join('')}
    </select>
    ${state.shoppingPlanId === 'all' ? '<span class="form-help">Включая прошлые рационы и их копии.</span>' : ''}
  </label>`;
}

function checklist(state, items) {
  return groupShoppingItems(items).map(([label, group]) => `<section class="shopping-group"
    ${state.hidePurchased && group.every((item) => item.purchased) ? 'hidden' : ''}>
    <h3>${label}</h3>
    <ul class="shopping-items">${group.map((item) => `<li class="${item.purchased ? 'is-purchased' : ''}" ${state.hidePurchased && item.purchased ? 'hidden' : ''}>
      <label class="shopping-item">
        <input id="purchase-${item.ingredient_id}" type="checkbox" data-change="purchase"
          data-plan-id="${state.shopping.plan_id}" data-ingredient-id="${item.ingredient_id}"
          aria-label="${item.partially_purchased ? 'Частично куплено' : 'Куплено'}: ${escapeAttr(item.name)}" ${item.purchased ? 'checked' : ''} ${item.partially_purchased ? 'data-partial-purchase' : ''} ${state.busy ? 'disabled' : ''}
          aria-disabled="${state.shoppingPending.has(item.ingredient_id)}" />
        <span>${escapeHtml(item.name)}</span>
        <b>${escapeHtml(formatShoppingQuantity(item.quantity, item.unit))}</b>
      </label>
    </li>`).join('')}</ul>
  </section>`).join('');
}

export function renderShoppingView(state, {newDraft = false} = {}) {
  if (!hasWorkspace(state.session)) {
    return renderStatus({kind: 'error', title: 'Не удалось открыть гостевое пространство',
      action: 'retry-session', actionLabel: 'Повторить'});
  }
  if (state.plansStatus === 'loading' || state.plansStatus === 'idle') {
    return renderStatus({kind: 'loading', title: 'Загружаем рационы'});
  }
  if (state.plansStatus === 'error') {
    return renderPlansError(state, true);
  }
  if (!state.plans?.length) {
    return renderStatus({title: 'Сначала создайте рацион', text: 'Добавьте блюда, чтобы собрать список покупок.', action: 'new-plan', actionLabel: newDraft ? 'Продолжить черновик' : 'Создать рацион'});
  }
  const header = `<div class="page-heading"><h1>Список покупок</h1>${planSelect(state)}</div>`;
  if (state.shoppingStatus === 'loading' || state.shoppingStatus === 'idle') {
    return `${header}${renderStatus({kind: 'loading', title: 'Рассчитываем покупки'})}`;
  }
  if (state.shoppingStatus === 'error') {
    return `${header}${renderStatus({kind: 'error', title: 'Список не загрузился', action: 'retry-shopping'})}`;
  }
  const items = state.shopping?.items || [];
  const purchased = items.filter((item) => item.purchased).length;
  const hasMarks = items.some((item) => item.purchased || item.partially_purchased);
  const disabled = state.busy || state.shoppingPending.size ? 'disabled' : '';
  return `${header}
    <div class="shopping-layout">
      <section class="shopping-card" aria-labelledby="shopping-title">
        <header class="shopping-card-header">
          <div><h2 id="shopping-title">Продукты</h2>
            ${items.length ? `<div class="shopping-progress"><p role="status" data-purchase-progress>Куплено ${purchased} из ${items.length}</p>
              <progress aria-label="Прогресс покупок" value="${purchased}" max="${items.length}"></progress></div>` : ''}
          </div>
          <button class="button button-secondary button-small" data-action="refresh-shopping" ${disabled}>Обновить</button>
        </header>
        ${items.length ? `<label class="shopping-hide"><input type="checkbox" data-change="hide-purchased" ${state.hidePurchased ? 'checked' : ''} /> Скрыть купленные</label>` : ''}
        ${items.length ? `${checklist(state, items)}
          <div class="compact-empty" data-all-purchased ${state.hidePurchased && purchased === items.length ? '' : 'hidden'}>
            <b>Все продукты куплены</b><span>Снимите фильтр, чтобы увидеть весь список.</span></div>` : `<div class="compact-empty"><b>Список покупок пуст</b>
          ${state.shoppingPlanId === 'all'
            ? '<span>Добавьте блюда в любой рацион.</span><button class="text-button" data-action="open-plans">Открыть рационы</button>'
            : `<span>Добавьте блюда в выбранный рацион.</span><button class="text-button" data-action="edit-plan" data-plan-id="${state.shoppingPlanId}">Открыть рацион</button>`}
        </div>`}
        ${items.length ? `<button class="button button-small button-ghost" data-action="clear-purchases"
          data-plan-id="${state.shopping.plan_id}" ${hasMarks ? '' : 'hidden'} ${disabled}>${state.shoppingPlanId === 'all' ? 'Снять отметки во всех рационах' : 'Снять все отметки'}</button>` : ''}
      </section>
      <aside class="export-card" aria-labelledby="export-title">
        <h2 id="export-title">Скачать список</h2>
        <div class="export-actions">
          <button class="button button-secondary" data-action="export-shopping" data-file-type="csv" aria-label="Скачать список в CSV" ${disabled}>CSV</button>
          <button class="button button-secondary" data-action="export-shopping" data-file-type="txt" aria-label="Скачать список в TXT" ${disabled}>TXT</button>
        </div>
      </aside>
    </div>`;
}
