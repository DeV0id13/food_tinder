import {escapeAttr, escapeHtml} from '../utils/dom.js';

function passwordField({id, label = 'Пароль', name = 'password', autocomplete = 'current-password', registration = false}) {
  return `<div class="password-control">
    <label for="${id}">${label}</label>
    <div class="password-field">
      <input id="${id}" name="${name}" type="password" autocomplete="${autocomplete}" required
        ${registration ? 'minlength="10" aria-describedby="password-help"' : ''} />
      <button type="button" class="password-toggle" data-action="toggle-password" aria-controls="${id}"
        aria-label="Показать пароль" aria-pressed="false">Показать</button>
    </div>
  </div>`;
}

function loginForm(state) {
  const email = state.registeredEmail;
  return `<form class="auth-form" data-form="login">
    <label>Электронная почта<input name="email" type="email" autocomplete="email" required value="${escapeAttr(email)}" /></label>
    ${passwordField({id: 'login-password'})}
    <button class="button button-primary" type="submit" ${state.busy === 'auth' ? 'disabled' : ''}>Войти</button>
  </form>`;
}

function registerForm(state) {
  return `<form class="auth-form" data-form="register">
    <label>Имя<input name="first_name" type="text" autocomplete="given-name" maxlength="150" required /></label>
    <label>Электронная почта<input name="email" type="email" autocomplete="email" required value="${escapeAttr(state.registeredEmail)}" /></label>
    ${passwordField({id: 'register-password', autocomplete: 'new-password', registration: true})}
    <p id="password-help" class="form-help">Минимум 10 символов. Используйте латинские буквы, цифры и _. Нужны заглавная и строчная буквы, цифра и _.</p>
    <p class="form-help">После регистрации вход выполнится автоматически. Ваши избранные блюда, реакции, рационы и покупки сохранятся в новом аккаунте.</p>
    <button class="button button-primary" type="submit" ${state.busy === 'auth' ? 'disabled' : ''}>Создать аккаунт</button>
  </form>`;
}

export function renderAuthView(state) {
  if (state.session.authenticated) {
    const saving = Boolean(state.busy);
    const profile = state.account;
    return `<section class="account-card">
      <header class="page-heading"><h1>Аккаунт</h1></header>
      <div class="account-details">
        <p>Электронная почта: <strong>${escapeHtml(state.session.email)}</strong></p>
        ${state.accountStatus === 'error' ? `<div role="alert">
          Не удалось загрузить профиль.
          <button class="button button-secondary" data-action="retry-account">Повторить</button>
        </div>` : ''}
        ${state.accountStatus === 'loading' || state.accountStatus === 'idle'
    ? '<p role="status">Загружаем профиль…</p>' : ''}
        ${profile && state.accountStatus === 'ready' ? `
          <form class="auth-form account-form" data-form="account-names">
            <h2>Личные данные</h2>
            <label>Имя<input name="first_name" type="text" maxlength="150" autocomplete="given-name"
              value="${escapeAttr(profile.first_name)}" required /></label>
            <label>Фамилия<input name="last_name" type="text" maxlength="150" autocomplete="family-name"
              value="${escapeAttr(profile.last_name)}" /></label>
            <button class="button button-primary" type="submit" ${saving ? 'disabled' : ''}>Сохранить данные</button>
          </form>
          <form class="auth-form account-form" data-form="account-email">
            <h2>Сменить электронную почту</h2>
            <label>Новый email<input name="email" type="email" autocomplete="email"
              value="${escapeAttr(profile.email)}" required /></label>
            ${passwordField({id: 'account-password', name: 'current_password', label: 'Текущий пароль'})}
            <p class="form-help">После изменения используйте новый email для входа.
              Подтверждение нового адреса пока не настроено.</p>
            <button class="button button-secondary" type="submit" ${saving ? 'disabled' : ''}>Изменить email</button>
          </form>` : ''}
        <button class="button button-secondary" data-action="logout" ${saving ? 'disabled' : ''}>Выйти</button>
      </div>
    </section>`;
  }
  const registering = state.authTab === 'register';
  return `<div class="auth-layout">
    <section class="auth-card">
      <h1>${registering ? 'Регистрация' : 'Вход'}</h1>
      <div class="tabs" role="group" aria-label="Вход или регистрация">
        <button data-action="auth-tab" data-tab="login" aria-pressed="${!registering}">Вход</button>
        <button data-action="auth-tab" data-tab="register" aria-pressed="${registering}">Регистрация</button>
      </div>
      <p class="form-help guest-account-note">Все функции доступны без входа. Гостевые данные сохраняются 30 дней с последней активности. Создайте аккаунт для постоянного хранения и доступа с других устройств.</p>
      ${!registering ? '<p class="inline-notice">При входе в существующий аккаунт данные гостя будут удалены. Данные аккаунта не изменятся.</p>' : ''}
      ${state.authNotice ? `<div class="inline-notice" role="status">${escapeHtml(state.authNotice)}</div>` : ''}
      ${registering ? registerForm(state) : loginForm(state)}
    </section>
    <img class="auth-photo" src="/assets/editorial/kitchen.webp" alt="" />
  </div>`;
}
