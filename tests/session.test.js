'use strict';
/* Open Cells — session layer tests. Run: node --test tests/ */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rules.js');
const S = require('../src/session.js');
const Solver = require('../src/solver.js');
const Content = require('../src/content.js');

function sess(seed = 42, extra = {}) {
  return S.createSession(Object.assign({ seed, dealId: 'test-' + seed }, extra));
}

test('old UTC daily seed is stable and the five tasks keep independent rules', () => {
  const day = Content.dailyInfo(new Date('2026-12-01T00:12:00+01:00'));
  assert.equal(day.id, 'daily-2026-11-30');
  assert.equal(day.seed, R.hashString('open-cells/daily/2026-11-30'));
  const tasks = Content.dailyTasks(day);
  assert.deepEqual(tasks.map(t => t.kind), ['move-par', 'clock', 'two-cells', 'no-collect', 'no-undo']);
  assert.deepEqual(tasks.map(t => t.constraints.moveLimit), [120, null, null, null, null]);
  assert.deepEqual(tasks.map(t => t.constraints.timeLimitMs), [null, 360000, null, null, null]);
  assert.deepEqual(tasks.map(t => t.constraints.cellsAvailable), [4, 4, 2, 4, 4]);
  assert.equal(tasks[3].constraints.noAuto, true);
  assert.equal(tasks[4].constraints.noUndo, true);
  assert.deepEqual(Content.dailyTasks(Content.dailyInfo(new Date('2026-11-30T00:00:00Z'))), tasks);
  assert.equal(day.constraints.noUndo, undefined);
});

test('no-undo task blocks undo and batch rewind and rejects an undo in its replay', () => {
  const s = sess(42, { constraints: { noUndo: true } });
  const move = R.enumerateActions(s.state).find(a => a.kind === 'move');
  assert.ok(S.execute(s, { ...move, type: 'move' }).ok);
  const moved = R.stateHash(s.state);
  assert.equal(S.execute(s, { type: 'undo' }).reason, 'undo-disabled');
  assert.equal(S.rewind(s, 1), false);
  assert.equal(R.stateHash(s.state), moved);
  const replay = S.exportReplay(s);
  assert.ok(S.validateReplay(replay).ok);
  replay.commands.push({ type: 'undo' });
  assert.equal(S.validateReplay(replay).mismatches[0].reason, 'undo-disabled');
});

test('legal move executes and is logged', () => {
  const s = sess();
  const acts = R.enumerateActions(s.state).filter(a => a.kind === 'move');
  const a = acts[0];
  const r = S.execute(s, { id: 'cmd-1', type: 'move', from: a.from, to: a.to, count: a.count });
  assert.equal(r.ok, true);
  assert.equal(s.state.moves, 1);
  assert.equal(s.log.length, 1);
});

test('Baker’s Game replays and undoes a same-suit run', () => {
  const tableau = [[6], [5, 4], ...Array.from({ length: 6 }, () => [])];
  const rest = Array.from({ length: 52 }, (_, card) => card).filter(card => ![6, 5, 4].includes(card));
  rest.forEach((card, index) => tableau[2 + index % 6].push(card));
  const s = sess(42, { tableau, constraints: { build: 'same-suit' } });
  const move = { type: 'move', from: { zone: 'tableau', index: 1 }, to: { zone: 'tableau', index: 0 }, count: 2 };
  assert.ok(S.execute(s, move).ok);
  assert.deepEqual(s.state.tableau[0], [6, 5, 4]);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
  assert.equal(R.deserialize(R.serialize(s.state)).constraints.build, 'same-suit');
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.deepEqual(s.state.tableau, tableau);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
});

test('Seahaven replays and undoes a move from the tenth column', () => {
  const s = sess(42, { constraints: { layout: 'seahaven' } });
  const move = { type: 'move', from: { zone: 'tableau', index: 9 }, to: { zone: 'cell', index: 0 } };
  const opening = R.stateHash(s.state);
  assert.ok(S.execute(s, move).ok);
  assert.equal(s.state.tableau[9].length, 4);
  const replay = S.exportReplay(s);
  assert.equal(replay.ruleset, 'open-cells/seahaven/1');
  assert.equal(replay.initialHash, opening);
  assert.ok(S.validateReplay(replay).ok);
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.equal(s.state.cells[0], null);
  assert.equal(s.state.tableau[9].length, 5);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
});

test('Eight Off can replay and undo a move through cell eight', () => {
  const s = sess(42, { constraints: { layout: 'eight-off' } });
  const move = { type: 'move', from: { zone: 'tableau', index: 0 }, to: { zone: 'cell', index: 7 } };
  const top = R.topOfColumn(s.state, 0);
  assert.ok(S.execute(s, move).ok);
  assert.equal(s.state.cells[7], top);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.equal(s.state.cells[7], null);
  assert.equal(R.topOfColumn(s.state, 0), top);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
});

test('duplicate command ids are rejected idempotently', () => {
  const s = sess();
  const acts = R.enumerateActions(s.state).filter(a => a.kind === 'move');
  const a = acts[0];
  S.execute(s, { id: 'dup', type: 'move', from: a.from, to: a.to, count: a.count });
  const r = S.execute(s, { id: 'dup', type: 'move', from: a.from, to: a.to, count: a.count });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'duplicate-command');
  assert.equal(s.state.moves, 1);
});

test('invalid action is explained and counted, not fatal', () => {
  const s = sess();
  const r = S.execute(s, { type: 'move', from: { zone: 'tableau', index: 0 }, to: { zone: 'foundation', index: 3 } });
  assert.equal(r.ok, false);
  assert.ok(r.reason);
  assert.equal(s.state.invalid, 1);
  assert.equal(s.lastInvalid.reason, r.reason);
});

test('undo restores the exact prior state and counts itself', () => {
  const s = sess();
  const before = R.serialize(s.state);
  const acts = R.enumerateActions(s.state).filter(a => a.kind === 'move');
  S.execute(s, { type: 'move', from: acts[0].from, to: acts[0].to, count: acts[0].count });
  assert.notEqual(R.serialize(s.state), before);
  const r = S.execute(s, { type: 'undo' });
  assert.equal(r.ok, true);
  const restored = R.cloneState(JSON.parse(before));
  restored.turn += 1; // the undo command itself
  restored.undos += 1;
  assert.equal(R.serialize(s.state), R.serialize(restored));
  // undo underflow
  const s2 = sess();
  assert.equal(S.execute(s2, { type: 'undo' }).reason, 'nothing-to-undo');
});

test('Redo reapplies undone moves in order and a different move clears the branch', () => {
  const s = sess();
  const move = (col, cell, id) => ({ id, type: 'move', from: { zone: 'tableau', index: col }, to: { zone: 'cell', index: cell } });
  const cards = [R.topOfColumn(s.state, 0), R.topOfColumn(s.state, 1)];
  assert.ok(S.execute(s, move(0, 0, 'one')).ok);
  assert.ok(S.execute(s, move(1, 1, 'two')).ok);
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.equal(S.execute(s, { id: 'one', type: 'redo' }).reason, 'duplicate-command');
  assert.ok(S.execute(s, { id: 'redo-one', type: 'redo' }).ok);
  assert.deepEqual(s.state.cells.slice(0, 2), [cards[0], null]);
  assert.ok(S.execute(s, { id: 'redo-two', type: 'redo' }).ok);
  assert.deepEqual(s.state.cells.slice(0, 2), cards);
  assert.equal(s.state.moves, 2);
  assert.equal(s.state.undos, 1);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.equal(S.execute(s, move(1, 0, 'blocked')).reason, 'cell-occupied');
  assert.equal(s.redoStack.length, 1);
  assert.ok(S.execute(s, move(2, 1, 'branch')).ok);
  assert.equal(S.execute(s, { type: 'redo' }).reason, 'nothing-to-redo');
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
});

test('saved history can redo Collect after resuming and still supports Undo', () => {
  const tableau = [[0], ...Array.from({ length: 7 }, () => [])];
  for (let id = 1; id < 52; id++) tableau[1 + id % 7].push(id);
  const s = sess(42, { tableau });
  assert.ok(S.execute(s, { type: 'auto' }).ok);
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  const saved = JSON.parse(JSON.stringify({ state: S.snapshotOf(s), undo: s.undoStack, redo: s.redoStack, log: s.log }));
  const resumed = sess(42, { tableau });
  resumed.state = R.deserialize(saved.state);
  resumed.log = saved.log;
  S.restoreHistory(resumed, saved.undo, saved.redo);
  assert.ok(S.execute(resumed, { type: 'redo' }).ok);
  assert.deepEqual(resumed.state.foundations[0], [0]);
  assert.ok(S.execute(resumed, { type: 'undo' }).ok);
  assert.deepEqual(resumed.state.tableau[0], [0]);
  assert.ok(S.validateReplay(S.exportReplay(resumed)).ok);
});

test('automatic hints wait for idle time and only appear once per saved position', () => {
  const s = sess();
  const original = R.stateHash(s.state);
  assert.equal(S.automaticHint(s, 14999), null);
  s.hintIdleMs = 0; // Board input restarts the idle interval.
  assert.equal(S.automaticHint(s, 14999), null);
  assert.deepEqual(S.automaticHint(s, 1), { action: S.hint(s) });
  assert.equal(S.automaticHint(s, 15000), null);
  assert.equal(R.stateHash(s.state), original);
  const resumed = sess();
  S.restoreHintHistory(resumed, JSON.parse(JSON.stringify(s.hintedPositions)));
  assert.equal(S.automaticHint(resumed, 15000), null);
  assert.ok(S.execute(s, { type: 'move', from: { zone: 'tableau', index: 0 }, to: { zone: 'cell', index: 0 } }).ok);
  assert.equal(S.automaticHint(s, 14999), null);
  assert.ok(S.automaticHint(s, 1));
  assert.ok(S.execute(s, { type: 'undo' }).ok);
  assert.equal(S.automaticHint(s, 15000), null);
});

test('automatic hints defer to manual hints and tutorials, and detect a dead board', () => {
  const manual = sess();
  assert.equal(S.rememberHint(manual), true);
  assert.equal(S.automaticHint(manual, 15000), null);
  const lesson = require('../src/content.js').LESSONS[0];
  const tutorial = sess(42, { lesson: { def: lesson, stepIndex: 0 }, tableau: lesson.setup() });
  assert.equal(S.automaticHint(tutorial, 30000), null);
  const stalled = sess();
  const exposed = [1, 3, 5, 7, 9, 11, 14, 16, 18, 20, 22, 24];
  stalled.state.cells = exposed.slice(8);
  stalled.state.tableau = exposed.slice(0, 8).map(card => [card]);
  for (let card = 0; card < 52; card++) {
    if (!exposed.includes(card)) stalled.state.tableau[card % 8].unshift(card);
  }
  assert.equal(S.hint(stalled), null);
  assert.deepEqual(S.automaticHint(stalled, 15000), { action: null });
  assert.equal(S.automaticHint(stalled, 15000), null);
});

test('recovery returns the newest earlier verified board and a replay that wins', () => {
  const dead = sess().state;
  const exposed = [1, 3, 5, 7, 9, 11, 14, 16, 18, 20, 22, 24];
  dead.cells = exposed.slice(8);
  dead.tableau = exposed.slice(0, 8).map(card => [card]);
  for (let card = 0; card < 52; card++) {
    if (!exposed.includes(card)) dead.tableau[card % 8].unshift(card);
  }
  const earlier = sess().state;
  earlier.tableau = [[12], [25], [38], [51], [], [], [], []];
  earlier.foundations = Array.from({ length: 4 }, (_, suit) => Array.from({ length: 12 }, (_, rank) => suit * 13 + rank));
  assert.equal(Solver.recover(R.serialize(dead), []), null);
  const found = Solver.recover(R.serialize(dead), [R.serialize(earlier), R.serialize(earlier)]);
  assert.equal(found.undo, 1);
  assert.equal(found.incomplete, false);
  const end = found.commands.reduce((board, command) => R.applyCommand(board, command), earlier);
  assert.equal(end.status, 'won');
  assert.equal(earlier.status, 'active');
});

test('numbered deal 2 previews a short legal solution', () => {
  const opening = sess(R.numberedSeed(2), { dealId: '#2' }).state;
  const found = Solver.recover(R.serialize(opening), []);
  assert.equal(found.undo, 0);
  assert.ok(found.commands.length <= 100, `Expected a short preview, got ${found.commands.length} moves`);
  const end = found.commands.reduce((board, command) => {
    assert.equal(R.validateMove(board, command.from, command.to, command.count).ok, true);
    return R.applyCommand(board, command);
  }, opening);
  assert.equal(end.status, 'won');
});

test('rewinding several moves can be redone and keeps the canonical replay valid', () => {
  const s = sess();
  for (let col = 0; col < 3; col++) {
    assert.ok(S.execute(s, { type: 'move', from: { zone: 'tableau', index: col }, to: { zone: 'cell', index: col } }).ok);
  }
  const after = s.state.cells.slice();
  assert.equal(S.rewind(s, 2), true);
  assert.equal(s.state.moves, 1);
  assert.equal(s.redoStack.length, 2);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
  assert.ok(S.execute(s, { type: 'redo' }).ok);
  assert.ok(S.execute(s, { type: 'redo' }).ok);
  assert.deepEqual(s.state.cells, after);
  assert.ok(S.validateReplay(S.exportReplay(s)).ok);
});

test('replay envelope validates to the same final hash', () => {
  const s = sess(777);
  for (let i = 0; i < 60 && s.state.status === 'active'; i++) {
    const acts = R.enumerateActions(s.state).filter(a => a.kind === 'move');
    if (!acts.length) break;
    const a = acts[(i * 5) % acts.length];
    S.execute(s, { type: 'move', from: a.from, to: a.to, count: a.count });
    if (i % 3 === 2) S.execute(s, { type: 'undo' });
    if (i % 7 === 3) S.execute(s, { type: 'move', from: { zone: 'tableau', index: 0 }, to: { zone: 'foundation', index: 3 } }); // likely invalid; logged either way
  }
  const env = S.exportReplay(s);
  const v = S.validateReplay(env);
  assert.equal(v.ok, true, JSON.stringify(v.mismatches));
  assert.equal(v.finalHash, env.finalHash);
});

test('replay validation catches tampering', () => {
  const s = sess(777);
  const acts = R.enumerateActions(s.state).filter(a => a.kind === 'move');
  S.execute(s, { type: 'move', from: acts[0].from, to: acts[0].to, count: acts[0].count });
  const env = S.exportReplay(s);
  env.finalHash = 'deadbeef';
  assert.equal(S.validateReplay(env).ok, false);
  const env2 = S.exportReplay(sess(777));
  env2.commands.push({ type: 'move', from: { zone: 'cell', index: 0 }, to: { zone: 'cell', index: 1 }, count: 1 });
  assert.equal(S.validateReplay(env2).ok, false);
});

test('lesson steps advance on the required action', () => {
  const lesson = {
    def: {
      steps: [
        { text: 'park it', require: 'move-to-cell' },
        { text: 'done', require: null }
      ]
    },
    stepIndex: 0
  };
  const s = sess(42, { lesson });
  const acts = R.enumerateActions(s.state).filter(a => a.to.zone === 'cell');
  const events = [];
  S.on(s, (e) => events.push(e.type));
  S.execute(s, { type: 'move', from: acts[0].from, to: acts[0].to, count: 1 });
  // Text-only trailing steps are skipped automatically: 2 = done.
  assert.equal(s.lesson.stepIndex, 2);
  assert.ok(events.includes('lesson-step'));
});

test('hints come from the same legal-action API', () => {
  const s = sess(42);
  const h = S.hint(s);
  assert.ok(h);
  assert.equal(R.validateMove(s.state, h.from, h.to, h.count).ok, true);
});

test('tick accumulates integer authoritative time and can end a timed deal', () => {
  const s = sess(42, { constraints: { cellsAvailable: 4, moveLimit: null, timeLimitMs: 1000, noAuto: false } });
  S.execute(s, { type: 'tick', elapsedMs: 400.9 });
  assert.equal(s.state.elapsedMs, 400);
  S.execute(s, { type: 'tick', elapsedMs: 700 });
  assert.equal(s.state.status, 'lost');
  assert.equal(s.state.terminalReason, 'time-limit-exceeded');
});
