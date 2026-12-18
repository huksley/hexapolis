import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MONTHS, HUD_TOOLS, toolGroups, groupOfTool, keyForTool, keyForIndex,
  formatMoney, formatSigned, formatPercent, formatDate, terrainLabel, zoneLabel,
  formatSupply, describeTile, readStats, readReport, budgetLines, budgetRowClass, loanRowLabel, loanOffer,
  problemRows, problemText,
  DATA_VIEWS, dataViews, viewForOverlay, activeViewName,
  COACH_KEY, COACH_STEPS, shouldShowCoach, formatKeyRange, coachStepText,
  phoneLayout, phoneLabel, PHONE_BREAKPOINT,
} from '../src/ui/hud.js';
import { OVERLAYS, OVERLAY_COLORS } from '../src/render/scene.js';
import { TOOLS, BUILDINGS, ZONE, TILE, MAP_W, MAP_H, ERAS, TICKS_PER_DAY } from '../src/sim/core.js';
import { Game } from '../src/sim/game.js';
import * as cityMod from '../src/sim/city.js';
import { DEFAULT_SETTINGS, loadSettings, SETTINGS_KEY } from '../src/ui/settings.js';
import { MANAGERS, MANAGER_IDS, managerSpec } from '../src/sim/core.js';
import {
  MANAGER_MONTHS, MANAGER_BUSY_DAYS, managerMood, managerButtonTitle, managerRows, managerTerms,
  managerSince, dayToDate, cityDay, managerAppointResult, managerDismissResult,
  managerNoteText, dropOldManagerNotes, managerRowLabel, managerOf,
} from '../src/ui/managers-panel.js';

test('formatMoney uses $, thousands separators and a red-worthy minus sign', () => {
  assert.equal(formatMoney(0), '$0');
  assert.equal(formatMoney(20000), '$20,000');
  assert.equal(formatMoney(1234567), '$1,234,567');
  assert.equal(formatMoney(-4500), '-$4,500');
  assert.equal(formatMoney(1234.6), '$1,235');
  assert.equal(formatMoney(500, { sign: true }), '+$500');
  assert.equal(formatMoney(-500, { sign: true }), '-$500');
  assert.equal(formatMoney(undefined), '$0');
});

test('formatSigned and formatPercent', () => {
  assert.equal(formatSigned(12), '+12');
  assert.equal(formatSigned(-12), '-12');
  assert.equal(formatSigned(0), '0');
  assert.equal(formatSigned(12345), '+12,345');
  assert.equal(formatPercent(62), '62%');
  assert.equal(formatPercent(61.25), '61.3%');
  assert.equal(formatPercent(0), '0%');
});

test('formatDate prints "Month Year" and wraps the month index', () => {
  assert.equal(formatDate(0, 1), 'January 1');
  assert.equal(formatDate(11, 3), 'December 3');
  assert.equal(formatDate(12, 2), 'January 2');
  assert.equal(formatDate(-1, 2), 'December 2');
  assert.equal(formatDate(5.9, 4), 'June 4');
  assert.equal(MONTHS.length, 12);
  assert.ok(MONTHS.every((m, i) => formatDate(i, 1).startsWith(m)));
});

test('terrainLabel and zoneLabel', () => {
  assert.equal(terrainLabel('grass'), 'Grass');
  assert.equal(terrainLabel(TILE.WATER), 'Water');
  assert.equal(terrainLabel(''), 'Unknown');
  assert.equal(zoneLabel(0), 'Unzoned');
  assert.equal(zoneLabel(1), 'Residential');
  assert.equal(zoneLabel(2), 'Commercial');
  assert.equal(zoneLabel(3), 'Industrial');
  assert.equal(zoneLabel(ZONE.INDUSTRIAL), 'Industrial');
  assert.equal(zoneLabel(9), 'Unzoned');
});

test('formatSupply is "demand / supply"', () => {
  assert.equal(formatSupply(52, 120), '52 / 120');
  assert.equal(formatSupply(1200, 24000), '1,200 / 24,000');
  assert.equal(formatSupply(0, 0), '0 / 0');
});

test('readStats defaults missing fields and keeps happiness 0 meaningful', () => {
  assert.deepEqual(readStats(null), {
    funds: 0, population: 0, jobs: 0, happiness: 0,
    powerSupply: 0, powerDemand: 0, waterSupply: 0, waterDemand: 0,
    month: 0, year: 1,
  });
  const s = readStats({
    funds: -10, population: 25, jobs: 7, happiness: 0,
    power: { supply: 120, demand: 52 }, waterSupply: { supply: 30, demand: 44 },
    month: 5, year: 2,
  });
  assert.equal(s.happiness, 0);
  assert.equal(s.powerDemand, 52);
  assert.equal(s.powerSupply, 120);
  assert.equal(s.waterDemand, 44);
  assert.equal(s.funds, -10);
  assert.equal(s.year, 2);
});

test('readReport normalizes income/expenses/net', () => {
  assert.deepEqual(readReport({ income: 1000, expenses: 400, net: 600 }), { income: 1000, expenses: 400, net: 600, lines: null });
  assert.equal(readReport({ income: 1000, expenses: 1250 }).net, -250);
  assert.deepEqual(readReport(undefined), { income: 0, expenses: 0, net: 0, lines: null });
  const lines = [{ name: 'taxes', amount: 5 }];
  assert.deepEqual(readReport({ income: 5, expenses: 0, lines }).lines, lines);
  // Tolerates alternative field names the sim might use.
  assert.equal(readReport({ revenue: 900, costs: 300 }).net, 600);
  assert.equal(readReport({ income: 900, expenses: -300 }).expenses, 300);
  assert.equal(readReport({ income: 900, expenses: 300, balance: 123 }).net, 123);
});

function fakeCity() {
  const N = MAP_W * MAP_H;
  return {
    terrain: new Array(N).fill(TILE.GRASS),
    zone: new Uint8Array(N),
    road: new Uint8Array(N),
    water: new Uint8Array(N),
    buildings: [
      { id: 1, type: 'coal', x: 4, y: 4, w: 2, h: 2, density: 1, powered: true, watered: false },
      { id: 2, type: 'apartment', x: 10, y: 10, w: 2, h: 2, density: 2, powered: false, watered: true },
    ],
  };
}

test('describeTile reports terrain, zone, road and building stats', () => {
  const c = fakeCity();
  const i = (x, y) => y * MAP_W + x;
  c.terrain[i(3, 3)] = TILE.FOREST;
  c.zone[i(3, 3)] = 2;
  c.road[i(3, 3)] = 1;
  c.water[i(3, 3)] = 1;
  c.bridge = new Uint8Array(MAP_W * MAP_H);
  c.bridge[i(3, 3)] = 1;

  const bare = describeTile(c, { x: 3, y: 3 });
  assert.equal(bare.terrain, TILE.FOREST);
  assert.equal(bare.zone, 2);
  assert.equal(bare.road, true);
  assert.equal(bare.bridge, true, 'a road over water is a bridge');
  assert.equal(bare.water, true);
  assert.equal(bare.building, null);
  assert.equal(bare.name, null);

  const plant = describeTile(c, { x: 5, y: 5 }); // inside the 2x2 coal plant
  assert.equal(plant.building.type, 'coal');
  assert.equal(plant.name, 'Coal Plant');
  assert.equal(plant.power, BUILDINGS.coal.power);
  assert.equal(plant.jobs, BUILDINGS.coal.jobs);
  assert.equal(plant.population, 0);
  assert.equal(plant.upkeep, BUILDINGS.coal.upkeep);
  assert.equal(plant.powered, true);
  assert.equal(plant.watered, false);

  const home = describeTile(c, { x: 10, y: 11 });
  assert.equal(home.name, 'Apartment');
  assert.equal(home.population, BUILDINGS.apartment.population);
  assert.equal(home.power, BUILDINGS.apartment.power);
  assert.equal(home.powered, false);
  assert.equal(home.density, 2);

  assert.equal(describeTile(c, { x: 0, y: 0 }).terrain, TILE.GRASS);
  assert.equal(describeTile(c, { x: 0, y: 0 }).road, false);

  // Waterfront: the building's side toward the water, and a bare bank tile.
  c.terrain[i(12, 10)] = TILE.WATER; // east of the apartment's east column
  c.buildings[1].waterSide = 'e';
  const shore = describeTile(c, { x: 11, y: 10 });
  assert.equal(shore.waterSide, 'e');
  assert.equal(shore.waterfront, true);
  const bank = describeTile(c, { x: 12, y: 9 });
  assert.equal(bank.waterfront, true, 'water next to the tile');
  assert.equal(bank.waterSide, null);
  assert.equal(describeTile(c, { x: 15, y: 15 }).waterfront, false);
  assert.equal(describeTile(c, { x: 5, y: 5 }).waterSide, null, 'a record without the field');
});

test('describeTile reports the residents and jobs of the whole building, not of one tile', () => {
  const c = fakeCity();
  // A 2x2 house as the growth rules store it: four tile units.
  c.buildings.push({ id: 3, type: 'house', x: 20, y: 20, w: 2, h: 2, units: 4, density: 1, powered: true, watered: true });
  c.buildings.push({ id: 4, type: 'office', x: 24, y: 20, w: 2, h: 2, units: 4, density: 2, powered: true, watered: true });
  for (const [x, y] of [[20, 20], [21, 21]]) {
    const d = describeTile(c, { x, y });
    assert.equal(d.population, BUILDINGS.house.population * 4, 'every tile of the house shows its 32 residents');
    assert.equal(d.jobs, 0);
  }
  const office = describeTile(c, { x: 25, y: 21 });
  assert.equal(office.jobs, BUILDINGS.office.jobs * 4, 'the office shows all its jobs');
  assert.equal(office.population, 0);
  // A record without units (older saves) counts as one unit.
  const plain = describeTile(c, { x: 10, y: 11 });
  assert.equal(plain.population, BUILDINGS.apartment.population);
});

test('describeTile shows the era of a zone building and nothing for bare tiles', () => {
  const c = fakeCity();
  const home = c.buildings.find((b) => b.type === 'apartment');
  home.era = 2; // 1946
  const d = describeTile(c, { x: 10, y: 11 });
  assert.equal(d.era, 2);
  assert.equal(d.eraLabel, ERAS[2].label);
  // a record from an older save without an era reads as the first era
  delete home.era;
  assert.equal(describeTile(c, { x: 10, y: 11 }).eraLabel, ERAS[0].label);
  // the label always comes from the sim's eraLabel, whatever the record holds
  home.era = 99;
  assert.equal(describeTile(c, { x: 10, y: 11 }).eraLabel, cityMod.eraLabel(99));
});

test('describeTile rejects coordinates outside the map', () => {
  const c = fakeCity();
  assert.equal(describeTile(c, { x: -1, y: 0 }), null);
  assert.equal(describeTile(c, { x: 0, y: MAP_H }), null);
  assert.equal(describeTile(c, { x: MAP_W, y: 0 }), null);
  assert.equal(describeTile(c, { x: 1.5, y: 0 }), null);
  assert.equal(describeTile(c, { x: NaN, y: 0 }), null);
  assert.equal(describeTile(c, undefined), null);
});

test('toolbar helpers: groups, shortcuts and labels', () => {
  assert.equal(HUD_TOOLS.length, TOOLS.length);
  assert.deepEqual(HUD_TOOLS.map((t) => t.id), TOOLS.map((t) => t.id));
  const groups = toolGroups();
  const ids = groups.flatMap((g) => g.tools.map((t) => t.id));
  assert.deepEqual([...ids].sort(), TOOLS.map((t) => t.id).sort(), 'every tool appears exactly once');
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(groups.map((g) => g.id), ['edit', 'zone', 'transport', 'power', 'services', 'landmarks', 'waterfront', 'parks']);
  assert.deepEqual(groups.find((g) => g.id === 'zone').tools.map((t) => t.id), ['zone-residential', 'zone-commercial', 'zone-industrial']);
  assert.deepEqual(groups.find((g) => g.id === 'transport').tools.map((t) => t.id), ['road', 'pipe']);
  assert.deepEqual(groups.find((g) => g.id === 'power').tools.map((t) => t.id), ['place-coal', 'place-wind', 'place-solar', 'place-watertower']);
  assert.deepEqual(groups.find((g) => g.id === 'edit').tools.map((t) => t.id), ['inspect', 'bulldoze']);
  assert.deepEqual(groups.find((g) => g.id === 'services').tools.map((t) => t.id), ['place-fire', 'place-police', 'place-school', 'place-hospital']);
  assert.deepEqual(groups.find((g) => g.id === 'parks').tools.map((t) => t.id), ['place-park', 'place-plaza', 'place-tree']);
  assert.deepEqual(groups.find((g) => g.id === 'waterfront').tools.map((t) => t.id), ['place-promenade', 'place-pier']);
  assert.deepEqual(groups.find((g) => g.id === 'landmarks').tools.map((t) => t.id),
    ['place-transamerica', 'place-coit', 'place-ferry', 'place-paintedladies', 'place-palace', 'place-salesforce']);
  assert.equal(groupOfTool({ id: 'mystery' }), 'edit');

  // Shortcuts come from the catalog, so they stay put when tools are added.
  assert.equal(keyForTool('inspect'), '1');
  assert.equal(keyForTool('road'), '3');
  assert.equal(keyForTool('pipe'), '4');
  assert.equal(keyForTool('place-watertower'), 't');
  assert.equal(keyForTool('nope'), null);
  assert.equal(keyForIndex(2), '3');
  assert.equal(keyForIndex(-1), null);
  assert.equal(new Set(HUD_TOOLS.map((t) => t.key)).size, HUD_TOOLS.length, 'every tool has its own key');
  assert.ok(HUD_TOOLS.every((t) => typeof t.key === 'string' && t.key.length === 1), 'every tool has a one-character key');
  // Keys must not fight the pan keys (w, a, s, d); m stays free for "map".
  for (const k of ['w', 'a', 's', 'd', 'm']) assert.equal(keyForTool(TOOLS.find((t) => t.key === k)?.id) ?? null, null, 'key ' + k + ' is reserved');
});

test('data views: one button per overlay, None first, with label, colour and legend text', () => {
  assert.deepEqual(DATA_VIEWS.map((v) => v.name), [...OVERLAYS]);
  assert.equal(OVERLAYS[0], 'none');
  assert.deepEqual(dataViews(), DATA_VIEWS);
  assert.deepEqual(DATA_VIEWS.map((v) => v.label), ['None', 'Power', 'Water', 'Land value', 'Pollution', 'Fire', 'Police', 'Traffic']);
  for (const v of DATA_VIEWS) {
    assert.equal(v.color, OVERLAY_COLORS[v.name], `${v.name} uses the scene colour`);
    assert.ok(v.text.length > 10, `${v.name} has a legend line`);
  }
  assert.equal(viewForOverlay('nope'), null);
  assert.equal(activeViewName({ overlay: 'water' }), 'water');
  assert.equal(activeViewName({ overlay: 'bogus' }), 'none');
  assert.equal(activeViewName(null), 'none');
});

test('first-run coach: shown while nobody lives in the city, until dismissed', () => {
  assert.equal(COACH_KEY, 'hexapolis.coach.dismissed');
  assert.equal(shouldShowCoach({ population: 0, dismissed: false }), true);
  assert.equal(shouldShowCoach({ population: undefined, dismissed: false }), true);
  assert.equal(shouldShowCoach({ population: 3, dismissed: false }), false);
  assert.equal(shouldShowCoach({ population: 0, dismissed: true }), false);
  assert.equal(COACH_STEPS.length, 3);
  // The steps name the catalog's stable shortcut keys (core.js `key`).
  assert.deepEqual(COACH_STEPS[0].keys, [keyForTool('road')]);
  assert.deepEqual(COACH_STEPS[1].keys, ['zone-residential', 'zone-commercial', 'zone-industrial'].map(keyForTool));
  assert.deepEqual(COACH_STEPS[2].keys, [keyForTool('place-wind')]);
  for (const step of COACH_STEPS) assert.ok(step.keys.every(Boolean), 'every coach tool has a shortcut');
  assert.equal(coachStepText(COACH_STEPS[0]), 'Drag roads (key 3) out from the village centre.');
  assert.equal(coachStepText(COACH_STEPS[1]), 'Zone homes, shops and industry (keys R, C, I) next to roads.');
  assert.match(coachStepText(COACH_STEPS[2]), /^Add power \(Wind Turbine, key N\) and a water tower/);
  assert.match(coachStepText(COACH_STEPS[2]), /pipes/);
});

test('formatKeyRange: single key, consecutive run, mixed keys, nothing', () => {
  assert.equal(formatKeyRange(['3']), '3');
  assert.equal(formatKeyRange(['4', '5', '6']), '4–6');
  assert.equal(formatKeyRange(['8', '9', '0']), '8–0');
  assert.equal(formatKeyRange(['3', '7']), '3, 7');
  assert.equal(formatKeyRange(['6', '5']), '6, 5');
  assert.equal(formatKeyRange(['r', 'c', 'i']), 'R, C, I');
  assert.equal(formatKeyRange(['n']), 'N');
  assert.equal(formatKeyRange([null, undefined, '']), '');
  assert.equal(formatKeyRange(null), '');
  // no shortcut -> the empty parentheses are tidied away
  assert.equal(coachStepText({ keys: [], text: 'Drag roads ({keys}) out.' }), 'Drag roads out.');
  assert.equal(coachStepText({ keys: ['3'], text: 'Roads ({keys}).' }), 'Roads (key 3).');
  assert.equal(coachStepText({ keys: ['t'], text: 'Tower ({keys}).' }), 'Tower (key T).');
});

test('budgetLines: totals with detail rows, signed amounts and good/bad kinds', () => {
  const rows = budgetLines({ income: 1200, expenses: 800, net: 400, buildingUpkeep: 700, roadUpkeep: 100 });
  assert.deepEqual(rows.map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Net']);
  assert.deepEqual(rows.map((r) => r.kind), ['good', 'bad', 'bad', 'bad', 'good']);
  assert.deepEqual(rows.map((r) => r.amount), [1200, -700, -100, -800, 400]);
  assert.deepEqual(rows.filter((r) => r.detail).map((r) => r.label), ['Buildings', 'Roads']);
  assert.deepEqual(rows.filter((r) => r.total).map((r) => r.label), ['Net']);
  const losing = budgetLines({ income: 100, expenses: 900, net: -800 });
  assert.equal(losing.find((r) => r.label === 'Net').kind, 'bad');
  assert.equal(budgetLines({ lines: [{ name: 'taxes', amount: 5 }, { name: 'roads', amount: -2 }] }).map((r) => `${r.label}:${r.amount}`).join(' '), 'Income:0 taxes:5 roads:-2 Expenses:0 Net:0');
  assert.equal(budgetRowClass({ kind: 'bad' }), 'is-bad');
  assert.equal(budgetRowClass({ kind: 'good' }), 'is-good');
  assert.equal(budgetRowClass({}), '');
  assert.equal(budgetRowClass(null), '');
});

test('describeTile reports the building era and its label (old records count as 1890)', () => {
  const c = {
    terrain: new Array(16).fill(TILE.GRASS), zone: new Array(16).fill(0), road: new Array(16).fill(0),
    water: new Array(16).fill(0),
    buildings: [
      { id: 1, type: 'shop', x: 1, y: 1, w: 1, h: 1, density: 1, era: 3 },
      { id: 2, type: 'house', x: 3, y: 3, w: 1, h: 1, density: 1 },
    ],
  };
  const shop = describeTile(c, { x: 1, y: 1 });
  assert.equal(shop.era, 3);
  assert.equal(shop.eraLabel, '1980');
  const old = describeTile(c, { x: 3, y: 3 });
  assert.equal(old.era, 0);
  assert.equal(old.eraLabel, '1890');
  assert.equal(describeTile(c, { x: 5, y: 5 }).eraLabel, '1890', 'empty tile: default label');
});

test('budgetLines: a running loan gets a row under Expenses with the payments left', () => {
  const base = { income: 1200, expenses: 1300, net: -100, buildingUpkeep: 700, roadUpkeep: 100 };
  const rows = budgetLines({ ...base, loanPayment: 500, loanPaymentsLeft: 18 });
  assert.deepEqual(rows.map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Loan (18 payments left)', 'Net']);
  const loan = rows.find((r) => r.loan);
  assert.equal(loan.amount, -500, 'a negative amount, like the other expense rows');
  assert.equal(loan.kind, 'bad');
  assert.equal(loan.detail, true);
  assert.equal(loanRowLabel(1), 'Loan (1 payment left)');
  assert.equal(loanRowLabel(0), 'Loan');
  assert.equal(loanRowLabel(undefined), 'Loan');
  // Without a loan payment the panel keeps its rows.
  assert.deepEqual(budgetLines(base).map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Net']);
  assert.deepEqual(budgetLines({ ...base, loanPayment: 0, loanPaymentsLeft: 0 }).map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Net']);
});

test('loanOffer: the Loan button is offered below $2,000 with no loan running, and explains itself', () => {
  const low = loanOffer({ funds: 1999, loan: null });
  assert.equal(low.offered, true);
  assert.equal(low.running, false);
  assert.match(low.title, /Take a loan/);
  assert.match(low.title, /\$10,000/);
  assert.match(low.title, /\$500 a month for 24 months/);
  assert.match(low.title, /\$12,000/);
  assert.equal(loanOffer({ funds: -500, loan: null }).offered, true, 'a negative balance can borrow');
  const rich = loanOffer({ funds: 2000, loan: null });
  assert.equal(rich.offered, false, '$2,000 is not below the threshold');
  assert.match(rich.title, /below \$2,000/);
  const running = loanOffer({ funds: 100, loan: { principal: 10000, left: 9000, months: 18 } });
  assert.equal(running.offered, false, 'no second loan while one runs');
  assert.equal(running.running, true);
  assert.match(running.title, /\$9,000 left, 18 payments/);
  // A paid-off record is no loan.
  assert.equal(loanOffer({ funds: 100, loan: { principal: 10000, left: 0, months: 0 } }).offered, true);
  assert.equal(loanOffer(null).offered, false);
  assert.equal(loanOffer({ funds: 5 }, 10).offered, true, 'the threshold is a parameter');
});

test('the Loan button sits right after the funds and calls takeLoan', () => {
  const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  const funds = hud.indexOf('<span class="hud-v js-funds">');
  const loan = hud.indexOf('<button class="hud-btn hud-loan js-loan"');
  assert.ok(funds >= 0 && loan > funds, 'the button follows the funds');
  assert.ok(loan < hud.indexOf('<span class="hud-v js-pop">'), 'and comes before the population');
  assert.match(hud, /this\.game\.takeLoan\(\)/, 'a click borrows through the game');
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  assert.ok(css.includes('\n.hud-loan {'), 'the button is styled');
  assert.match(css.slice(css.indexOf('\n.hud-loan {')), /height:\s*22px/, 'smaller than the 28px HUD buttons, so the top bar holds at 800 px');
  // It is shown only when it has something to do: a loan offered (funds
  // low, none running) or one being repaid. A greyed-out button on a
  // healthy city only looked broken.
  assert.match(hud, /b\.hidden = !offer\.offered && !offer\.running;/, 'hidden unless offered or running');
  assert.match(css, /\.hud-loan\[hidden\]\s*\{\s*display:\s*none;/, 'and the stylesheet honours it');
});

test('problemRows and problemText render the sim\'s worst problems as the panel shows them', () => {
  // A real village: the starter town after a month, with no jobs and no
  // services. The rows are the sim's list (at most four), with a count.
  const game = new Game({ seed: 7 });
  for (let d = 0; d < 30; d++) game.update(TICKS_PER_DAY * 250);
  const rows = problemRows(game.city);
  assert.deepEqual(rows.map((r) => r.id), ['jobs', 'fire', 'police', 'school']);
  for (const r of rows) {
    assert.equal(typeof r.text, 'string');
    assert.ok(r.text.length > 10);
    assert.ok(Number.isInteger(r.count) && r.count >= 0);
  }
  assert.equal(problemText(rows[0]), `Not enough jobs: zone shops or industry. (${rows[0].count} missing)`);
  assert.match(problemText(rows[0]), /missing\)/);
  assert.equal(problemText(rows[1]), 'Few homes have fire cover.', 'a service problem adds no count');
  // The counts read as what they count.
  assert.equal(problemText({ id: 'power', text: 'Some lots have no power.', count: 3 }), 'Some lots have no power. (3 lots)');
  assert.equal(problemText({ id: 'power', text: 'Some lots have no power.', count: 1 }), 'Some lots have no power. (1 lot)');
  assert.equal(problemText({ id: 'abandoned', text: 'Buildings are being abandoned.', count: 2 }), 'Buildings are being abandoned. (2 buildings)');
  assert.equal(problemText({ id: 'loan', text: 'A loan is being repaid.', count: 24 }), 'A loan is being repaid. (24 payments left)');
  assert.equal(problemText({ id: 'loan', text: 'A loan is being repaid.', count: 1 }), 'A loan is being repaid. (1 payment left)');
  assert.equal(problemText({ id: 'parks', text: 'Few homes are near a park.', count: 0 }), 'Few homes are near a park.');
  assert.equal(problemText(null), '');
  // An empty list for a well-served city; nothing for no city.
  const city = cityMod.createCity(9, { starter: false });
  const CX = MAP_W / 2, CY = MAP_H / 2, idx = (x, y) => y * MAP_W + x;
  for (let y = CY - 8; y <= CY + 8; y++) for (let x = CX - 8; x <= CX + 8; x++) city.terrain[idx(x, y)] = TILE.GRASS;
  for (let x = CX - 8; x <= CX + 8; x++) { city.road[idx(x, CY)] = 1; city.water[idx(x, CY)] = 1; }
  for (let i = 0; i < 6; i++) assert.ok(cityMod.placeBuilding(city, 'house', CX - 6 + i, CY + 1));
  assert.ok(cityMod.placeBuilding(city, 'factory', CX - 3, CY - 3));
  assert.ok(cityMod.placeBuilding(city, 'hospital', CX + 1, CY + 2));
  assert.ok(cityMod.placeBuilding(city, 'fire', CX + 5, CY + 2));
  assert.ok(cityMod.placeBuilding(city, 'police', CX + 2, CY + 6));
  assert.ok(cityMod.placeBuilding(city, 'school', CX + 5, CY + 6));
  assert.ok(cityMod.placeBuilding(city, 'park', CX - 4, CY + 2));
  for (const x of [CX + 1, CX + 5, CX + 2]) city.water[idx(x, CY + 1)] = 1;
  city.water[idx(CX - 4, CY + 1)] = 1;
  assert.ok(cityMod.placeBuilding(city, 'coal', CX - 2, CY + 6));
  assert.ok(cityMod.placeBuilding(city, 'watertower', CX - 1, CY + 4));
  for (const y of [1, 2, 3]) city.water[idx(CX - 1, CY + y)] = 1;
  for (const x of [CX - 2, CX - 1]) city.water[idx(x, CY + 5)] = 1;
  cityMod.recompute(city);
  assert.deepEqual(problemRows(city), []);
  assert.deepEqual(problemRows(null), []);
});

test('the Problems panel is in the HUD template, hidden until it has rows, above the budget', () => {
  const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  const panel = hud.indexOf('<section class="hud-panel hud-problems js-problems" hidden');
  const budget = hud.indexOf('<section class="hud-panel hud-budget">');
  assert.ok(panel >= 0, 'the panel is in the template');
  assert.ok(panel < budget, 'it comes before the budget panel');
  assert.match(hud, /panel\.hidden = rows\.length === 0/, 'hidden while the list is empty');
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  assert.ok(css.includes('\n.hud-problems {'), 'the panel is styled');
  assert.ok(css.includes('.hud-problems[hidden] { display: none; }'), 'and really hides');
});

test('the menu panel is nearly opaque and carries its own colours (it is mounted beside the HUD, not inside it)', () => {
  // The menu's root is a sibling of the HUD, so the HUD's --hud-* variables
  // do not reach it: a panel styled with var(--hud-bg) alone has no
  // background at all, and the live city shows through the buttons.
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  const block = (selector) => {
    const i = css.indexOf('\n' + selector + ' {');
    assert.ok(i >= 0, `${selector} is styled`);
    return css.slice(i, css.indexOf('}', i));
  };
  const menu = block('.menu');
  const bg = menu.match(/--hud-bg:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
  assert.ok(bg, '.menu defines --hud-bg');
  const alpha = Number(bg[4]);
  assert.ok(alpha >= 0.9, `.menu's background is nearly opaque (alpha ${alpha})`);
  for (const v of ['--hud-accent', '--hud-fg']) assert.ok(menu.includes(v + ':'), `.menu defines ${v}`);
  const panel = block('.menu-panel');
  assert.ok(panel.includes('background: var(--hud-bg)'), '.menu-panel uses --hud-bg');
  // The HUD's own panels stay translucent: the menu does not raise them.
  const hud = block('.hud');
  const hudAlpha = Number(hud.match(/--hud-bg:\s*rgba\([^)]*,\s*([\d.]+)\)/)[1]);
  assert.ok(hudAlpha < alpha, `HUD panels (${hudAlpha}) stay more translucent than the menu (${alpha})`);
});

test('the day/night cycle is off by default, and a stored choice wins', () => {
  assert.equal(DEFAULT_SETTINGS.dayNight, false, 'a new player starts in daytime');
  assert.equal(loadSettings({ getItem: () => null }).dayNight, false, 'nothing stored: off');
  const store = { getItem: () => JSON.stringify({ dayNight: true, sfx: false, bogus: 1 }) };
  const s = loadSettings(store);
  assert.equal(s.dayNight, true, 'a player who switched it on keeps it on');
  assert.equal(s.sfx, false, 'other stored settings still apply');
  assert.equal(s.music, true, 'unstored settings fall back to their defaults');
  assert.equal('bogus' in s, false, 'unknown keys are dropped');
  assert.equal(loadSettings({ getItem: () => '{not json' }).dayNight, false, 'a broken record falls back');
});

test('the GitHub link sits right after the settings button and opens the repo in a safe new tab', () => {
  // The top bar is built from the HUD's template (index.html only hosts
  // #app), so the document order is the order of the template string.
  const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  const gear = hud.indexOf('class="hud-btn hud-gear js-gear"');
  assert.ok(gear >= 0, 'the settings button is in the template');
  const start = hud.indexOf('<a class="hud-btn hud-github"');
  assert.ok(start > gear, 'the GitHub link comes after the settings button');
  const link = hud.slice(start, hud.indexOf('</a>', start));
  assert.ok(link.includes('href="https://github.com/huksley/hexapolis"'), 'it points at the repository');
  assert.ok(link.includes('target="_blank"'), 'it opens a new tab');
  assert.match(link, /\brel="[^"]*\bnoopener\b/, 'rel noopener');
  assert.match(link, /\brel="[^"]*\bnoreferrer\b/, 'rel noreferrer');
  assert.ok(link.includes('aria-label="Hexapolis on GitHub"'), 'it is named for screen readers');
  // The mark is a small inline SVG in one colour, not an image file.
  assert.ok(link.includes('viewBox="0 0 16 16"'), 'a 16x16 viewBox');
  assert.ok(link.includes('fill="currentColor"'), 'single colour: the text colour');
  assert.ok(link.includes('aria-hidden="true"'), 'the mark is decoration; the label names the link');
  assert.ok(!/<img\b/.test(link), 'no image file');
});

test('the phone layout: narrow windows and short landscape ones, never a wide screen even with touch', () => {
  // The breakpoint the CSS media query uses as well (checked below).
  assert.equal(PHONE_BREAKPOINT, 760);
  assert.equal(phoneLayout(390, 844), true, 'a phone, portrait');
  assert.equal(phoneLayout(500, 844), true, 'a 500 px window is a phone too');
  assert.equal(phoneLayout(760, 600), true, 'the breakpoint itself');
  assert.equal(phoneLayout(844, 390), true, 'a phone, landscape (short)');
  assert.equal(phoneLayout(1024, 500), false, 'a short window wider than a tablet: desktop');
  assert.equal(phoneLayout(1280, 500), false, 'a desktop window that is not tall');
  assert.equal(phoneLayout(1280, 800), false, 'a desktop window');
  assert.equal(phoneLayout(1024, 768), false, 'a tablet in landscape keeps the desktop HUD');
  // A wide window with a coarse pointer (a touch laptop, a tablet) is not
  // a phone: the desktop layout has room there.
  assert.equal(phoneLayout(1024, 768, true), false, 'wide and coarse: desktop');
  assert.equal(phoneLayout(800, 600, true), false, '800 px with touch: desktop');
  assert.equal(phoneLayout(0, 0), false, 'no viewport yet');
  assert.equal(phoneLayout(NaN, 800), false);
  // The CSS switches on width alone, with the same number.
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  assert.ok(css.includes('@media (max-width: 760px), (max-height: 500px) and (max-width: 1000px) {'), 'the media query uses the breakpoint');
  assert.ok(!/\(pointer: coarse\)/.test(css), 'a coarse pointer alone does not switch the layout');
  // The desktop's right column is the City sheet, and only when the phone
  // layout is off (it is a sheet over the map on the phone).
  assert.ok(css.includes('body:not(.is-phone) #hud-sheet-city {'), 'the City sheet is the desktop right column');
});

test('phoneLabel: short tool labels for the 56 px buttons', () => {
  const road = HUD_TOOLS.find((t) => t.id === 'road');
  const zone = HUD_TOOLS.find((t) => t.id === 'zone-residential');
  assert.ok(phoneLabel(road).length <= 8, `road: ${phoneLabel(road)}`);
  assert.ok(phoneLabel(zone).length <= 8, `homes: ${phoneLabel(zone)}`);
  for (const t of HUD_TOOLS) {
    assert.ok(phoneLabel(t).length > 0 && phoneLabel(t).length <= 10, `${t.id}: "${phoneLabel(t)}"`);
  }
});

// ---------- city managers (docs/managers-plan.md, part C) ----------

test('managerMood: broke below zero funds, busy for three days after a step, happy at 70, else ok', () => {
  const city = { funds: 500, happiness: 60, day: 10, month: 0, year: 1 }; // absolute day 9
  assert.equal(managerMood(city, null), 'ok');
  assert.equal(managerMood(null, null), 'ok');
  // Broke wins over everything else.
  assert.equal(managerMood({ ...city, funds: -1 }, { lastStep: 9 }), 'broke');
  assert.equal(managerMood({ ...city, funds: -1, happiness: 90 }, null), 'broke');
  // Busy: the day of the step and the two days after it (three days in all).
  assert.equal(managerMood(city, { lastStep: 9 }), 'busy', 'the step day');
  assert.equal(managerMood(city, { lastStep: 8 }), 'busy');
  assert.equal(managerMood(city, { lastStep: 7 }), 'busy', 'three days after');
  assert.equal(managerMood(city, { lastStep: 6 }), 'ok', 'the fourth day is not busy');
  assert.equal(managerMood(city, {}), 'ok', 'no step yet');
  assert.equal(managerMood(city, { lastStep: 'x' }), 'ok', 'a bad record is not busy');
  assert.equal(managerMood(city, { lastStep: 99 }), 'ok', 'a step in the future is not busy');
  // Happy at 70 or more, when not broke or busy.
  assert.equal(managerMood({ ...city, happiness: 70 }, null), 'happy');
  assert.equal(managerMood({ ...city, happiness: 100 }, null), 'happy');
  assert.equal(managerMood({ ...city, happiness: 69.9 }, null), 'ok');
  assert.equal(managerMood({ ...city, happiness: 90 }, { lastStep: 9 }), 'busy', 'busy before happy');
  // The day count follows the calendar (months of 30 days, years of 12).
  assert.equal(managerMood({ funds: 1, happiness: 50, day: 2, month: 1, year: 1 }, { lastStep: 29 }), 'busy', 'day 30 of the game');
  assert.equal(managerMood({ funds: 1, happiness: 50, day: 1, month: 0, year: 2 }, { lastStep: 359 }), 'busy', 'the last day of the year');
  assert.equal(MANAGER_BUSY_DAYS, 3);
});

test('the button title names the manager and the salary, or asks to appoint', () => {
  assert.equal(managerButtonTitle(managerSpec('boris')), 'Boris, the Grid. $40 a month');
  assert.equal(managerButtonTitle(managerSpec('moolah')), 'Moolah, the tycoon. $90 a month');
  assert.equal(managerButtonTitle(null), 'Appoint a city manager');
  assert.equal(managerButtonTitle(undefined), 'Appoint a city manager');
});

test('managerRows: one row per catalog entry, with the terms and the one in office', () => {
  const rows = managerRows('boris');
  assert.deepEqual(rows.map((r) => r.id), [...MANAGER_IDS]);
  assert.deepEqual(rows.map((r) => r.name), MANAGERS.map((m) => m.name), 'a new catalog entry appears by itself');
  assert.deepEqual(rows.filter((r) => r.inOffice).map((r) => r.id), ['boris']);
  assert.deepEqual(managerRows({ id: 'prepper' }).filter((r) => r.inOffice).map((r) => r.id), ['prepper'], 'the state object or the id');
  assert.equal(managerRows(null).some((r) => r.inOffice), false);
  const boris = rows.find((r) => r.id === 'boris');
  assert.equal(boris.terms, '$40 a month, $150 to appoint');
  assert.equal(boris.refuses, MANAGERS.find((m) => m.id === 'boris').refuses);
  assert.ok(boris.blurb.length > 20);
  assert.equal(managerTerms(managerSpec('prepper')), '$25 a month, no fee');
  assert.equal(managerTerms({ salary: 90, fee: 0 }), '$90 a month, no fee');
  assert.equal(managerTerms(null), '$0 a month, no fee');
});

test('managerSince: "January 1" from the absolute day, or from the stored calendar', () => {
  assert.equal(managerSince({ since: 0 }), 'January 1');
  assert.equal(managerSince({ since: 30 }), 'February 1');
  assert.equal(managerSince({ since: 360 }), 'January 2');
  assert.equal(managerSince({ since: 11 * 30 + 5, sinceMonth: 11, sinceYear: 1 }), 'December 1', 'the stored calendar wins');
  assert.equal(managerSince({ sinceMonth: 11, sinceYear: 3 }), 'December 3');
  assert.equal(managerSince({}), '', 'a record without a date');
  assert.equal(managerSince(null), '');
  assert.deepEqual(dayToDate(0), { year: 1, month: 0 });
  assert.deepEqual(dayToDate(365), { year: 2, month: 0 });
  assert.equal(cityDay({ year: 1, month: 0, day: 1 }), 0);
  assert.equal(cityDay({ year: 2, month: 1, day: 30 }), 360 + 30 + 29);
  assert.equal(cityDay(null), 0);
  // The month names are the HUD's.
  assert.deepEqual(MANAGER_MONTHS, MONTHS);
});

test('managerOf: game.manager as the contract says, or the state the sim keeps on the city', () => {
  const state = { id: 'boris', since: 0 };
  assert.equal(managerOf({ manager: state, city: {} }), state);
  assert.equal(managerOf({ city: { manager: state } }), state, 'no getter on the game: the city holds the state');
  assert.equal(managerOf({ manager: { id: 'moolah' }, city: { manager: state } }).id, 'moolah', 'the game wins');
  assert.equal(managerOf({ manager: null, city: {} }), null);
  assert.equal(managerOf({}), null);
  assert.equal(managerOf(null), null);
});

test('managerAppointResult and managerDismissResult: a toast on success, nothing on a refusal', () => {
  const ok = managerAppointResult(true, managerSpec('boris'));
  assert.equal(ok.close, true);
  assert.equal(ok.toast, 'Boris is now the city manager ($150 hiring fee).');
  const free = managerAppointResult(true, managerSpec('prepper'));
  assert.equal(free.close, true);
  assert.equal(free.toast, 'Pat is now the city manager (no hiring fee).');
  assert.deepEqual(managerAppointResult(false, managerSpec('boris')), { close: false, toast: null }, 'the game toasted why');
  assert.deepEqual(managerDismissResult(true, managerSpec('boris')), { toast: 'Boris has left office.' });
  assert.deepEqual(managerDismissResult(false, managerSpec('boris')), { toast: null });
  assert.deepEqual(managerDismissResult(true, null), { toast: null });
});

test('managerNoteText reads the change of a manager event; dropOldManagerNotes keeps the current month', () => {
  assert.equal(managerNoteText({ kind: 'road', text: 'Boris: laid 8 road tiles on row 31.' }), 'Boris: laid 8 road tiles on row 31.');
  assert.equal(managerNoteText({ change: { kind: 'skip', text: 'Moolah: skipped a park.' } }), 'Moolah: skipped a park.');
  assert.equal(managerNoteText({ notification: { text: 'n' } }), 'n');
  assert.equal(managerNoteText('plain'), 'plain');
  assert.equal(managerNoteText(null), null);
  const notes = [
    { text: 'january manager', manager: true, month: 0, year: 1 },
    { text: 'an alert' },
    { text: 'february manager', manager: true, month: 1, year: 1 },
    { text: 'last year', manager: true, month: 11, year: 0 },
  ];
  assert.deepEqual(dropOldManagerNotes(notes, 1, 1).map((n) => n.text), ['an alert', 'february manager'], 'the month before goes, the alert stays');
  assert.deepEqual(dropOldManagerNotes(notes, 2, 1).map((n) => n.text), ['an alert']);
  assert.deepEqual(dropOldManagerNotes(notes, 0, 2).map((n) => n.text), ['an alert'], 'a new year drops the old months');
  assert.deepEqual(dropOldManagerNotes(notes, 0, 1).map((n) => n.text).length, 3, 'the first month keeps its line');
  assert.deepEqual(dropOldManagerNotes(null, 1, 1), []);
});

test('budgetLines: the manager\'s salary is a row under Expenses, named after the manager', () => {
  const base = { income: 1200, expenses: 850, net: 350, buildingUpkeep: 700, roadUpkeep: 50 };
  const rows = budgetLines({ ...base, managerSalary: 100 }, 'boris');
  assert.deepEqual(rows.map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Manager (Boris)', 'Net']);
  const salary = rows.find((r) => r.manager);
  assert.equal(salary.amount, -100, 'a negative amount, like the other expense rows');
  assert.equal(salary.kind, 'bad');
  assert.equal(salary.detail, true);
  // The report may name the manager itself.
  assert.equal(budgetLines({ ...base, managerSalary: 40, managerId: 'boris' }).find((r) => r.manager).label, 'Manager (Boris)');
  assert.equal(budgetLines({ ...base, managerSalary: 40, manager: { id: 'moolah' } }).find((r) => r.manager).label, 'Manager (Moolah)');
  assert.equal(budgetLines({ ...base, managerSalary: 40 }, null).find((r) => r.manager).label, 'Manager', 'no name in the report or the game');
  // No salary, no row.
  assert.deepEqual(budgetLines(base).map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Net']);
  assert.deepEqual(budgetLines({ ...base, managerSalary: 0 }, 'boris').map((r) => r.label), ['Income', 'Buildings', 'Roads', 'Expenses', 'Net']);
  assert.equal(managerRowLabel('boris'), 'Manager (Boris)');
  assert.equal(managerRowLabel({ id: 'prepper' }), 'Manager (Pat)');
  assert.equal(managerRowLabel('nobody'), 'Manager');
  assert.equal(managerRowLabel(null), 'Manager');
});

test('the Managers button sits left of the date and the panel is a sheet with the four managers', () => {
  const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  // Right of the funds and population group, left of the date.
  const stats = hud.indexOf('<span class="hud-v js-pop">');
  const button = hud.indexOf('<button class="hud-btn hud-manager-btn js-managers-desktop"');
  const date = hud.indexOf('<span class="hud-date js-date">');
  assert.ok(stats >= 0 && button > stats, 'the button follows the stats');
  assert.ok(button < date, 'and comes before the date');
  // The phone copy is in the stats sheet.
  const sheetStart = hud.indexOf('id="hud-sheet-stats"');
  const phone = hud.indexOf('js-managers-phone"');
  const sheetEnd = hud.indexOf('<p class="hud-statsheet-note">', sheetStart);
  assert.ok(sheetStart >= 0 && phone > sheetStart && phone < sheetEnd, 'the phone button is in the stats sheet');
  // Both open the panel through the sheet state.
  assert.match(hud, /this\.toggleSheet\('managers'\)/, 'a click toggles the managers sheet');
  assert.match(hud, /'managers'\]/, 'managers is one of the phone sheets');
  assert.match(hud, /id="hud-sheet-managers" data-sheet="managers" role="dialog" aria-label="City manager"/, 'the panel is a dialog sheet');
  // The click handlers call the game.
  const panel = readFileSync(new URL('../src/ui/managers-panel.js', import.meta.url), 'utf8');
  assert.match(panel, /game\.appointManager\(id\)/, 'Appoint goes through the game');
  assert.match(panel, /game\.dismissManager\(\)/, 'Dismiss goes through the game');
  assert.match(panel, />Dismiss<\/button>/, 'the manager in office has a Dismiss button');
  // The panel is the 2 x 2 grid of the four managers; there is no list
  // and no "Never builds" line any more.
  assert.match(panel, /managerRows\(officeId\)/, 'the grid is built from the catalog');
  assert.ok(!/Never builds/.test(panel), 'no "Never builds" line');
  assert.ok(!/js-manager-list|js-manager-office/.test(panel), 'no list, no office block');
  assert.ok(!/js-manager-list|js-manager-office/.test(hud), 'none in the HUD template either');
  // The stylesheet has the panel and the button.
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  assert.ok(css.includes('\n.hud-manager-btn {'), 'the button is styled');
  assert.ok(css.includes('body:not(.is-phone) .hud-managers {'), 'the desktop panel');
  assert.ok(css.includes('body.is-phone .hud-manager-btn-phone {'), 'the phone button in the stats sheet');
  assert.match(css.slice(css.indexOf('body:not(.is-phone) .hud-managers {')), /width:\s*min\(560px/, 'about 560 px wide: four tiles with their descriptions');
});

test('the Managers button is one portrait (or the chair); the four portraits are a 2 x 2 grid at the top of the panel', () => {
  const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../src/ui/managers-panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  // One face per button, no label; the phone's copy is shown only on the phone.
  for (const cls of ['js-managers-desktop', 'js-managers-phone']) {
    const at = hud.indexOf(cls + '"');
    const start = hud.lastIndexOf('<button', at);
    const body = hud.slice(start, hud.indexOf('</button>', start));
    assert.equal([...body.matchAll(/<span class="hud-manager-face"/g)].length, 1, `${cls}: one portrait`);
    assert.ok(!/hud-manager-btn-label/.test(body), `${cls}: no text label`);
  }
  assert.match(hud, /hud-manager-btn-phone js-managers-phone/, 'the phone copy carries the class the stylesheet shows on phones only');
  assert.match(css, /body:not\(\.is-phone\) \.hud-manager-btn-phone \{ display: none; \}/, 'hidden on the desktop');
  assert.match(hud, /portraitCanvas\(this\.managers\?\.portraits, spec\.id, 32, mood\) : chairCanvas\(32\)/, 'the face is the manager in office, or the chair');
  // The panel is the grid: four tiles built from the catalog; the face of a
  // tile and its Appoint button appoint, the Dismiss button of the manager
  // in office dismisses.
  assert.match(panel, /<div class="hud-manager-grid js-manager-grid"/, 'the grid is in the panel template');
  assert.match(panel, /_renderGrid\(spec, moods\)/, 'it is rendered');
  assert.match(panel, /hud-manager-tile-face'\)\.addEventListener\('click', \(\) => this\.appoint\(row\.id\)\)/, 'the face appoints its manager');
  assert.match(panel, /e\.target\.closest\('\.js-manager-appoint'\)/, 'the Appoint button appoints');
  assert.match(panel, /e\.target\.closest\('\.js-manager-dismiss'\)/, 'the Dismiss button dismisses');
  // The way out: "I'll build it myself" closes the panel and appoints nobody.
  assert.match(panel, /hud-manager-selfbuild js-manager-selfbuild/, 'the button is in the panel');
  assert.match(panel, /e\.target\.closest\('\.js-manager-selfbuild'\)\) return this\.close\(\)/, 'it closes the panel');
  // A new game opens the choice once the menu has closed.
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /swapGame\(fresh\);\n\s*\/\/ A new city starts with a choice[\s\S]*?setTimeout\(\(\) => hud\.openSheet\('managers'\), 150\);/, 'a new game opens the managers panel');
  // On the phone the grid scrolls and the button stays in view.
  assert.match(css, /body\.is-phone \.hud-manager-grid \{[\s\S]*?overflow-y: auto;/, 'the grid scrolls on the phone');
  assert.match(css, /\.hud-manager-selfbuild \{[\s\S]*?min-height: 44px;/, 'a thumb-sized button');
  assert.match(css.slice(css.indexOf('\n.hud-manager-grid {')), /grid-template-columns:\s*1fr 1fr;/, 'two columns');
  assert.ok(!/hud-manager-refuses/.test(css), 'no style for a "Never builds" line');
});

test('each manager\'s description is short and ends with its joke', () => {
  for (const m of MANAGERS) {
    assert.ok(m.blurb.length <= 140, `${m.name}: ${m.blurb.length} characters`);
    assert.match(m.blurb, /[.!?]$/, `${m.name}: a whole sentence`);
  }
  assert.match(managerSpec('moolah').blurb, /no more questions about trees/);
  assert.match(managerSpec('blossom').blurb, /sulk at the edge/);
  assert.match(managerSpec('boris').blurb, /asks before fixing your crooked road/);
  assert.match(managerSpec('prepper').blurb, /lookout posts/);
});

test('the manager\'s line joins the notifications once a month and goes with the month', () => {
  const hud = readFileSync(new URL('../src/ui/hud.js', import.meta.url), 'utf8');
  assert.match(hud, /this\.bus\.on\('manager', \(p\) => this\._onManager\(p\)\)/, 'the HUD listens to the manager event');
  assert.match(hud, /this\.notify\(text, 'info', 0, \{ manager: true \}\)/, 'the line stays until the month changes');
  assert.match(hud, /dropOldManagerNotes\(this\.notes, p\?\.month, p\?\.year\)/, 'a new month drops the old manager lines');
  assert.match(hud, /n\.manager && n\.year === note\.year && n\.month === note\.month/, 'a second line in the same month replaces the first');
});
