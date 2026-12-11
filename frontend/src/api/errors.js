const DEFAULT_MESSAGES = {
  validation: 'Проверьте заполненные поля.',
  auth: 'Сессия отсутствует или устарела. Войдите снова.',
  not_found: 'Запрошенные данные не найдены.',
  rate_limited: 'Слишком много попыток. Попробуйте позже.',
  server: 'Сервер временно недоступен.',
  network: 'Не удалось связаться с сервером. Проверьте соединение.',
  http: 'Запрос завершился с ошибкой.',
};

export class ApiError extends Error {
  constructor({type = 'http', status = 0, details = null, message, retryAfterSeconds = null} = {}) {
    let rateLimitMessage;
    if (type === 'rate_limited' && retryAfterSeconds !== null) {
      rateLimitMessage = retryAfterSeconds === 0
        ? 'Слишком много попыток. Можно повторить попытку.'
        : `Слишком много попыток. Повторите попытку через ${retryAfterSeconds} сек.`;
    }
    super(message || rateLimitMessage || DEFAULT_MESSAGES[type] || DEFAULT_MESSAGES.http);
    this.name = 'ApiError';
    this.type = type;
    this.status = status;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function errorTypeForStatus(status) {
  if (status === 400) return 'validation';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  return 'http';
}

export function validationMessages(details, prefix = '') {
  if (details == null) return [];
  if (typeof details === 'string') return [prefix ? `${prefix}: ${details}` : details];
  if (Array.isArray(details)) {
    return details.flatMap((value) => validationMessages(value, prefix));
  }
  if (typeof details === 'object') {
    return Object.entries(details).flatMap(([field, value]) => {
      const label = field === 'non_field_errors' || field === 'detail' ? '' : field;
      return validationMessages(value, label);
    });
  }
  return [String(details)];
}

const DETAIL_TRANSLATIONS = {
  'Invalid credentials.': 'Неверный email или пароль.',
  'Log out before registering.': 'Выйдите из текущего аккаунта перед регистрацией.',
  'Create an account to manage account details.': 'Создайте аккаунт, чтобы редактировать его данные.',
  'Incorrect current password.': 'Неверный текущий пароль.',
  'This email is already registered.': 'Этот email уже зарегистрирован.',
  'Enter a valid email address.': 'Введите корректный email.',
  'This field is required.': 'Обязательное поле.',
  'This field may not be blank.': 'Поле не может быть пустым.',
  'This field may not be null.': 'Укажите значение.',
  'This list may not be empty.': 'Выберите хотя бы один вариант.',
  'A valid integer is required.': 'Введите целое число.',
  'Invalid date.': 'Введите корректную дату.',
  'This password is too common.': 'Выберите менее распространённый пароль.',
  'The password is too similar to the email address.': 'Пароль слишком похож на email.',
  'The password is too similar to the first name.': 'Пароль слишком похож на имя.',
  'Unknown field.': 'Неизвестное поле.',
  'Unknown fields are not allowed.': 'Переданы неизвестные поля.',
  'Duration must be 1, 3 or 7 days.': 'Выберите длительность 1, 3 или 7 дней.',
  'Enabled meals must not repeat.': 'Приёмы пищи не должны повторяться.',
  'The plan ends outside the calendar.': 'Дата окончания рациона выходит за пределы календаря.',
  'Specify the meals for every day of the plan.': 'Укажите приёмы пищи для каждого дня.',
  'Meals must not repeat within a day.': 'В одном дне не должно быть повторяющихся приёмов пищи.',
  'Enabled meals must equal the union of daily meals.': 'Проверьте общую настройку и приёмы пищи по дням.',
  'Day index is outside the plan period.': 'Выбранный день не входит в рацион.',
  'Unknown meal type.': 'Неизвестный приём пищи.',
  'This meal is not enabled for this day.': 'Этот приём пищи не включён в выбранном дне.',
  'Recipe is not in favorites.': 'Рецепт отсутствует в избранном.',
  'Recipe is not suitable for this meal.': 'Рецепт не подходит для выбранного приёма пищи.',
  'A slot is outside the enabled meals or days.': 'Блюдо находится вне выбранных дней или приёмов пищи.',
  'A meal can contain only one recipe.': 'В одном приёме пищи может быть только один рецепт.',
  'Expected a JSON boolean.': 'Выберите допустимое значение.',
  'The browser session has changed.': 'Сессия изменилась в другой вкладке.',
  'The shopping quantity has changed.': 'Количество продуктов изменилось.',
  'The plan has changed since it was opened.': 'Рацион изменился после открытия.',
  'A creation key is required.': 'Не удалось сохранить черновик. Откройте его заново.',
  'This creation key was already used with different data.': 'Черновик уже сохранён с другими данными.',
};

const FIELD_LABELS = {
  email: 'Электронная почта', first_name: 'Имя', last_name: 'Фамилия',
  password: 'Пароль', current_password: 'Текущий пароль', start_date: 'Дата начала',
  duration_days: 'Длительность', enabled_meals: 'Приёмы пищи', day_meals: 'Приёмы пищи по дням',
  servings: 'Количество порций', meal_type: 'Приём пищи', recipe_id: 'Рецепт', slots: 'Меню',
  title: 'Название', q: 'Поиск', max_time: 'Время готовки',
};

function localizedDetail(value) {
  if (Object.hasOwn(DETAIL_TRANSLATIONS, value)) return DETAIL_TRANSLATIONS[value];
  if (/^Use at least 10 characters:/.test(value)) {
    return 'Минимум 10 символов: латинские буквы, цифры и _. Нужны заглавная, строчная буквы, цифра и _.';
  }
  const limits = [
    [/^Ensure this field has no more than (\d+) characters\.$/, 'Максимум символов: '],
    [/^Ensure this field has at least (\d+) characters\.$/, 'Минимум символов: '],
    [/^Ensure this value is greater than or equal to (\d+)\.$/, 'Минимальное значение: '],
    [/^Ensure this value is less than or equal to (\d+)\.$/, 'Максимальное значение: '],
  ];
  for (const [pattern, prefix] of limits) {
    const match = pattern.exec(value);
    if (match) return prefix + match[1] + '.';
  }
  const slot = /^Day (\d+), (breakfast|lunch|snack|dinner): (.+)\.$/.exec(value);
  if (slot) {
    const meals = {breakfast: 'завтрак', lunch: 'обед', snack: 'перекус', dinner: 'ужин'};
    return 'День ' + slot[1] + ', ' + meals[slot[2]] + ': '
      + (slot[3].startsWith('choose') ? 'выберите активный рецепт из избранного.' : 'рецепт не подходит для этого приёма пищи.');
  }
  return /[а-яё]/i.test(value) ? value : 'Проверьте значение.';
}

function localizedValidation(details, field = '') {
  if (typeof details === 'string') {
    const label = Object.hasOwn(FIELD_LABELS, field) ? FIELD_LABELS[field] : '';
    return [(label ? label + ': ' : '') + localizedDetail(details)];
  }
  if (Array.isArray(details)) return details.flatMap((item) => localizedValidation(item, field));
  if (details && typeof details === 'object') {
    return Object.entries(details).flatMap(([key, value]) => localizedValidation(value, key));
  }
  return [];
}

export function apiErrorMessage(error) {
  if (!(error instanceof ApiError)) return 'Произошла непредвиденная ошибка.';
  if (error.type === 'validation') {
    const details = localizedValidation(error.details);
    if (details.length) return [...new Set(details)].join(' ');
  }
  if (error.type === 'auth' && error.details?.code === 'session_changed') {
    return 'Сессия изменилась в другой вкладке. Проверьте аккаунт и повторите действие.';
  }
  return /[а-яё]/i.test(error.message) ? error.message
    : DEFAULT_MESSAGES[error.type] || DEFAULT_MESSAGES.http;
}
