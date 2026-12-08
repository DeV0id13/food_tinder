# FT-06 — frontend

Отчёт об этапе FT-06 с дополнениями FT-09. Текущий запуск, черновики, автоподбор
и сценарий проверки описаны во [frontend README](../../frontend/README.md).

## Результат

`frontend/` полностью заменён на модульное vanilla JavaScript приложение. Пользовательский
сценарий FT-01…FT-05 доступен через UI: гостевой каталог, регистрация и отдельный login,
реакции, избранное, ручные рационы, shopping list и backend CSV/TXT export.

Frontend хранит данные только в runtime state. При обновлении страницы приложение восстанавливает
сессию и загружает данные раздела, указанного в URL.

## Навигация FT-09

| Раздел | URL |
| --- | --- |
| Лента | `/` |
| Рецепты | `/recipes` |
| Избранное | `/favorites` |
| Рационы | `/plans` |
| Покупки | `/shopping` |
| Аккаунт | `/account` |

Переходы между разделами добавляют записи в историю браузера. Изменения поиска и фильтров
обновляют текущий URL каталога, например `/recipes?q=суп&meal=lunch&time=60&favorites=1`.
Гость видит подсказку о входе в приватном разделе по тому же адресу. Если открыть вход из
этой подсказки, успешный вход вернёт в запрошенный раздел. «Назад» после выхода открывает
приватный раздел в гостевом режиме.

Caddy отдаёт SPA по существующему `try_files` и отдельно обрабатывает Django Admin, API и media.
Маршруты сервера и конфигурация Caddy для FT-09 совместимы с этими ссылками.

## Стек и структура

- HTML5, CSS, vanilla JavaScript, ES modules;
- Vite 8.3.4 — dev server, `/api/` proxy и production build;
- Node built-in test runner, без отдельного test framework;
- локальные Manrope, favicon и фотографии прежнего прототипа.

Ключевые каталоги:

- `src/views/` — чистые render-функции экранов;
- `src/components/` — карточка и detail рецепта;
- `src/state/` — структура runtime state и сброс приватных данных;
- `src/utils/` — DOM escaping, форматирование, plan helpers, Blob download;
- `src/app.js` — controller событий, загрузок и мутаций;

Композиция приложения находится в `frontend/src/app.js`. Она связывает
обработчики событий и общие защиты запросов с контроллерами:

- `account.js` — сессия и данные аккаунта;
- `recipes.js` — лента, каталог, избранное, карточка и отмена свайпа;
- `plans.js` — рационы, черновик, выбор и перенос блюд;
- `shopping.js` — загрузка, отметки и скачивание покупок;
- `navigation.js` — маршруты и browser history, диалоги и подтверждения выхода.

Контроллеры работают с одним объектом состояния, существующими views и
внедряемым клиентом API. Поколение сессии и версии запросов защищают интерфейс
от запоздавших ответов. ESLint проверяет исходники, тесты и конфигурацию.

## API client

`ApiClient` принимает только URL под `/api/v1/`, добавляет query parameters, всегда отправляет
`credentials: "include"` и централизованно обрабатывает:

- JSON и текстовые ошибки;
- `204 No Content` как `null`;
- 400 `validation`, 401/403 `auth`, 404 `not_found`, 5xx `server`;
- fetch failure как отдельный `network` error;
- Blob response и filename/filename* из `Content-Disposition`.

Native browser `fetch` вызывается через глобальный объект, а не как метод экземпляра
`ApiClient`: это сохраняет обязательный receiver браузерного API. Отдельный тест
защищает от возврата `Illegal invocation`, ошибочно выглядевшего как network failure.

UI обновляет favorite/feed/plan только после успешного ответа. Ошибка не приводит к
optimistic success. 403 показывает повторный вход; client дополнительно перечитывает session,
чтобы отличить гостя от ещё существующей сессии с CSRF-проблемой.

Каталог поддерживает серверную пагинацию; favorites/plans собираются по `next` с `limit=100`.
Авторизованная лента читает первую страницу `limit=30&offset=0` после свайпа.
Гостевая лента догружает следующие страницы по `next`, когда все текущие рецепты
скрыты локально, сохраняя уже загруженные рецепты для отмены свайпа.

## Session и CSRF

1. При boot: `GET /api/v1/auth/session/`.
2. Django устанавливает `csrftoken`; session DTO определяет guest/authenticated state.
3. Перед POST/PUT/PATCH/DELETE client читает актуальный `csrftoken` из cookie.
4. Если cookie нет, client повторно вызывает session endpoint.
5. Unsafe request получает `X-CSRFToken`, JSON body и session cookie.
6. После login `RealApi` обязательно повторно читает session endpoint, поэтому следующий
   unsafe request использует ротированный CSRF token.
7. Logout очищает runtime private state и возвращает публичную ленту.

После подтверждённого `POST logout/` (204) `RealApi.logout()` возвращает guest session.
Controller сразу очищает приватные данные и отрисовывает гостя; дополнительный GET session
для CSRF выполняется отдельно, его ошибка показывается, но не отменяет успешный выход.
Если сам POST не прошёл, состояние аккаунта сохраняется и сообщение об успешном выходе не появляется.

Все загрузки привязаны к поколению сессии, ID аккаунта и номеру запроса конкретного ресурса.
Поколение меняется при login/logout (включая повторный вход тем же аккаунтом) и смене/сбросе
авторизации. Устаревшие результаты и ошибки игнорируются до изменения state; проверка
повторяется и после асинхронного session refresh при 403. Это относится также к персональной
ленте. При открытии прямой ссылки на рационы или покупки сначала восстанавливается сессия.

Пароль используется только для текущего register/login request. Session token, cookies и
пароль не записываются в browser storage.

## Backend endpoints

| Область | Endpoints |
| --- | --- |
| Auth | `GET auth/session/`, `POST auth/register/`, `POST auth/login/`, `POST auth/logout/` |
| Catalog | `GET recipes/`, `GET recipes/<id>/` |
| Preferences | `GET preferences/feed/`, `POST preferences/swipes/`, `POST preferences/swipes/undo/`, `PUT preferences/favorites/<id>/`, `GET preferences/favorites/` |
| Planning | `GET/POST meal-plans/`, `GET/DELETE meal-plans/<id>/`, `PUT/DELETE meal-plans/<id>/slots/<day>/<meal>/` |
| Shopping | `GET shopping-list/?plan_id=`, `PUT shopping-list/<plan>/purchases/<ingredient>/`, `DELETE shopping-list/<plan>/purchases/`, `GET shopping-list/export/?plan_id=&file_type=csv\|txt` |

Все пути добавляются к `/api/v1/`; завершающий slash сохранён.

## Feed, guest и favorites

- Feed публичен; вошедший пользователь получает персональные исключения от backend.
- Like гостя открывает экран входа.
- Guest dislike добавляет ID только в runtime `Set`, не отправляется и исчезает при reload.
  Когда все загруженные блюда скрыты, подгружается следующая страница до конца ленты.
- Authenticated like/dislike вызывает API, затем перезагружает первую страницу feed.
- Кнопка «Отменить» использует токен последнего свайпа и обновляет ленту и избранное.
  Для гостя отмена удаляет последний скрытый ID из локального `Set`.
- Favorite — отдельный PUT. Он меняет звезду/коллекцию после успеха и не скрывает карточку.
- Favorite IDs строятся из server favorites response, так как RecipeSummary не содержит
  `is_favorite`.

## Meal plan flow

Создание передаёт только `start_date`, `duration_days` (1/3/7) и непустой
`enabled_meals`. Список планов сортирует backend; UI выбирает активный ID и отдельно получает
PlanDetail. Дни вычисляются только для отображения из start_date/day_index.

«Выбрать блюдо» открывает диалог с фотографиями, временем готовки и поиском по активному
избранному для этого приёма пищи. Пользователь выбирает карточку и сохраняет блюдо с 1–20
порциями. Сохранённый рецепт, удалённый впоследствии из избранного, виден в слоте. Можно
сохранить его с другим числом порций или заменить совместимым рецептом из избранного.

После любой slot/plan mutation cached shopping response инвалидируется. При открытии покупок
или по кнопке «Обновить» выполняется новый backend request.

При переключении рациона запрос запоминает выбранный ID и свой номер. Ответ применяется,
только если ID, номер запроса и сессия всё ещё актуальны. Старые данные убираются на время
загрузки. Перед изменением слота/удалением плана проверяется совпадение отображённого и
выбранного ID; операция использует зафиксированный ID, а picker блокируется на время мутации.
Те же проверки действуют для списка покупок и CSV/TXT. Инвалидация покупок отменяет право
ожидающего старого ответа обновить UI.

## Shopping и export

Повтор после ошибки загрузки рационов заново запрашивает и список рационов, и покупки.
Если выбранный рацион удалён, UI выбирает первый доступный рацион и заменяет
устаревший URL; если ни одного нет, показывает пустое состояние. Ответ 404 при
чтении покупок запускает однократное обновление списка рационов.

Frontend показывает `name`, `quantity` и `unit` из ответа API. Покупки распределяются по
группам на экране. «Куплено» сохраняется на сервере с `quantity_version` показанной позиции.
«Снять все отметки» запрашивает подтверждение для текущего рациона.

CSV/TXT запрашиваются с `file_type`; ответ читается как Blob. Имя берётся из
`Content-Disposition` с fallback. Содержимое файлов не генерируется frontend.

## Dev proxy

`vite.config.js` проксирует `/api` на `http://127.0.0.1:8000` с `changeOrigin: false`.
Frontend открывается через `http://localhost:5173`. Backend settings, CORS и CSRF не менялись.

## Проверки FT-06

Автоматически:

```sh
pnpm test
pnpm lint
pnpm build
```

Тесты покрывают URL building, absolute pagination links, cookie parsing, CSRF bootstrap/header,
day/slot helpers и guest memory-only dislike.

`tests/app-state.test.mjs` проверяет управляемыми Promise обратный порядок ответов рационов
и покупок, поздние network/403 ошибки, повторный запрос того же ID, смену аккаунта A → logout → B,
сброс авторизации и logout 204 с ошибкой GET session. `tests/test_frontend_integration.py`
проверяет подключение всех URLConf и полный cookie/CSRF сценарий auth/catalog/preferences/
planning/shopping с реальной PostgreSQL через основной `config.urls`, включая восстановление
планов и порций в новой сессии.

Ручной сценарий описан в `frontend/README.md`. Проверяются также 1280 px без горизонтального
overflow, loading/empty/error states, независимость Favorite/Like, 1/3/7 plans, servings,
replace, актуальные покупки и оба download действия.

### Интеграция с настоящим backend (19 ноября 2026)

В `ft-06` уже присутствуют модели, миграции и API всех FT-01…FT-05. По текущему поручению
пользователя в `config/urls.py` добавлены недостающие подключения:

- `/api/v1/meal-plans/` → `apps.planning.urls`.
- `/api/v1/shopping-list/` → `apps.shopping.urls`.

Auth, catalog и preferences были подключены ранее. Контракты моделей/API, permissions,
Django sessions, CSRF, settings и зависимости не менялись. Новые миграции не нужны.
На локальной PostgreSQL применены миграции и импортирован каталог
(12 рецептов без перезаписи имеющихся данных). Frontend запущен через Vite на
`http://localhost:5173/`, Django — в Compose на порту 8000.

Проверки:

- `docker compose exec -T web pytest`: **317 passed**, 22 существующих предупреждения
  Django о будущей смене схемы URLField.
- `pytest tests/test_frontend_integration.py -q`: **16 passed**. Общие маршруты, CSRF,
  регистрация без автовхода, вход, избранное/реакции, планы 1/3/7, порции, пересчёт,
  CSV/TXT, восстановление данных в новой сессии и удаление через API.
- Ruff check и format check `config/urls.py tests/test_frontend_integration.py`: успешно.
- `manage.py check`: успешно; `makemigrations --check --dry-run`: изменений нет.
- `npm test`: **51 passed**; `npm run lint` и `npm run build`: успешно.
- `npm run test:integration`: **1 passed** через настоящий Vite proxy, Django и PostgreSQL.
  Используются реальные `ApiClient`/`RealApi`, независимые cookie jars и Origin
  `http://localhost:5173`. Проверены регистрация, ротация CSRF после входа, отдельное
  избранное и лайк, планы 1/3/7, порции, покупки, CSV/TXT, вход тем же аккаунтом из
  новой сессии, сохранённые данные, удаление слота и запрет приватных запросов после выхода.

Live-проверка находится в `frontend/tests/backend-integration.test.mjs` и запускается отдельно:
ей нужны работающие dev-сервисы и заполненный каталог. Она создаёт случайный тестовый аккаунт
`ft06-smoke-…@example.test`, удаляет только собственные планы и снимает своё избранное.
Тестовый аккаунт и его лайк остаются в локальной базе; пароль нигде не выводится и не сохраняется.
Чужие записи и Docker volumes проверка не меняет. Внешний адрес сервера не допускается.

В приватном окне Firefox проверены регистрация без автоматического входа, отдельный вход,
избранное, создание рациона на три дня, назначение рецепта и изменение числа порций.
После изменения с трёх до четырёх порций покупки пересчитались с 300 до 400 г риса и с 450
до 600 г курицы. Firefox подтвердил скачивание CSV и TXT. После перезагрузки в браузере
сохранились сессия и избранное. Восстановление рациона и порций в новой сессии проверено
через Vite и API, как описано выше. Ручной сценарий находится в `frontend/README.md`.

## Ограничения

Пользовательские данные сохраняются в PostgreSQL. Покупки вычисляются из сохранённого рациона.

Не входят profile UI, drag-and-drop, автоплан, ML, undo, история, суммарные КБЖУ, бюджет,
purchased state и production deploy. Backend-изменения ограничены подключением готовых
маршрутов и связанными интеграционными проверками.
