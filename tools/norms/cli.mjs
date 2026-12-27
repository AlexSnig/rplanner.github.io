#!/usr/bin/env node
// Search in the norms and a check of a saved plan. Only "ask" and "--jev" use the network. See docs/NORMS.md.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { checkSituation, checkTexts, drawnRemarks, planRequests } from './checker.mjs';
import { loadNorms } from './index-search.mjs';
import { openPlan } from './saved-plan.mjs';
import { typesafeClient } from './typesafe-client.mjs';

const HELP = `Нормы для электрики: ДБН В.2.5-23:2025, ПУЕ:2026, ДБН В.2.2-15:2019, НАПБ А.01.001-2014

  node tools/norms/cli.mjs search <слова или номер пункта>
  node tools/norms/cli.mjs check-plan <файл .plan или remplanner-state.json>

Отправляют текст в api.typesafe.ai, нужен TYPESAFE_API_KEY:

  node tools/norms/cli.mjs check-plan <файл> --jev
      названия комнат и линий, заметки к аппаратам и комментарии к предметам на линиях и в комнатах
  node tools/norms/cli.mjs ask <описание решения>

  --dry-run   вместе с --jev: показать, что будет отправлено, и ничего не отправлять
  --json      вывод для программ
`;
const LEVELS = { must: 'ОБЯЗАТЕЛЬНО', advice: 'РЕКОМЕНДАЦИЯ', unknown: 'УТОЧНИТЕ' };
const STATUS = {
  conflict: 'Описание противоречит нормам.', review: 'Нужна ручная проверка.',
  no_conflict_seen: 'Противоречий не видно. Это не подтверждение соответствия.', no_clauses: 'В базе нет пункта об этом случае.',
};

const print = (...lines) => console.log(lines.join('\n'));
const source = ({ title, clause, pdf_page, verbatim }) => `${title}, п. ${clause} (стр. ${pdf_page} PDF)${verbatim ? '' : ' — не дословно, сверьте с PDF'}`;
const spent = ({ model, tokens, dollars }) => `${model}, ${tokens} токенов, до $${dollars.toFixed(4)}`;
const printRemarks = (remarks, boards) => print(...remarks.length ? remarks.map(({ level, clause, board, text, p }) => {
  const place = [boards.get(board), clause].filter(Boolean).join('; ');
  return `  ${LEVELS[level]}${place && ` (${place})`}: ${text}${p === undefined ? '' : ` [${p.toFixed(2)}]`}`;
}) : ['  Замечаний нет.']);

async function main() {
  const { values: { json, jev, help, ...values }, positionals: [command, ...rest] } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, jev: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  const text = rest.join(' ').trim(), isDry = values['dry-run'];
  if (help || !command) return print(HELP);
  if (!['search', 'ask', 'check-plan'].includes(command) || !text) throw new Error(`Нужны команда и её аргумент.\n\n${HELP}`);
  if ((jev || isDry) && command !== 'check-plan') throw new Error('--jev и --dry-run есть только у check-plan. Команда ask отправляет описание всегда.');
  if (isDry && !jev) throw new Error('--dry-run показывает, что отправит --jev. Укажите оба.');

  if (command === 'search') {
    const found = loadNorms().search(text);
    if (json) return print(JSON.stringify(found, null, 2));
    return print(...found.length ? found.map(({ clause }) => `${source(clause)}\n  ${clause.text}\n`) : ['Ничего не найдено.']);
  }

  if (command === 'ask') {
    const result = await checkSituation(text, loadNorms(), typesafeClient());
    if (json) return print(JSON.stringify(result, null, 2));
    print(STATUS[result.status], ...(result.model ? [spent(result)] : []));
    for (const [title, list] of [['Противоречит', result.conflicts], ['Проверьте вручную', result.review], ['Применимо, противоречий не видно', result.applicable]]) {
      if (list.length) print('', `${title}:`, ...list.map(clause => `  ${source(clause)} [${clause.conflict.toFixed(2)}]\n    ${clause.text}`));
    }
    return;
  }

  const plan = openPlan(JSON.parse(readFileSync(text, 'utf8'))), requests = planRequests(plan);
  if (isDry) return print(JSON.stringify(requests.map(({ state, questions }) => ({ state, questions })), null, 2));
  const drawn = drawnRemarks(plan);
  if (!json) {
    print(`Помещений: ${plan.rooms.length}, линий: ${plan.lines.length}.`, '', 'По чертежу, без сети:');
    printRemarks(drawn, plan.boards);
  }
  // What was found without the network is shown even if the service fails.
  let texts, error;
  if (jev) await checkTexts(plan, typesafeClient()).then(result => { texts = result; }, reason => { error = reason.message; });
  if (json) print(JSON.stringify({ rooms: plan.rooms, lines: plan.lines, drawn, texts, error }, null, 2));
  else if (texts) {
    print('', requests.length ? `По названиям и комментариям (${spent(texts)}):` : 'На плане нет текстов для проверки.');
    if (requests.length) printRemarks(texts.remarks, plan.boards);
  } else if (error) print('', 'Названия и комментарии НЕ проверены.');
  else print('', 'Названия и комментарии не проверялись. Для этого есть --jev, он отправляет их в TypeSafe.');
  if (error) throw new Error(error);
}

// process.exit() would cut a long output into a pipe.
main().catch(error => { console.error(error.message); process.exitCode = 1; });
