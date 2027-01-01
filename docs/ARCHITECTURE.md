# Архітектура RemPlanner v2

[Правила роботи](../AGENTS.md) · [Електрика](ELECTRICAL.md) · [Тести](TESTING.md) · [MCP](MCP.md)

Локальний сервер віддає файли без збірки й зберігає план на диску. [index.html](../index.html) завантажує ресурси від кореня домену (`/files/…`). На GitHub Pages у підкаталозі `/rplanner.github.io/` такі шляхи не працюють. Для розробки запускайте окремий екземпляр за [інструкцією](TESTING.md).

[STRUCTURE.md](STRUCTURE.md) з upstream допомагає знайти DOM-елементи, аркуші та поля виробів. У форку є README, локальний сервер і зміни в ядрі, яких цей документ не описує.

## Карта модулів

Браузерні модулі форку лежать у [files/js/v2/](../files/js/v2/). Щоб знайти відповідний тест, відкрийте [таблицю перевірок](TESTING.md).

| Задача | Модуль |
| --- | --- |
| Номери, клавіші, кольори й мітки груп світла | [lighting-controls.js](../files/js/v2/lighting-controls.js) |
| Суми кабелів, підйоми в шлейфах, фільтри й вибір аркуша на телефоні | [wiring-layers.js](../files/js/v2/wiring-layers.js) |
| Висоти приміщення та виробів, стяжка, опуск або підйом кабелю, межі прорізів | [mounting-heights.js](../files/js/v2/mounting-heights.js) |
| Щити, живлення апаратів, лінії, кабелі ліній, модулі та CSV | [boards.js](../files/js/v2/boards.js) |
| Довжина силових кабелів: стеля чи підлога, підйоми, запас на виробах і в щиті | [cable-geometry.js](../files/js/v2/cable-geometry.js) |
| Перевірки щита за ДБН і ПУЕ | [board-checks.js](../files/js/v2/board-checks.js) |
| Струм, втрата напруги, коротке замикання й потужність вводу | [circuit-calc.js](../files/js/v2/circuit-calc.js) |
| Однолінійна схема, DIN-рейка, символи й поділ на аркуші | [board-diagram.js](../files/js/v2/board-diagram.js) |
| Наліпки 1:1, перелік ліній на дверцята та бирки кабелів | [board-labels.js](../files/js/v2/board-labels.js) |
| Бланк вимірювань | [board-protocol.js](../files/js/v2/board-protocol.js) |
| Специфікація щита, артикули Hager, шини, заглушки та WAGO | [board-parts.js](../files/js/v2/board-parts.js) |
| Вікно «Щиты», PDF щита й пункт «Линия» в меню кабелю | [boards-ui.js](../files/js/v2/boards-ui.js) |
| Друк аркуша з екрана та всього плану в PDF | [plan-print.js](../files/js/v2/plan-print.js) |
| Розгортки стін, розміри від лівого кута й розподільчі коробки | [wall-elevations.js](../files/js/v2/wall-elevations.js) |
| Українські назви для друку й словник кімнат | [print-language.js](../files/js/v2/print-language.js) |
| Автозбереження, Ctrl+S та індикатор стану | [local-project.js](../files/js/v2/local-project.js) |
| Перетворення планів 22.5 на `v: 3` | [legacy-plan.js](../files/js/v2/legacy-plan.js) |
| Пошук шляхів кабелів: смуги вздовж стін, отвори, двері, порядок шлейфу, місця коробок. Чи лежить кабель у стіні, для довжин і перевірок | [cable-routes.js](../files/js/v2/cable-routes.js) |
| Реєстр команд і виконання дій у вкладці | [agent-commands.js](../files/js/v2/agent-commands.js) |
| Пошук у каталозі та схожі назви для агентів | [agent-search.js](../files/js/v2/agent-search.js) |
| Кнопка «Агент», ревізії, транзакції та відкат | [agent-bridge.js](../files/js/v2/agent-bridge.js) |

Пошук у нормах і перевірка збереженого плану без браузера лежать у [tools/norms/](../tools/norms/). Вони виконують `boards.js`, `cable-routes.js`, `board-checks.js` і каталог редактора в окремому контексті Node.js. Якщо ці модулі почнуть читати нову глобальну змінну ядра, додайте її в [saved-plan.mjs](../tools/norms/saved-plan.mjs). Подробиці є в [довідці з норм](NORMS.md).

Панелі та інструменти розмічено в [index.html](../index.html), стилі форку зібрано в [planner_ui.css](../files/css/planner_ui.css). Комплектацію, моделі й кольори розеток шукайте в [equipment.js](../files/js/equipment.js) і [fixture_options.js](../files/js/fixture_options.js). Серверні файли описано нижче та в [довідці MCP](MCP.md).

## Завантаження і ядро

`index.html` підключає модулі форку як звичайні скрипти перед [ядром редактора](../files/js/v2/app/app.3.0___82___1723808709.min.js). Зберігайте порядок залежностей. Наприклад, `board-parts.js` читає `boards`, `boardChecks`, `boardDiagram` і `printLanguage` вже під час завантаження. До `project`, `plan`, `CABLES`, `ITEMS` та `cabling` звертайтеся лише у функціях, які виконуються після завантаження ядра.

`legacy-plan.js`, `boards.js`, `cable-geometry.js`, модулі `board-*.js`, `print-language.js`, `agent-search.js` і `agent-commands.js` також працюють у Node.js через `module.exports`. Залиште їх сумісними із CommonJS. Не додавайте до них `import` або `export`, а в корінь репозиторію — `package.json` із `"type": "module"`.

Щоб знайти лінію кабелю за коробкою, `boards.owners()` обходить усі кабелі. Тому роботу, яка питає про багато кабелів підряд, загортайте в `cableGeometry.inOnePass()`: обхід буде один. У ядрі так зроблено в `CablesSocket.draw()` і `update_length()`. Усередині не можна змінювати кабелі, коробки чи лінії.

Попри суфікс `.min.js`, ядро можна редагувати точково. Шукайте `class Cable`, `class Cabling`, `class CablesSocket`, `project.copy`, `project.restore` або `project.save`. Окремі рядки дуже довгі, тому обмежуйте вивід.

```bash
grep -n 'project.restore = ' files/js/v2/app/app.3.0*.min.js | cut -c1-200
git diff upstream/v2 HEAD -- files/js/v2/app/
```

## Модель плану

У форматі `v: 3` колекції `walls`, `items`, `rooms2`, `cables` та `cables_socket` — об’єкти з ключами за `id`. У версії 22.5 вони були масивами.

- `cables` зберігає групи світла. Поле `control_number` задає номер, `control_keys` зіставляє ID вимикача з клавішею, `color_custom` зберігає колір. Додавайте нове поле і в читання, і в серіалізацію `Cable`, щоб воно пережило збереження та скасування дії.
- `cables_socket` зберігає траси аркуша `cables` («Электропроводка»). Розгалужена траса рахується як один кабель. Підсумок охоплює й приховані фільтром кабелі.
- `boards` містить щити з апаратами й лініями. Поле відсутнє у проєкті без щитів. Лінія живиться від апарата й може об’єднувати кілька кабелів із `cables_socket`.

Для аркушів у таблиці назви в DOM і в моделі різняться. Решта збігаються.

| DOM (`data-plan`) | Модель і глобальна `plan` |
| --- | --- |
| `init` | `a` |
| `break_walls` | `b` |
| `create_walls` | `c` |
| `waterplan` | `water` |
| `shtukaturka` | `plaster` |
| `styazhka` | `floor_cap` |

## Збереження та захист даних

[tools/server.mjs](../tools/server.mjs) слухає лише `127.0.0.1`. Зберігайте перевірки `Host`, `Origin` і [доступу до вкладки](MCP.md). Для змін у цьому коді додайте перевірки в [server.test.mjs](../tests/server.test.mjs).

`POST /setup/api/planner/save` приймає план `v: 3` з об’єктами `walls`, `items`, `rooms2` і поточним `save_id`. Застаріла вкладка або одночасне збереження отримує `409`, старий формат плану — `422`. Сервер записує новий стан через тимчасовий файл.

Перед імпортом або створенням проєкту сервер кладе попередню непорожню версію в `history/`. За звичайного збереження [tools/backups.mjs](../tools/backups.mjs) створює копію в `backups/` не частіше ніж раз на 10 хвилин. Обидві теки містяться в каталозі даних сервера.

## Оновлення з upstream

Виконуйте злиття в окремій робочій копії від `origin/main`. Перевірте `git remote -v`. Якщо `upstream` відсутній, один раз виконайте `git remote add upstream https://github.com/rplanner/rplanner.github.io.git`. Беріть саме `v2`, бо `main` в upstream містить версію 22.5.

```bash
git fetch upstream v2
git log --oneline HEAD..upstream/v2
```

Якщо список порожній, оновлень немає. Інакше перегляньте локальні зміни ядра від спільного предка за допомогою `git diff upstream/v2...HEAD -- files/js/v2/app/` і виконайте `git merge upstream/v2`.

Крім ядра, форк змінив три файли upstream. Після злиття перевірте, що ці правки збереглися.

- `index.html` підключає модулі форку, містить його панелі й викликає `planPrint.sheet()` для друку аркуша.
- `files/css/planner_ui.css` містить стилі форку.
- `files/js/equipment.js` відкриває `window.downloadCsv` для `boards-ui.js`.

Якщо upstream замінив файл ядра, перенесіть виклики `lightingControls`, `wiringLayers`, `mountingHeights`, `cableGeometry`, `boards`, `boardsUi`, `localProject`, `wallElevations` та `upgradePlannerPlan`. Перенесіть і дві правки читання плану: у `project.restore` аркуші `init` і `break_walls` спершу малюють аркуш нових стін, бо лише там ядро будує кімнати, а `project.load("local")` разом з аркушем кроку ставить його групу `plans`. Без них план після скасування чи відкриття міняється з першим автозбереженням. Звірте зі змінами у diff, перевірте шлях до нового файлу в `index.html` і виконайте [повну перевірку](TESTING.md).
