'use strict';
/*
 * Open Cells — offline content validator (spec §2: prove basic legality,
 * reachable goals, absence of soft locks).
 *
 *   node tools/validate.js            validate all content (parallel, streaming)
 *   node tools/validate.js --rescue   also find replacement seeds for any
 *                                     unproven deal (parallel candidate scan)
 *   node tools/validate.js --practice-pool       write verified Practice seeds
 *   node tools/validate.js --check-practice-pool recheck every published seed
 *   add --bakers, --seahaven or --eight-off to select that table's catalog
 *
 * Solver: iterative DFS with a transposition table. Safe auto-collects are
 * forced (no branching). Empty columns are interchangeable — only one empty
 * target is ever branched on.
 */
const R = require('../src/rules.js');
const Solver = require('../src/solver.js');
const C = require('../src/content.js');
const { Worker, isMainThread, workerData, parentPort } = require('worker_threads');
const os = require('os');
const { readFileSync, writeFileSync } = require('fs');
const { join } = require('path');

const NODE_CAP = 200000;

// ---------------------------------------------------------------- solver core

function solvable(seed, constraints, cap) {
  return Solver.solve(R.createState({ seed, constraints }), cap || NODE_CAP);
}

// A move-limited deal is proven by exhibiting a solution within the limit.
// DFS solutions are long, so first try with the limit binding; if that fails,
// relax the limit and check the witness solution's length.
function proveDeal(seed, constraints, cap) {
  const direct = solvable(seed, constraints, cap);
  if (direct.ok) return direct;
  if (Number.isInteger(constraints.moveLimit)) {
    const relaxed = Object.assign({}, constraints, { moveLimit: null });
    const r = solvable(seed, relaxed, cap);
    if (r.ok && r.movesUsed <= constraints.moveLimit) {
      return { ok: true, nodes: r.nodes, movesUsed: r.movesUsed, viaWitness: true };
    }
  }
  return direct;
}

// ---------------------------------------------------------------- worker side

if (!isMainThread) {
  const t = workerData;
  const r = proveDeal(t.seed, t.constraints, t.cap);
  delete r.commands;
  parentPort.postMessage({ jobId: t.jobId, result: r });
  return;
}

// ---------------------------------------------------------------- main side

function validateLesson(ls) {
  const S = require('../src/session.js');
  function fresh() {
    return S.createSession({
      seed: 1, dealId: ls.id, tableau: ls.setup(),
      constraints: { cellsAvailable: 4, moveLimit: null, timeLimitMs: null, noAuto: false },
      lesson: { def: ls, stepIndex: 0 }
    });
  }
  function matches(step, a) {
    if (step.require === 'auto') return a.kind === 'auto';
    if (a.kind !== 'move') return false;
    if (step.require === 'move-to-cell') return a.to.zone === 'cell';
    if (step.require === 'move-from-cell') return a.from.zone === 'cell';
    if (step.require === 'move-to-tableau') return a.to.zone === 'tableau' && a.from.zone !== 'cell';
    if (step.require === 'move-to-foundation') return a.to.zone === 'foundation';
    if (step.require === 'move-sequence') return a.count > 1;
    return false;
  }
  // DFS over the lesson's required steps: the first matching action is not
  // always the intended one, so backtrack over alternatives.
  function dfs(session, depth) {
    if (depth > 12) return false;
    const idx = session.lesson.stepIndex;
    if (idx >= ls.steps.length) return true;
    const step = ls.steps[idx];
    if (!step.require) { session.lesson.stepIndex++; return dfs(session, depth); }
    const options = R.enumerateActions(session.state).filter(a => matches(step, a));
    for (const a of options) {
      const clone = S.createSession({
        seed: 1, dealId: ls.id, tableau: ls.setup(),
        constraints: { cellsAvailable: 4, moveLimit: null, timeLimitMs: null, noAuto: false },
        lesson: { def: ls, stepIndex: idx }
      });
      clone.state = R.cloneState(session.state);
      clone.lesson.stepIndex = idx;
      S.execute(clone, a.kind === 'auto' ? { type: 'auto' } : { type: 'move', from: a.from, to: a.to, count: a.count });
      if (clone.lesson.stepIndex > idx && dfs(clone, depth + 1)) return true;
    }
    return false;
  }
  const okLesson = dfs(fresh(), 0);
  return { ok: okLesson, step: -1, require: okLesson ? null : 'path' };
}

// Generic worker pool: jobs { jobId, seed, constraints } -> results.
function makePool(size) {
  const queue = [];
  const callbacks = new Map();
  let active = 0;
  function pump() {
    while (active < size && queue.length) {
      const job = queue.shift();
      active++;
      const w = new Worker(__filename, { workerData: job });
      w.once('message', (m) => {
        active--;
        w.terminate();
        const cb = callbacks.get(m.jobId);
        callbacks.delete(m.jobId);
        if (cb) cb(m.result);
        pump();
      });
      w.once('error', (e) => {
        active--;
        const cb = callbacks.get(job.jobId);
        callbacks.delete(job.jobId);
        if (cb) cb({ ok: false, nodes: -1, error: String(e) });
        pump();
      });
    }
  }
  return {
    run(job) {
      return new Promise((resolve) => {
        callbacks.set(job.jobId, resolve);
        queue.push(job);
        pump();
      });
    }
  };
}

async function practicePool(check, table) {
  const file = join(__dirname, '..', 'assets', `${table}-winnable.json`);
  const count = { practice: 256, bakers: 128, seahaven: 64, 'eight-off': 128 }[table];
  const cap = 3500;
  // A solution with three cells and no Collect also works on both four-cell desks.
  const standardStrict = C.PRACTICE_DIFFICULTIES.find(d => d.id === 'strict').constraints;
  const modifiers = { practice: {}, bakers: { build: 'same-suit' }, seahaven: { layout: 'seahaven' }, 'eight-off': { layout: 'eight-off' } };
  const strict = { ...standardStrict, ...modifiers[table] };
  const name = { practice: 'Practice', bakers: "Baker's Game", seahaven: 'Seahaven Towers', 'eight-off': 'Eight Off' }[table];
  const pool = makePool(2);
  const prove = (seed, jobId) => pool.run({ seed, jobId, constraints: strict, cap }).then(result => {
    if (result.error) throw new Error(result.error);
    return result.ok;
  });
  if (check) {
    const seeds = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(seeds) || seeds.length !== count || new Set(seeds).size !== count ||
        !seeds.every(seed => Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff)) {
      throw new Error('Invalid winnable Practice seed catalog');
    }
    const proven = await Promise.all(seeds.map(prove));
    const unproven = seeds.filter((seed, i) => !proven[i]);
    if (unproven.length) throw new Error('Unverified Practice seeds: ' + unproven.join(', '));
    console.log(`Verified all ${count} ${name} seeds under Strict rules.`);
    return;
  }
  const seeds = [];
  const tried = new Set();
  for (let first = 0; first < 8192 && seeds.length < count; first += 32) {
    const batch = [];
    for (let i = first; i < first + 32; i++) {
      const seed = R.hashString(`open-cells/${table}/winnable/v1/${i}`) || 1;
      if (!tried.has(seed)) { tried.add(seed); batch.push(seed); }
    }
    const proven = await Promise.all(batch.map((seed, i) => prove(seed, first + i)));
    for (let i = 0; i < batch.length && seeds.length < count; i++) {
      if (proven[i]) seeds.push(batch[i]);
    }
  }
  if (seeds.length !== count) throw new Error(`Found only ${seeds.length} winnable Practice seeds.`);
  writeFileSync(file, JSON.stringify(seeds) + '\n');
  console.log(`Wrote ${count} ${name} seeds proven under Strict rules.`);
}

async function main() {
  const table = ['bakers', 'seahaven', 'eight-off'].find(name => process.argv.includes(`--${name}`)) || 'practice';
  if (process.argv.includes('--check-practice-pool')) return practicePool(true, table);
  if (process.argv.includes('--practice-pool')) return practicePool(false, table);
  const doRescue = process.argv.includes('--rescue');
  const pool = makePool(Math.min(os.cpus().length, 16));

  // Lessons: in-process (setup closures can't cross worker boundaries).
  let failures = 0;
  for (const ls of C.LESSONS) {
    const r = validateLesson(ls);
    console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${ls.id} (lesson${r.ok ? '' : ', step ' + r.step + ' "' + r.require + '" not performable'})`);
    if (!r.ok) failures++;
  }

  const deals = [];
  for (const st of C.JOURNEY) deals.push({ id: st.id, seed: st.seed, constraints: st.constraints, prefix: 'open-cells/journey/' + st.n });
  for (const ch of C.CHALLENGES) deals.push({ id: ch.id, seed: C.challengeSeed(ch), constraints: ch.constraints, prefix: 'open-cells/challenge/' + ch.id });
  for (let d = -1; d <= 1; d++) {
    const info = C.dailyInfo(new Date(Date.now() + d * 86400000));
    deals.push({ id: info.id, seed: info.seed, constraints: info.constraints, prefix: null }); // daily seeds immutable
  }

  console.log(`validating ${deals.length} deals (node cap ${NODE_CAP})…`);
  const pending = deals.map((t, i) =>
    pool.run({ jobId: 'd' + i, seed: t.seed, constraints: t.constraints }).then(r => {
      t.result = r;
      console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${t.id} seed=${t.seed} nodes=${r.nodes}`);
    })
  );
  await Promise.all(pending);

  const failed = deals.filter(t => !t.result.ok);
  const patch = {};
  if (failed.length && doRescue) {
    // Rescue candidates get a small node cap: a deal this solver can prove
    // quickly is a good authored seed. More salts compensate for the cap.
    const RESCUE_CAP = 40000;
    const SALTS = 160;
    console.log(`\nrescuing ${failed.length} deals (cap ${RESCUE_CAP}, ${SALTS} salts each, parallel)…`);
    await Promise.all(failed.filter(t => t.prefix).map(async (t) => {
      // First salt that proves solvable wins.
      const results = await Promise.all(
        Array.from({ length: SALTS }, (_, s) => {
          const seed = R.hashString(t.prefix + '/alt-' + s);
          return pool.run({ jobId: t.id + '/r' + s, seed, constraints: t.constraints, cap: RESCUE_CAP })
            .then(r => ({ seed, r }));
        })
      );
      const best = results.find(x => x.r.ok);
      if (best) { patch[t.id] = best.seed; console.log(`  rescued ${t.id} -> ${best.seed} (nodes=${best.r.nodes})`); }
      else console.log(`  NO RESCUE for ${t.id} in ${SALTS} candidates`);
    }));
  }

  for (const t of failed) if (!patch[t.id]) failures++;
  const total = deals.length + C.LESSONS.length;
  console.log(`\n${total - failures}/${total} content items proven.`);
  if (Object.keys(patch).length) {
    console.log('\nSeed patch (bake into src/content.js):');
    console.log(JSON.stringify(patch, null, 2));
  }
  process.exit(failures ? (Object.keys(patch).length === failed.filter(t => t.prefix).length ? 2 : 1) : 0);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
