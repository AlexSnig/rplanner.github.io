# Перевірка змін

[Правила роботи](../AGENTS.md) · [Архітектура](ARCHITECTURE.md) · [Електрика](ELECTRICAL.md) · [MCP](MCP.md)

## Команди

Запускайте команди з кореня окремої робочої копії. Підготовку Node.js 22, залежностей і Chromium описано в [AGENTS.md](../AGENTS.md). Якщо Chromium уже встановлений окремо, вкажіть у `RPLANNER_CHROMIUM` шлях до його виконуваного файлу.

```bash
# Повна перевірка перед передачею роботи
npm run check --prefix mcp

# Тести без браузера
node --test "tests/*.test.*js"

# Усі браузерні тести або один файл
npm test --prefix mcp
node --test mcp/tests/electrical.test.mjs

# Один сценарій за назвою
node --test --test-name-pattern="length of a cable" mcp/tests/electrical.test.mjs
```

Для вибіркового запуску звірте назву в рядку `ok`. Якщо фільтр не знайшов жодного сценарію, Node.js може показати успішне завершення файлу без виконання потрібного тесту.

Обидва набори використовують `node:test` та `node:assert/strict`. Браузерні тести через [harness.mjs](../mcp/tests/harness.mjs) запускають справжній редактор у Chromium за допомогою Playwright. Для кожного файлу створюються окремий сервер, тимчасові дані й браузер, тож файли можуть виконуватися паралельно.

## Перевірка перед злиттям

Тести виконують лише локально (рішення власника, 27.12.2026). [Workflow GitHub Actions](../.github/workflows/test.yml) запускається тільки вручну й не перевіряє pull request.

1. Закомітьте зміни й додайте до гілки свіжий `main`: `git fetch origin && git merge origin/main`.
2. Переконайтеся, що `git status --short` нічого не виводить. Виконайте `npm run check --prefix mcp`. Не зливайте, якщо хоч один тест не пройшов.
3. Опублікуйте цей коміт. В описі PR вкажіть кількість пройдених тестів і SHA з `git rev-parse --short HEAD`.
4. Після нового коміту в гілці або змін у `main` повторіть перевірку.

## Куди додати тест

Виберіть наявний файл за зміною. Нові файли називайте `назва.test.mjs`. У `tests/` також підтримується `.test.cjs` для CommonJS. У таблиці назви файлів ведуть до вихідного коду.

| Що змінено | Без браузера · `tests/` | У редакторі · `mcp/tests/` |
| --- | --- | --- |
| Імпорт 22.5 | [migration.test.cjs](../tests/migration.test.cjs) | [editor.test.mjs](../mcp/tests/editor.test.mjs) |
| API, конфлікти вкладок, історія, резервні копії | [server.test.mjs](../tests/server.test.mjs), [backups.test.mjs](../tests/backups.test.mjs) | — |
| Команди MCP, вкладки, імпорт і експорт | — | [editor.test.mjs](../mcp/tests/editor.test.mjs) |
| Помилки агентів, пошук у каталозі | [agent-search.test.mjs](../tests/agent-search.test.mjs) | [agent-safety.test.mjs](../mcp/tests/agent-safety.test.mjs), [agent-records.test.mjs](../mcp/tests/agent-records.test.mjs), [agent-limits.test.mjs](../mcp/tests/agent-limits.test.mjs), [agent-walls.test.mjs](../mcp/tests/agent-walls.test.mjs), [agent-new-walls.test.mjs](../mcp/tests/agent-new-walls.test.mjs), [agent-wall-cases.test.mjs](../mcp/tests/agent-wall-cases.test.mjs), [agent-corners.test.mjs](../mcp/tests/agent-corners.test.mjs), [agent-places.test.mjs](../mcp/tests/agent-places.test.mjs) |
| Вироби, траси, готові документи й відомість за кімнатами для агентів | — | [agent-tools.test.mjs](../mcp/tests/agent-tools.test.mjs) |
| Уся проводка одним кроком і попередній перегляд | — | [draw-wiring.test.mjs](../mcp/tests/draw-wiring.test.mjs) |
| Шляхи кабелів: схеми, підлога чи стеля, коробки, світло, обхід ванної та стояків | [cable-routes.test.mjs](../tests/cable-routes.test.mjs), на вигаданих квартирах [cable-routes-random.test.mjs](../tests/cable-routes-random.test.mjs) | [draw-routes.test.mjs](../mcp/tests/draw-routes.test.mjs) |
| Групи світла, клавіші, кабелі й підсумки | — | [electrical.test.mjs](../mcp/tests/electrical.test.mjs) |
| Стеля чи підлога для щита й лінії, метри кабелю, запас у щиті | [cable-geometry.test.mjs](../tests/cable-geometry.test.mjs) | [cable-way.test.mjs](../mcp/tests/cable-way.test.mjs) |
| Висоти, стяжка, зміна стелі та прорізи | — | [mounting-heights.test.mjs](../mcp/tests/mounting-heights.test.mjs) |
| Коробки, приєднання кабелів і креслення мишею | — | [junction-boxes.test.mjs](../mcp/tests/junction-boxes.test.mjs) |
| Щити, апарати, лінії та кабелі | [boards.test.mjs](../tests/boards.test.mjs), місце захисту на вигаданих щитах [boards-random.test.mjs](../tests/boards-random.test.mjs) | [boards.test.mjs](../mcp/tests/boards.test.mjs) |
| Перевірка щита за нормами | [board-checks.test.mjs](../tests/board-checks.test.mjs) | [board-checks.test.mjs](../mcp/tests/board-checks.test.mjs) |
| Розрахунок ліній | [circuit-calc.test.mjs](../tests/circuit-calc.test.mjs), суми по фазах на вигаданих щитах [circuit-calc-random.test.mjs](../tests/circuit-calc-random.test.mjs) | [circuit-calc.test.mjs](../mcp/tests/circuit-calc.test.mjs) |
| База норм, перевірка файлу `.plan`, Jev | [norms.test.mjs](../tests/norms.test.mjs) | [norms.test.mjs](../mcp/tests/norms.test.mjs) |
| Схема та DIN-рейка | [board-diagram.test.mjs](../tests/board-diagram.test.mjs) | [board-diagram.test.mjs](../mcp/tests/board-diagram.test.mjs) |
| Наліпки та бланк вимірювань | [board-labels.test.mjs](../tests/board-labels.test.mjs), [board-protocol.test.mjs](../tests/board-protocol.test.mjs) | [board-diagram.test.mjs](../mcp/tests/board-diagram.test.mjs) |
| Специфікація щита та з’єднувачі | [board-parts.test.mjs](../tests/board-parts.test.mjs) | [board-parts.test.mjs](../mcp/tests/board-parts.test.mjs) |
| Українські назви та друк плану в PDF | [print-language.test.mjs](../tests/print-language.test.mjs) | [plan-print.test.mjs](../mcp/tests/plan-print.test.mjs) |
| Розгортки стін | — | [wall-elevations.test.mjs](../mcp/tests/wall-elevations.test.mjs) |
| Скасування, повтор дій і помилки друку | — | [keep-data.test.mjs](../mcp/tests/keep-data.test.mjs) |
| Оздоблення, зони та демонтаж | — | [finishes.test.mjs](../mcp/tests/finishes.test.mjs) |
| Каталог оздоблення, ліній і прорізів | — | [catalog-finishes.test.mjs](../mcp/tests/catalog-finishes.test.mjs), [catalog-lines.test.mjs](../mcp/tests/catalog-lines.test.mjs), [catalog-openings.test.mjs](../mcp/tests/catalog-openings.test.mjs) |

Для електрики обчисліть очікуване значення вручну за [правилами розрахунку](ELECTRICAL.md). Наприклад, у першому тесті `electrical.test.mjs` до довжини траси по підлозі додаються 1,20 м до щита, 0,30 м до розетки й два кінці по 0,15 м. Отже, очікувана різниця становить 1,80 м.

Тести норм замість Jev використовують задані відповіді й нічого не надсилають. Після зміни запитань Jev окремо запустіть [живу перевірку](NORMS.md#як-змінити-запитання).

Для кожного нового інструмента MCP додайте [прямий виклик і перевірку результату](MCP.md) у браузерному тесті. Для змін у збереженні перевірте, що відхилений запит залишає попередній план на диску.

## Ручна перевірка редактора

Після змін у `index.html`, CSS, модулях або ядрі перевірте вигляд і поведінку сторінки.

1. Запустіть ізольований сервер. Задайте обидві змінні, щоб тест не записав дані в проєкт власника.

   ```bash
   RPLANNER_PORT=0 RPLANNER_STATE_DIR="$(mktemp -d)" node tools/server.mjs
   ```

2. Відкрийте надруковану адресу в браузері. За потреби перевірте шлях `repoDir` за адресою `/api/health` цього сервера.
3. Імпортуйте приклад із [PLANS/](../PLANS/), перейдіть на змінений аркуш і відтворіть сценарій. Перегляньте результат та перевірте консоль на помилки.
4. Приклад містить стіни без електрики. Для перевірки світла й кабелів додайте світильник, вимикач і трасу, задайте клавішу та колір. Збережіть через Ctrl+S, дочекайтеся «Сохранено локально» й оновіть сторінку. Звірте прив’язки, клавіші, кольори й підсумок довжин.
5. Зупиніть тестовий сервер через Ctrl+C. В описі PR вкажіть, які тести й ручні сценарії пройшли та що залишилося неперевіреним.
