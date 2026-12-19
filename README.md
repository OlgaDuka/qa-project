# qa-project

Учебный проект курса OTUS JavaScript QA Engineer: автотесты на Jest. Проект написан на TypeScript.

## Требования

- Node.js >= 22.18 (нужен для Allure CLI версии 3)
- Java не требуется: Allure Report 3 — Node.js-приложение

## Установка и запуск тестов

```bash
npm install
npm test
```

`npm test` запускает Jest и сразу формирует:

- вывод в консоль (стандартный репортёр Jest);
- HTML-отчёт **jest-html-reporter** — `reports/jest-html-report.html` (открывается в браузере как обычная страница);
- сырые результаты для Allure — каталог `allure-results/`.

Перед запуском тестов каталог `allure-results/` автоматически очищается (`pretest`), чтобы в отчёт не попадали результаты предыдущих прогонов.

## TypeScript

Все исходники проекта (`src/`, `framework/`, `test/`, `specs/`) — файлы `.ts`.

| Файл                  | Назначение                                                                  |
| --------------------- | --------------------------------------------------------------------------- |
| `tsconfig.json`       | настройки компилятора для проверки типов (`strict: true`, `noEmit: true`)   |
| `tsconfig.build.json` | сборка приложения в `dist/` (CommonJS, только `src/`)                       |
| `typings/`            | локальные декларации для пакетов без собственных типов (`jest-json-schema`) |

Основные команды:

```bash
npm run type-check   # tsc --noEmit — проверка типов без сборки
npm run build        # tsc -p tsconfig.build.json — сборка приложения в dist/
```

Как TypeScript подключён к инструментам:

- **Jest** — `babel-jest` вместе с `@babel/preset-typescript` (`babel.config.js`): типы удаляются при транспиляции, поэтому тесты запускаются без отдельного шага компиляции, а типы проверяет `npm run type-check`;
- **ESLint** — `typescript-eslint` (`eslint.config.mjs`): парсер и рекомендованные правила для `.ts`;
- **Prettier** — форматирует `.ts` без дополнительных настроек.

В `tsconfig.json` выбраны `module: preserve` и `moduleResolution: bundler`, поэтому в относительных импортах не нужно указывать расширения файлов. Включён `verbatimModuleSyntax`: типы импортируются через `import type`, чтобы Babel корректно удалял их при транспиляции.

## HTML-отчёт jest-html-reporter

Репортёр подключён в `jest.config.js`:

```js
reporters: [
  'default', // обычный вывод в консоль
  [
    'jest-html-reporter',
    {
      pageTitle: 'Отчёт о тестировании QA-проекта',
      outputPath: 'reports/jest-html-report.html',
      includeFailureMsg: true, // текст ошибок упавших тестов
      includeSuiteFailure: true, // ошибки уровня describe/файла
      includeConsoleLog: true, // console.log из тестов
      includeStackTrace: true,
      sort: 'status', // сначала упавшие, затем пропущенные и пройденные
      theme: 'defaultTheme',
    },
  ],
]
```

Отчёт самодостаточный: один HTML-файл со встроенными стилями и скриптами, открывается двойным кликом, интернет не нужен.

## Отчёт Allure

Интеграция подключается через тестовое окружение `allure-jest` в `jest.config.js`:

```js
testEnvironment: 'allure-jest/node'
```

Jest пишет данные о тестах в `allure-results/`, а HTML-отчёт из них генерирует Allure CLI:

```bash
npm run allure:generate   # → каталог allure-report/ (index.html внутри)
npm run allure:open       # поднять локальный сервер и открыть отчёт в браузере
```

> Отчёт Allure нельзя открыть через `file://`: страница подгружает данные запросами, поэтому нужен веб-сервер — его и поднимает `npm run allure:open`.

## Скрипты

| Скрипт                    | Что делает                                                   |
| ------------------------- | ------------------------------------------------------------ |
| `npm test`                | запуск Jest: консоль + HTML-отчёт + результаты для Allure    |
| `npm run test:ci`         | Jest для CI: HTML-отчёт + `reports/jest-results.json`        |
| `npm run test:notifier`   | самотесты скрипта уведомлений Telegram                       |
| `npm run type-check`      | проверка типов TypeScript (`tsc --noEmit`)                   |
| `npm run build`           | сборка приложения в `dist/` (`tsc -p tsconfig.build.json`)   |
| `npm start`               | сборка и запуск `dist/main.js`                               |
| `npm run allure:generate` | генерация статического HTML-отчёта Allure в `allure-report/` |
| `npm run allure:open`     | запуск сервера и открытие отчёта Allure в браузере           |
| `npm run allure:clean`    | удаление `allure-results/` и `allure-report/`                |
| `npm run lint`            | ESLint с автоисправлением                                    |
| `npm run lint:ci`         | ESLint без изменений файлов                                  |

## CI в GitHub Actions

Пайплайн описан в `.github/workflows/ci.yml` и запускается:

- на push в `master` и `cicd1`;
- на pull request в `master`;
- вручную через **Actions → CI → Run workflow**.

Ветка `cicd1` после слияния в `master` не удаляется: она остаётся в проекте,
и пайплайн продолжает запускаться на push в неё. Workflow сам ветки не удаляет —
при мердже pull request просто не нажимайте **Delete branch** и проверьте, что
в настройках репозитория не включено автоматическое удаление head-веток.

| Job             | Что делает                                                              |
| --------------- | ----------------------------------------------------------------------- |
| `quality`       | `npm ci`, самотесты notifier, ESLint, `tsc --noEmit`                    |
| `test`          | `npm run test:ci`: Jest, HTML-отчёт, JSON-сводка, Allure и покрытие     |
| `deploy_report` | публикует HTML-отчёт на GitHub Pages при push в `master`                |
| `notify`        | отправляет сводку и HTML-отчёт в Telegram                               |

HTML-отчёт и уведомление собираются даже при упавших тестах: шаг тестов помечен
`continue-on-error`, а публикация и уведомление выполняются с `if: always()`.
Сам job `test` при этом падает — красный статус честно показывает, что тесты
не прошли. Отчёт всегда доступен в артефактах запуска (`jest-report`), а на
`master` ещё и на GitHub Pages.

### Telegram-бот

1. Создайте бота у [@BotFather](https://t.me/BotFather): команда `/newbot`,
   затем скопируйте токен вида `123456789:AA...`.
2. Добавьте бота в чат: в группу — участником, в канал — администратором
   с правом публикации.
3. Напишите боту сообщение и узнайте `chat_id`:
   `https://api.telegram.org/bot<TOKEN>/getUpdates` → поле
   `result[].message.chat.id`. У групп id отрицательный, у супергрупп
   начинается с `-100`. Вместо id можно указать `@username` публичного канала.
4. В GitHub откройте **Settings → Secrets and variables → Actions** и добавьте:
   - `TELEGRAM_BOT_TOKEN` — токен бота (Secret);
   - `TELEGRAM_CHAT_ID` — id чата (Secret);
   - `TELEGRAM_MESSAGE_THREAD_ID` — id темы в супергруппе (Secret, необязательно);
   - `NOTIFY_ON` — `always` (по умолчанию) или `failure` (Variable, необязательно).
5. Токен не коммитьте: `.env` уже в `.gitignore`, а workflow читает только секреты.

Если секреты не заданы (например, в PR из форка), шаг уведомления пропускается
без ошибки — CI не падает из-за отсутствия доступа к Telegram.

### Переменные для API-тестов

Файла `.env` в CI нет — и коммитить его не нужно. Тестовый шаг получает значения
из GitHub, а `dotenv` в `framework/config/config.ts` не перезаписывает уже
заданные переменные окружения:

| Имя                | Где задать | Обязательно | Значение по умолчанию            |
| ------------------ | ---------- | ----------- | -------------------------------- |
| `BASE_URL`         | Variable   | нет         | `https://bookstore.demoqa.com`   |
| `USERNAME`         | Secret     | да          | пользователь из локального `.env` |
| `PASSWORD`         | Secret     | да          | пароль из локального `.env`      |
| `INVALID_PASSWORD` | Variable   | нет         | `12345678`                       |

Локально по-прежнему используется `.env` (он в `.gitignore`), а в CI те же
значения подставляются из секретов и переменных репозитория.

### GitHub Pages

В **Settings → Pages → Build and deployment** выберите
**Source: GitHub Actions**. После первого push в `master` отчёт будет доступен
по адресу `https://<username>.github.io/qa-project/`, и эта ссылка попадёт
в уведомление. Публикация выполняется отдельным job'ом `deploy_report`
и не блокирует тесты.

### Проверка уведомления локально

Посмотреть текст сообщения, не отправляя его:

```powershell
$env:DRY_RUN = '1'
$env:TEST_OUTCOME = 'failure'
$env:QUALITY_OUTCOME = 'success'
node scripts/telegram-notify.mjs
```

Отправить реальное сообщение:

```powershell
$env:TELEGRAM_BOT_TOKEN = '<токен>'
$env:TELEGRAM_CHAT_ID = '<chat_id>'
node scripts/telegram-notify.mjs
```

Скрипт также понимает `TELEGRAM_API_BASE`, `REPORT_PATH`, `SUMMARY_PATH`,
`PAGES_URL` и `NOTIFY_ON`. По умолчанию он берёт
`reports/jest-html-report.html` и `reports/jest-results.json`, поэтому перед
запуском выполните `npm run test:ci`.

## Структура

- `src/` — функции, которые тестируются юнит-тестами (`.ts`);
- `test/app.test.ts` — юнит-тесты;
- `specs/` — API-тесты Bookstore (демо-стенд `bookstore.demoqa.com`);
- `framework/` — конфигурация, фикстуры, типы и сервисы для API-тестов;
- `typings/` — локальные декларации типов для сторонних пакетов;
- `scripts/telegram-notify.mjs` — уведомление в Telegram и отправка HTML-отчёта;
- `.github/workflows/ci.yml` — CI: тесты, артефакты, GitHub Pages, Telegram;
- `jest.config.js` — конфигурация Jest и репортёров;
- `tsconfig.json`, `tsconfig.build.json` — настройки TypeScript.

## Известные расхождения с контрактом

Часть API-тестов фиксирует реальные расхождения demo-стенда с описанным
контрактом: коды `400`/`404`, ответ `200` вместо `400` при ошибке генерации
токена, `204` вместо `200` при удалении пользователя и текст ошибки
неавторизованного запроса.

Ожидания, которые были явно неверными, приведены к фактическому поведению API.
Тесты на баг с генерацией токена помечены `test.failing`: пока API отвечает
`200` вместо `400`, Jest считает их ожидаемо падающими и не красит CI. Когда
баг исправят, такой тест упадёт с сообщением «Failing test passed even though it
was supposed to fail» — тогда `test.failing` нужно убрать. Подробности —
в комментариях внутри `specs/*.spec.ts`.
