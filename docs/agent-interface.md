# Керування Електропланом

## MCP

Сервер: `node tools/mcp.mjs` (STDIO, stdout зарезервований для протоколу). Порт локального редактора за замовчуванням — 4319. Ідентичність робочої папки перевіряється перед підключенням.

| Інструмент | Дія |
| --- | --- |
| `rplanner_get_project` | Повний документ, revision, canUndo/canRedo |
| `rplanner_get_catalog` | Типи обладнання, колекції, одиниці |
| `rplanner_apply_commands` | Атомарний пакет змін з expectedRevision |
| `rplanner_history` | Спільне undo/redo з expectedRevision |
| `rplanner_import_project` | Заміна документа з перевіркою та можливістю undo |
| `rplanner_validate` | Структура, непідключені пристрої, непризначені кола |
| `rplanner_get_view` | SVG з того самого рендерера, що в редакторі |
| `rplanner_capture_view` | PNG відкритого у headless Chromium редактора без створення файла |

Ресурси: `rplanner://guide` — опис полів і приклади; `rplanner://project` — актуальний документ. Фото потрапляють у документ як data URLs, тому повний стан великих документів може бути об'ємним.

## HTTP: той самий інтерфейс без MCP

На `http://127.0.0.1:4319`:

| Метод / шлях | Тіло або результат |
| --- | --- |
| `GET /api/health` | app, version, workspaceId |
| `GET /api/state` | project, revision, canUndo, canRedo |
| `GET /api/catalog` | Каталог |
| `POST /api/commands` | `{expectedRevision, commands}` |
| `POST /api/import` | `{expectedRevision, project}` |
| `POST /api/history` | `{expectedRevision, action: "undo" або "redo"}` |
| `GET /api/diagnostics` | Структурні зауваження |
| `GET /api/view?floorId=floor-1&mode=plan` | SVG; mode може бути wiring |
| `GET /api/events` | SSE з новою ревізією; перечитайте `/api/state` |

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

Конфлікт ревізії — HTTP 409 / MCP isError. Перечитайте стан і погодьте зміни з новою версією; автоматично підмінювати expectedRevision і повторювати старий пакет не можна. Невалідний пакет не змінює ні документ, ні ревізію.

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
