# Керування Електропланом

## MCP

Сервер: `node tools/mcp.mjs` (STDIO, stdout зарезервований для протоколу). Порт локального редактора за замовчуванням — 4319. Ідентичність робочої папки перевіряється перед підключенням.

| Інструмент | Дія |
| --- | --- |
| `rplanner_get_project` | Документ, revision, canUndo/canRedo. Фото й підкладки за замовчуванням пропущено (`photoCount`, `imageOmitted`, `mediaOmitted: true`); `includeMedia: true` повертає їх повністю |
| `rplanner_get_catalog` | Типи обладнання, колекції, статуси, позначення жил, одиниці |
| `rplanner_apply_commands` | Атомарний пакет змін з expectedRevision. Повертає ревізію, ID доданих/змінених/видалених елементів і кількість елементів, а не документ |
| `rplanner_history` | Спільне undo/redo з expectedRevision; повертає ревізію та кількість елементів |
| `rplanner_import_project` | Заміна документа з перевіркою та можливістю undo. Документ, прочитаний без фото, не приймається |
| `rplanner_validate` | Структура, непідключені пристрої, непризначені кола |
| `rplanner_get_view` | SVG з того самого рендерера, що в редакторі, як ресурс `rplanner://view/{floorId}/{mode}` |
| `rplanner_capture_view` | PNG відкритого у headless Chromium редактора без створення файла |

Ресурси: `rplanner://guide` — опис полів і приклади; `rplanner://project` — точний актуальний стан разом із фото (може займати мегабайти); шаблон `rplanner://view/{floorId}/{mode}` — SVG поверху, `mode` = `plan` або `wiring`.

Інструменти мають назви для інтерфейсу клієнта, підказки `readOnlyHint`/`destructiveHint` і JSON-схеми входу та виходу (`structuredContent` дублює текстовий JSON). Аргументи перевіряються за схемою до виконання: помилка повертається як результат з `isError` і поясненням, що саме не так. Сервер також передає клієнту короткі інструкції щодо порядку роботи.

Перший виклик сам запускає локальний сервер у фоні (на Windows — без вікна консолі). Якщо фоновий сервер, запущений раніше через MCP, виконує старішу версію коду (після оновлення репозиторію), MCP коректно зупиняє його й запускає новий; документ зберігається, історія undo очищується. Сервер, запущений вручну (`npm start`), MCP не зупиняє, а просить перезапустити його.

## HTTP: той самий інтерфейс без MCP

На `http://127.0.0.1:4319`:

| Метод / шлях | Тіло або результат |
| --- | --- |
| `GET /api/health` | app, version, workspaceId, codeVersion (відбиток серверного коду), launchedBy (`mcp` або `manual`) |
| `GET /api/state` | project, revision, canUndo, canRedo |
| `GET /api/catalog` | Каталог |
| `POST /api/commands` | `{expectedRevision, commands}` |
| `POST /api/import` | `{expectedRevision, project}` |
| `POST /api/history` | `{expectedRevision, action: "undo" або "redo"}` |
| `GET /api/diagnostics` | Структурні зауваження |
| `GET /api/view?floorId=floor-1&mode=plan` | SVG; mode — `plan` або `wiring` (інше — 400); заголовок `X-RPlanner-Floor` містить ID поверху |
| `GET /api/events` | SSE з новою ревізією; перечитайте `/api/state` |
| `POST /api/shutdown` | `{workspaceId}`; лише для сервера, запущеного через MCP (інакше 403). Використовується MCP для перезапуску застарілого фонового сервера |

POST потребує `Content-Type: application/json`. Сервер відхиляє сторонній Origin/Host і не надає доступу до довільних файлів чи виконання коду. Без автентифікації він призначений лише для довірених процесів того самого локального користувача; до мережі не прив'язується.

Приклад транзакції (припускає наявність `floor-1` та ревізію 0):

```json
{
  "expectedRevision": 0,
  "commands": [
    {"op":"add","collection":"devices","value":{"id":"outlet-desk","floorId":"floor-1","type":"socket","name":"Розетка біля столу","x":2500,"y":1000}},
    {"op":"add","collection":"devices","value":{"id":"box-desk","floorId":"floor-1","type":"junction","name":"Коробка","x":2500,"y":500}},
    {"op":"add","collection":"cables","value":{"id":"wire-desk","name":"Кабель до столу","from":"box-desk","to":"outlet-desk","circuitId":null}}
  ]
}
```

`add.value.id` можна не задавати — буде UUID. Для передбачуваних зв'язків у пакеті краще задати ID явно. `update` приймає `id` та лише змінені поля у `value`. `remove` приймає `id`. `project.update` змінює назву проєкту.

Відсутня або некоректна ревізія (не ціле число ≥ 0) — HTTP 400 / MCP isError з поясненням. Конфлікт ревізії — HTTP 409 / MCP isError. Перечитайте стан і погодьте зміни з новою версією; автоматично підмінювати expectedRevision і повторювати старий пакет не можна. Невалідний пакет не змінює ні документ, ні ревізію.

## Формат документа

`schemaVersion: 1`, `units: "mm"`, `id`, `name`, масиви `floors`, `walls`, `devices`, `circuits`, `cables`.

- Поверх: `id, name, width, height, background` (null або `{dataUrl, opacity}`).
- Стіна: `id, name, floorId, x1, y1, x2, y2, thickness, status, notes, photos`.
- Пристрій: `id, name, floorId, type, x, y, rotation, status, notes, photos`.
- Коло: `id, name, phase, breakerAmps, notes`.
- Кабель: `id, name, from, to, circuitId, cores, section, conductors, route, status, notes, photos`.

Позиції мають бути в межах поверху. Кінці кабелю — різні наявні пристрої одного поверху; `route` — проміжні точки `{x,y}`. `conductors` містить унікальні L1/L2/L3/N/PE, не більше ніж cores. Це позначення документації, не модель клемних з'єднань. Статус checked — введена користувачем позначка, а не результат перевірки програми.

## Інтерфейс автоматизації браузера

Після завантаження доступний `window.rplanner`: `getState()`, `apply(commands, expectedRevision)`, `history(action, expectedRevision)`, `importProject(project, expectedRevision)`, `exportSVG()`, `setView({floorId, mode})`, `catalog()`, `validate()`.

MCP керує документом, а його знімок відкриває окреме вікно headless-браузера з тим самим документом. Поточний вибір елемента, масштаб і вкладка користувача — стан конкретного вікна; вони не синхронізуються. Для перевірки саме поточного вікна використовуйте браузерну автоматизацію та `window.rplanner`.
