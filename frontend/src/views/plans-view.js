import {hasWorkspace} from '../state/state.js';
import {picture} from '../components/recipe-card.js';
import {DURATIONS, MEALS} from '../constants.js';
import {buildPlanDays, dailyMeals, planProgress, planRange, planTitle} from '../utils/plans.js';
import {escapeAttr, escapeHtml, renderStatus, renderUnbrokenTitle} from '../utils/dom.js';
import {renderPlanLibrary, transferHandle} from './plan-library.js';
import {renderPlansError} from '../components/plans-error.js';
import {counted, isoToday} from '../utils/format.js';

const DAY_FORMAT = new Intl.DateTimeFormat('ru-RU', {weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'});
const DURATION_LABELS = {1: '1 день', 3: '3 дня', 7: '7 дней'};

function slotCard(state, dayIndex, meal) {
  const {slot} = meal;
  const mealId = `meal-${dayIndex}-${escapeAttr(meal.id)}`;
  const target = `data-plan-id="${state.planDraft.plan.id ?? 0}" data-day-index="${dayIndex}" data-meal-type="${escapeAttr(meal.id)}"`;
  const disabled = state.busy ? 'disabled' : '';
  return `<section class="slot-card ${slot ? 'slot-filled' : ''}" aria-labelledby="${mealId} plan-day-${dayIndex}" data-transfer-target ${target}>
    <h4 class="slot-heading" id="${mealId}">${escapeHtml(meal.label)}</h4>
    ${slot ? `<div class="slot-recipe">
      ${slot.recipe_image_url ? `<div class="slot-photo-wrap">${picture({image_url: slot.recipe_image_url}, 'slot-photo', true, '')}</div>` : ''}
      <div><button id="recipe-${mealId}" type="button" class="plan-recipe-title" data-action="recipe-detail"
        data-recipe-id="${slot.recipe_id}" aria-haspopup="dialog">${renderUnbrokenTitle(slot.recipe_title)}</button><p>Порций: ${slot.servings}</p></div>
      ${transferHandle(`${target} data-recipe-id="${slot.recipe_id}"`, slot.recipe_title, 'Переместить или обменять', state.busy)}
    </div>` : '<p class="slot-empty-instruction muted">Перетащите блюдо сюда или нажмите «Выбрать блюдо».</p>'}
    <div class="slot-actions${slot ? ' slot-actions-secondary' : ''}">
      <button id="pick-${mealId}" class="${slot ? 'text-button' : 'button button-small button-secondary'}" data-action="pick-slot" ${target} ${disabled}
        aria-haspopup="dialog" aria-describedby="${mealId} plan-day-${dayIndex}">${slot ? 'Изменить блюдо' : 'Выбрать блюдо'}</button>
      ${slot ? `<button class="text-button slot-delete" data-action="delete-slot" ${target} ${disabled}
        aria-describedby="${mealId} plan-day-${dayIndex}">Удалить</button>` : ''}
      <button type="button" class="button button-small button-secondary" data-action="place-transfer" data-transfer-place
        aria-describedby="${mealId} plan-day-${dayIndex}" hidden>Выбрать слот</button>
    </div>
  </section>`;
}

function progress(plan) {
  const {filled, total} = planProgress(plan);
  return `<div class="plan-progress">
    <p>${filled} из ${total} приёмов пищи заполнено</p>
    <progress aria-label="Заполненные приёмы пищи" value="${filled}" max="${total || 1}"></progress>
  </div>`;
}

function savedPlans(state, {newDraft = false, draftIds = []} = {}) {
  const {plans} = state;
  const disabled = state.busy ? 'disabled' : '';
  return `<header class="page-heading plans-heading">
    <div><h1>Мои рационы</h1><p class="muted">Сохранено: ${counted(plans.length, 'рацион', 'рациона', 'рационов')}</p></div>
    ${plans.length ? `<button class="button button-primary" data-action="new-plan" ${disabled}>${newDraft ? 'Продолжить черновик' : 'Создать рацион'}</button>` : ''}
  </header>
    ${plans.length ? `<div class="saved-plan-grid">${plans.map((plan) => `<article class="saved-plan">
      <header><h2>${renderUnbrokenTitle(planTitle(plan))}</h2>
        <p class="muted">${escapeHtml(planRange(plan))} · ${DURATION_LABELS[plan.duration_days]}</p>
      </header>
      ${progress(plan)}
      <div class="plan-card-actions">
        <button class="button button-secondary" data-action="edit-plan" data-plan-id="${plan.id}" ${disabled}>${draftIds.includes(plan.id) ? 'Продолжить черновик' : 'Редактировать'}</button>
        <button class="button button-secondary" data-action="plan-shopping" data-plan-id="${plan.id}" ${disabled}>Список покупок</button>
        <button class="text-button" data-action="duplicate-plan" data-plan-id="${plan.id}" ${disabled}>Дублировать</button>
        <button class="text-button plan-delete" data-action="delete-plan" data-plan-id="${plan.id}" ${disabled}>Удалить</button>
      </div>
    </article>`).join('')}</div>` : renderStatus({
      title: newDraft ? 'Есть несохранённый черновик' : 'Рационов пока нет',
      text: newDraft ? 'Продолжите составлять рацион.' : 'Составьте меню на один, три или семь дней.',
      action: 'new-plan', actionLabel: newDraft ? 'Продолжить черновик' : 'Создать первый рацион',
    })}`;
}

export function draftStatus(state) {
  return state.busy === 'save-plan' ? 'Сохраняем рацион…'
    : state.planDraft.dirty ? 'Есть несохранённые изменения'
      : state.planDraft.plan.id ? 'Сохранено' : 'Новый черновик';
}

function allDayMealChoice(plan, {id, label}) {
  const days = dailyMeals(plan);
  const selected = days.filter((day) => day.includes(id)).length;
  const mixed = selected > 0 && selected < days.length;
  return `<label><input type="checkbox" name="enabled_meals" data-change="plan-meal" value="${id}"
    ${selected === days.length ? 'checked' : ''} ${mixed ? 'data-mixed aria-checked="mixed"' : ''} />
    <span>${label}${mixed ? '<small class="meal-partial">Часть дней</small>' : ''}</span></label>`;
}

function dayNavigation(days) {
  if (days.length < 2) return '';
  return `<nav id="plan-days" class="plan-day-nav" aria-label="Дни рациона" tabindex="-1">${days.map((day) => {
    const filled = day.meals.filter(({slot}) => slot).length;
    const date = DAY_FORMAT.format(day.date);
    return `<a href="#plan-day-${day.dayIndex}" data-action="jump-plan-day" data-day-index="${day.dayIndex}"
      aria-label="${escapeAttr(date)}, заполнено ${filled} из ${day.meals.length}" title="${escapeAttr(date)}">
      <b>${day.date.getUTCDate()}</b><small>${filled}/${day.meals.length}</small></a>`;
  }).join('')}</nav>`;
}

export function renderServerPlan(plan) {
  return `<h3>${renderUnbrokenTitle(planTitle(plan))}</h3>
    <p class="muted">${escapeHtml(planRange(plan))}</p>
    ${buildPlanDays(plan).map((day) => `<section class="server-plan-day">
      <h4>${escapeHtml(DAY_FORMAT.format(day.date))}</h4>
      ${day.meals.length ? `<ul>${day.meals.map(({slot, label}) => `<li><b>${escapeHtml(label)}</b>
        ${slot ? `${renderUnbrokenTitle(slot.recipe_title)} <span>Порций: ${slot.servings}</span>` : '<span>Блюдо не выбрано</span>'}</li>`).join('')}</ul>`
        : '<p>Нет приёмов пищи.</p>'}
    </section>`).join('')}`;
}

function planEditor(state, library) {
  const {plan, duplicate, omitted, dirty} = state.planDraft;
  const disabled = state.busy ? 'disabled' : '';
  const dates = buildPlanDays(plan);
  const today = isoToday();
  return `<header class="page-heading editor-heading">
      <button class="text-button" data-action="plan-list" ${disabled}>← Мои рационы</button>
      <h1 tabindex="-1" id="plan-editor-title">${plan.id ? 'Редактировать рацион' : duplicate ? 'Копия рациона' : 'Новый рацион'}</h1>
    </header>
    ${state.restoredDraft ? '<p class="inline-notice" role="status">Восстановлен несохранённый черновик.</p>' : ''}
    ${state.planConflict === plan.id && plan.id ? `<p class="inline-notice">Сохранённая версия изменилась. Ваши правки остались в черновике.
      <button class="text-button" type="button" data-action="view-server-plan" aria-haspopup="dialog">Посмотреть сохранённую версию</button></p>` : ''}
    <p class="inline-notice" data-draft-storage-warning role="status" ${state.draftStorageUnavailable ? '' : 'hidden'}>Хранилище вкладки недоступно. Сохраните рацион перед обновлением страницы.</p>
    <div class="editor-toolbar" data-editor-toolbar>
      <p class="draft-status" data-draft-status tabindex="-1" role="status">${draftStatus(state)}</p>
      <div class="plan-editor-actions">
        <button class="button button-primary" type="submit" form="plan-editor" data-save-plan ${disabled || (plan.id && !dirty ? 'disabled' : '')}>Сохранить рацион</button>
        <button class="button button-secondary" type="submit" form="plan-editor" data-save-shopping ${disabled}>${plan.id && !dirty ? 'Перейти к покупкам' : 'Сохранить и перейти к покупкам'}</button>
        <button class="text-button" type="button" data-action="discard-draft" ${disabled}
          ${plan.id && !dirty ? 'hidden' : ''}>Отменить изменения</button>
      </div>
      <p data-transfer-drag-live class="visually-hidden" role="status"></p>
      <div class="editor-transfer-status">
        <p data-transfer-live role="status"></p>
        <button class="text-button" data-action="cancel-transfer" hidden>Отменить выбор</button>
        <button class="text-button" data-action="undo-transfer" hidden>Отменить перестановку</button>
      </div>
      ${dayNavigation(dates)}
    </div>
    <div class="plan-workspace">
      <div class="plan-settings">
        <form id="plan-editor" data-form="plan-editor" class="plan-editor-form">
          <fieldset class="plan-configuration" ${disabled}>
            <label>Название (необязательно)<input name="title" data-input="plan-title" maxlength="120"
              value="${escapeAttr(plan.title)}" placeholder="${escapeAttr(planTitle({...plan, title: ''}))}" /></label>
            <label>Дата начала<input name="start_date" data-change="plan-date" type="date"
              min="0001-01-01" max="9999-12-31" value="${escapeAttr(plan.start_date)}" required /></label>
            <div><p class="muted">${escapeHtml(planRange(plan) || 'Выберите корректную дату начала.')}</p>
              ${duplicate ? '<p class="muted">Выберите дату начала для копии.</p>' : ''}
            </div>
            <fieldset><legend>Длительность</legend><div class="choice-row">
              ${DURATIONS.map((days) => `<label><input type="radio" name="duration_days" data-change="plan-duration" value="${days}" ${plan.duration_days === days ? 'checked' : ''} />${DURATION_LABELS[days]}</label>`).join('')}
            </div></fieldset>
            <fieldset><legend>Приёмы пищи для всех дней</legend>
              <p class="muted">Общая настройка включает или выключает приём пищи сразу во всех днях. Отдельные дни настройте в меню.</p>
              <div class="choice-row meals-choice">
              ${MEALS.map((meal) => allDayMealChoice(plan, meal)).join('')}
            </div></fieldset>
          </fieldset>
        </form>
          <div class="plan-default-servings">
            <label for="plan-auto-servings">Порций на новое блюдо
              <input id="plan-auto-servings" type="number" min="1" max="20" step="1"
                data-change="plan-auto-servings" value="${escapeAttr(state.planDraft.generationServings ?? 1)}" ${disabled} />
            </label>
          </div>
          <section class="plan-auto-fill" aria-labelledby="auto-fill-title">
            <h3 id="auto-fill-title">Автоматически подобрать блюда</h3>
            <p class="muted">Заполним меню блюдами из избранного без частых повторов.</p>
            <div class="plan-auto-actions">
              <button class="button button-secondary" type="button" data-action="auto-fill-plan" ${disabled}>Заполнить пустые слоты</button>
              <button class="text-button" type="button" data-action="regenerate-plan" ${disabled}>Пересобрать меню</button>
            </div>
            <p class="muted" role="status" aria-live="polite">${escapeHtml(state.planDraft.generationNotice || 'Все изменения останутся черновиком до нажатия «Сохранить рацион».')}</p>
          </section>
          ${omitted ? `<p class="inline-notice">Пропущено блюд · ${omitted}. Некоторые блюда сняты с публикации или больше не подходят для этого приёма пищи.</p>` : ''}
      </div>
      ${renderPlanLibrary(state, library)}
      <section class="active-plan" aria-labelledby="plan-menu-title">
        <header class="active-plan-header">
          <h2 id="plan-menu-title">Меню</h2>
          ${progress(plan)}
        </header>
        ${dates.map((day) => {
          const isToday = day.date.toISOString().slice(0, 10) === today;
          return `<section class="plan-day${isToday ? ' is-today' : ''}">
          <header class="plan-day-title"><h3 id="plan-day-${day.dayIndex}" tabindex="-1">${escapeHtml(DAY_FORMAT.format(day.date))}</h3>
            ${dates.length > 1 ? '<a href="#plan-days" data-action="jump-plan-day" class="text-button day-nav-return">К списку дней</a>' : ''}
            ${isToday ? '<span class="day-today" aria-current="date">Сегодня</span>' : ''}</header>
          <fieldset class="plan-day-meals" ${disabled}>
            <legend>Приёмы пищи · ${day.meals.length} из 4</legend>
            <div class="choice-row meals-choice">
              ${MEALS.map(({id, label}) => `<label><input type="checkbox" data-change="plan-day-meal"
                data-day-index="${day.dayIndex}" value="${id}" ${day.meals.some((meal) => meal.id === id) ? 'checked' : ''} />${label}</label>`).join('')}
            </div>
          </fieldset>
          ${day.meals.length ? `<div class="slots-grid">${day.meals.map((meal) => slotCard(state, day.dayIndex, meal)).join('')}</div>` : '<p class="muted plan-day-empty">На этот день приёмы пищи не запланированы.</p>'}
        </section>`;
        }).join('')}
      </section>
    </div>`;
}

export function renderPlansView(state, library = {query: '', open: true}) {
  if (!hasWorkspace(state.session)) {
    return renderStatus({kind: 'error', title: 'Не удалось открыть гостевое пространство',
      action: 'retry-session', actionLabel: 'Повторить'});
  }
  if (state.planMode === 'list') {
    if (state.plansStatus === 'loading' || state.plansStatus === 'idle') {
      return renderStatus({kind: 'loading', title: 'Загружаем рационы'});
    }
    return state.plansStatus === 'error' ? renderPlansError(state) : savedPlans(state, library);
  }
  if (state.activePlanStatus === 'loading') return renderStatus({kind: 'loading', title: 'Загружаем рацион'});
  if (state.activePlanStatus === 'error') {
    return `<button class="text-button" data-action="plan-list">← Мои рационы</button>
      ${renderStatus({kind: 'error', title: 'Рацион не загрузился', action: 'retry-active-plan'})}`;
  }
  return state.planDraft ? planEditor(state, library) : '';
}

export function renderNavigationDecision(needsSavedPlan) {
  return `<div class="dialog-content plan-confirmation">
    <h2 id="dialog-title">Есть несохранённые изменения</h2>
    <p>${needsSavedPlan ? 'Покупки доступны после сохранения рациона. Чтобы оставить новый рацион черновиком, вернитесь в «Мои рационы» и выберите покупки сохранённого плана.'
      : 'Можно сохранить рацион или продолжить переход. Если уйти без сохранения, правки останутся в черновике этой вкладки, а сохранённый рацион не изменится.'}</p>
    <div class="plan-card-actions">
      <button class="button button-primary" data-action="save-and-navigate">Сохранить и перейти</button>
      ${needsSavedPlan ? '' : '<button class="button button-secondary" data-action="keep-draft-and-navigate">Перейти без сохранения</button>'}
      <button class="text-button" data-action="close-dialog" autofocus>Остаться</button>
    </div>
  </div>`;
}
