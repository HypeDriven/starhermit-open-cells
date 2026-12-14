'use strict';
/* The save document, local boards and options (src/store.js), as the engine
 * client keeps them: merges keep every completion, best and unlock; the
 * browser build's cloud slot reads; option values are validated. */
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/store.js');

const entry = (id, total, extra) => Object.assign({ board: 'daily', dealId: 'daily-x', seed: 1, ruleset: 'open-cells/1', contentVersion: 1,
  score: { total }, assists: { undo: 0, hints: 0 }, durationMs: 1000, moves: 90, invalid: 0, sessionId: id, at: '2026-01-01' }, extra || {});

test('normalize fills an empty document', () => {
  const d = S.normalize(null);
  assert.equal(d.save.version, 1);
  assert.deepEqual(d.boards, { boards: {} });
  assert.deepEqual(d.save.totals, { foundations: 0, wins: 0, played: 0 });
});

test('win rate keeps a separate record for each layout and cell count', () => {
  const save = S.normalize({ save: { version: 1, totals: { wins: 100, played: 400 } } }).save;
  const layouts = [
    [{ cellsAvailable: 4 }, 'standard'], [{ cellsAvailable: 3 }, 'three-cell'],
    [{ cellsAvailable: 2 }, 'two-cell'], [{ build: 'same-suit' }, 'bakers'],
    [{ layout: 'seahaven', build: 'same-suit' }, 'seahaven'], [{ layout: 'eight-off' }, 'eight-off'],
  ];
  layouts.forEach(([constraints, rules], index) => {
    assert.equal(S.rateRules(constraints), rules);
    assert.deepEqual(S.winRecord(save, rules), { played: 0, wins: 0 });
    for (let i = 0; i <= index; i++) S.recordFinishedDeal(save, 'd-table-one', rules, i === 0);
  });
  layouts.forEach(([, rules], index) => assert.deepEqual(S.winRecord(save, rules), { played: index + 1, wins: 1 }));
  assert.deepEqual(save.totals, { foundations: 0, wins: 100, played: 400 });
});

test('win rate merges different devices and does not double count repeated synchronization', () => {
  const local = S.normalize(null);
  S.recordFinishedDeal(local.save, 'd-table-one', 'three-cell', false);
  const remote = S.normalize(local);
  S.recordFinishedDeal(local.save, 'd-table-one', 'three-cell', true);
  S.recordFinishedDeal(remote.save, 'd-table-two', 'three-cell', true);
  const merged = S.mergeData(local, remote);
  const expected = { played: 3, wins: 2 };
  assert.deepEqual(S.winRecord(merged.save, 'three-cell'), expected);
  assert.deepEqual(S.winRecord(S.mergeData(merged, remote).save, 'three-cell'), expected);
  assert.deepEqual(S.winRecord(S.mergeData(merged, local).save, 'three-cell'), expected);
});

test('numbered wins survive loading old saves and merging progress from two devices', () => {
  const old = { save: { version: 1, journey: { first: { stars: 3 } } } };
  const local = { save: { numberedWins: { 12: true, 45: false } } };
  const remote = { save: { numberedWins: { 12: false, 45: true } } };
  assert.deepEqual(S.normalize(old).save.numberedWins, {});
  assert.deepEqual(S.mergeData(local, remote).save.numberedWins, { 12: true, 45: true });
  assert.deepEqual(S.mergeData(old, local).save.journey, { first: { stars: 3 } });
});

test('daily task completions merge independently of daily deal scores and streak', () => {
  const local = S.normalize(null), remote = S.normalize(null);
  local.save.dailyTasks['daily-2026-11-30-task-no-undo'] = true;
  remote.save.dailyTasks['daily-2026-11-30-task-clock'] = true;
  local.save.dailyTasks['daily-2026-11-30-task-no-collect'] = false;
  local.save.dailyStreak = { count: 3, lastDate: '2026-12-03' };
  const merged = S.mergeData(local, remote).save;
  assert.deepEqual(merged.dailyTasks, { 'daily-2026-11-30-task-clock': true, 'daily-2026-11-30-task-no-undo': true });
  assert.deepEqual(merged.dailyStreak, local.save.dailyStreak);
  assert.deepEqual(merged.dailies, {});
});

test('mergeData keeps both sides\' progress and this device\'s deal', () => {
  const a = S.normalize(null), b = S.normalize(null);
  a.save.journey['journey-01'] = { stars: 2, bestScore: 9000, bestMoves: 120, completedAt: '2026-01-02' };
  b.save.journey['journey-01'] = { stars: 3, bestScore: 8000, bestMoves: 110, completedAt: '2026-01-01' };
  b.save.journey['journey-02'] = { stars: 1, bestScore: 7000, bestMoves: 140, completedAt: '2026-01-03' };
  a.save.lessons['learn-cells'] = { completedAt: '2026-01-01' };
  b.save.achievements['first-completion'] = '2026-01-01';
  a.save.totals = { foundations: 100, wins: 2, played: 5 };
  b.save.totals = { foundations: 50, wins: 3, played: 4 };
  a.save.lastSnapshot = { config: { dealId: 'mine' } };
  b.save.lastSnapshot = { config: { dealId: 'theirs' } };
  a.boards = S.addEntry(a.boards, entry('s1', 900));
  b.boards = S.addEntry(b.boards, entry('s2', 1200));
  b.boards = S.addEntry(b.boards, entry('s1', 900));
  const m = S.mergeData(a, b);
  assert.deepEqual(m.save.journey['journey-01'], { stars: 3, bestScore: 9000, bestMoves: 110, completedAt: '2026-01-01' });
  assert.ok(m.save.journey['journey-02']);
  assert.ok(m.save.lessons['learn-cells']);
  assert.equal(m.save.achievements['first-completion'], '2026-01-01');
  assert.deepEqual(m.save.totals, { foundations: 100, wins: 3, played: 5 });
  assert.equal(m.save.lastSnapshot.config.dealId, 'mine');
  assert.deepEqual(m.boards.boards.daily.map((e) => e.sessionId), ['s2', 's1']);
  assert.ok(S.same(m, S.mergeData(m, a)));
});

test('the daily streak follows the later day', () => {
  const a = S.normalize(null), b = S.normalize(null);
  a.save.dailyStreak = { count: 2, lastDate: '2026-01-02' };
  b.save.dailyStreak = { count: 5, lastDate: '2025-12-30' };
  assert.deepEqual(S.mergeData(a, b).save.dailyStreak, { count: 2, lastDate: '2026-01-02' });
});

test('readForeign reads the browser build\'s cloud slot (wrapper or bare save)', () => {
  const save = S.emptySave();
  save.journey['journey-03'] = { stars: 1, bestScore: 1, bestMoves: 1, completedAt: 'x' };
  const wrapped = JSON.stringify({ kind: 'open-cells/cloud/v1', savedAt: 'x', save, boards: { boards: { chase: [entry('c1', 50, { board: 'chase' })] } } });
  const d = S.readForeign(wrapped);
  assert.ok(d.save.journey['journey-03']);
  assert.equal(d.boards.boards.chase.length, 1);
  assert.ok(S.readForeign(JSON.stringify(save)).save.journey['journey-03']);
  assert.equal(S.readForeign('not json'), null);
  assert.equal(S.readForeign(''), null);
});

test('addEntry keeps the best 50, drops the replay copy', () => {
  let b = S.normalize(null).boards;
  for (let i = 0; i < 60; i++) b = S.addEntry(b, entry('s' + i, i, { replay: { big: true } }));
  assert.equal(b.boards.daily.length, 50);
  assert.equal(b.boards.daily[0].score.total, 59);
  assert.equal(b.boards.daily[0].replay, undefined);
});

test('pickOptions keeps only valid option values', () => {
  assert.deepEqual(S.pickOptions({ theme: 'verdigris', colorPalette: 'tritanopia', leftHanded: true, haptics: 'yes', theme2: 1 }),
    { theme: 'verdigris', colorPalette: 'tritanopia', leftHanded: true });
  assert.deepEqual(S.pickOptions({ theme: 'nope', colorPalette: 'default' }), {});
  assert.ok(S.BROWSER_KEYS.includes('volume') && S.BROWSER_KEYS.includes('ui.language'));
  assert.equal(S.DEFAULT_OPTIONS.practiceWinnableOnly, false);
  assert.deepEqual(S.pickOptions({ practiceWinnableOnly: true }), { practiceWinnableOnly: true });
  assert.deepEqual(S.pickOptions({ practiceWinnableOnly: 'true' }), {});
  assert.equal(S.DEFAULT_OPTIONS.practiceShuffle, 'medium');
  assert.deepEqual(S.pickOptions({ practiceShuffle: 'hard' }), { practiceShuffle: 'hard' });
  assert.deepEqual(S.pickOptions({ practiceShuffle: 'expert' }), {});
  assert.equal(S.DEFAULT_OPTIONS.practiceBuild, 'alternating');
  assert.deepEqual(S.pickOptions({ practiceBuild: 'same-suit' }), { practiceBuild: 'same-suit' });
  assert.deepEqual(S.pickOptions({ practiceBuild: 'same-color' }), {});
  assert.deepEqual(S.pickOptions({ practiceBuild: 'seahaven' }), { practiceBuild: 'seahaven' });
  assert.deepEqual(S.pickOptions({ practiceBuild: 'eight-off' }), { practiceBuild: 'eight-off' });
  assert.equal(S.DEFAULT_OPTIONS.autoHint, true);
  assert.deepEqual(S.pickOptions({ autoHint: false }), { autoHint: false });
  assert.deepEqual(S.pickOptions({ autoHint: 'false' }), {});
});
