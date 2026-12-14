/* Shared offline and in-game Open Cells solution search. */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./rules.js'));
  else global.OCSolver = factory(global.OCRules);
})(typeof self !== 'undefined' ? self : globalThis, function (R) {
  'use strict';

  function canonKey(s) {
    const cells = s.cells.filter(x => x !== null).sort((a, b) => a - b);
    const cols = s.tableau.map(c => c.join(',')).sort();
    return JSON.stringify([cells, s.foundations.map(f => f.length), cols]);
  }

  function forcedAuto(s, commands) {
    if (s.constraints.noAuto) return s; // noAuto deals: nothing is forced
    let cur = s;
    for (;;) {
      if (cur.status !== 'active') return cur; // terminal states reject moves
      const moves = R.findSafeAutoMoves(cur);
      if (!moves.length) return cur;
      let applied = false;
      for (const m of moves) {
        const v = R.validateMove(cur, m.from, m.to, 1);
        if (v.ok) {
          const command = { type: 'move', from: m.from, to: m.to, count: 1 };
          cur = R.applyCommand(cur, command);
          commands.push(command);
          applied = true;
        }
      }
      if (!applied) return cur; // no progress possible (e.g. limit reached) — stop
    }
  }

  function orderedMoves(s, allEmptySources) {
    const acts = R.enumerateActions(s).filter(a => a.kind === 'move');
    let emptyTarget;
    const out = [];
    for (const a of acts) {
      if (a.to.zone === 'tableau' && s.tableau[a.to.index].length === 0) {
        if (emptyTarget !== undefined && (!allEmptySources || a.to.index !== emptyTarget)) continue;
        emptyTarget = a.to.index; // empty targets are interchangeable
      }
      let score = 0;
      if (a.to.zone === 'foundation') score = 100;
      else if (a.to.zone === 'tableau' && s.tableau[a.to.index].length > 0) score = 60 + a.count * 2;
      else if (a.to.zone === 'tableau') score = a.count > 1 ? 40 + a.count : 25;
      else score = 5;
      if (a.from.zone === 'cell') score += 15;
      if (a.to.zone === 'tableau' && s.tableau[a.to.index].length === 0 &&
          a.from.zone === 'tableau' && a.count < s.tableau[a.from.index].length) score += 10;
      out.push({ a, score });
    }
    out.sort((x, y) => y.score - x.score);
    return out.map(x => x.a);
  }

  function solve(state, cap, progress, allEmptySources = false) {
    const first = [];
    const start = forcedAuto(state, first);
    if (start.status === 'won') return { ok: true, nodes: 0, movesUsed: start.moves, commands: first };

    const seen = new Map([[canonKey(start), start.moves]]);
    const limited = Number.isInteger(start.constraints.moveLimit);
    const stack = [{ s: start, moves: orderedMoves(start, allEmptySources), next: 0, commands: first }];
    let nodes = 0;
    while (stack.length) {
      if (nodes++ > cap) return { ok: false, nodes, capped: true };
      if (progress && nodes % 128 === 0) progress(nodes);
      const frame = stack[stack.length - 1];
      if (frame.next >= frame.moves.length) { stack.pop(); continue; }
      const a = frame.moves[frame.next++];
      const commands = [{ type: 'move', from: a.from, to: a.to, count: a.count }];
      let next = R.applyCommand(frame.s, commands[0]);
      if (next.status === 'active') next = forcedAuto(next, commands);
      if (next.status === 'won') {
        return { ok: true, nodes, movesUsed: next.moves, commands: stack.flatMap(entry => entry.commands).concat(commands) };
      }
      if (next.status !== 'active') continue;
      const key = canonKey(next);
      if (seen.has(key) && (!limited || seen.get(key) <= next.moves)) continue;
      seen.set(key, next.moves);
      stack.push({ s: next, moves: orderedMoves(next, allEmptySources), next: 0, commands });
    }
    return { ok: false, nodes };
  }

  function previewScore(state, moves) {
    const home = state.foundations.map(foundation => foundation.length);
    let score = home.reduce((total, count) => total + count, 0) * 10;
    score += 4 * R.emptyColumnCount(state) + 2 * R.freeCellCount(state);
    for (const column of state.tableau) {
      score += 2 * R.orderedRunLength(column, state.constraints.build);
      column.forEach((card, index) => {
        if (R.rankOf(card) === home[R.suitOf(card)] + 1) score -= column.length - 1 - index;
      });
    }
    return score - moves;
  }

  // Improve long proofs with a separate bounded search that favors progress over depth.
  // The original proof is usable even when the shorter search runs out of work.
  function shorten(state, proof, onProgress) {
    if (proof.length <= 200) return proof;
    const first = [];
    const start = forcedAuto(state, first);
    let frontier = [{ state: start, commands: first, previous: null, length: first.length }];
    const seen = new Map([[canonKey(start), first.length]]);
    let attempts = 0;
    while (frontier.length) {
      const next = new Map();
      for (const parent of frontier) {
        for (const action of orderedMoves(parent.state, true)) {
          if (++attempts > 12000) return proof;
          if (onProgress && attempts % 128 === 0) onProgress(attempts);
          const commands = [{ type: 'move', from: action.from, to: action.to, count: action.count }];
          const board = forcedAuto(R.applyCommand(parent.state, commands[0]), commands);
          const length = parent.length + commands.length;
          if (length >= proof.length || length > 200) continue;
          if (board.status === 'won') {
            const batches = [commands];
            for (let node = parent; node; node = node.previous) batches.push(node.commands);
            return batches.reverse().flat();
          }
          if (board.status !== 'active') continue;
          const key = canonKey(board);
          if (Math.min(seen.get(key) ?? Infinity, next.get(key)?.length ?? Infinity) <= length) continue;
          next.set(key, { state: board, commands, previous: parent, length, score: previewScore(board, length) });
        }
      }
      const best = [...next].sort((a, b) => b[1].score - a[1].score).slice(0, 8);
      frontier = best.map(([key, candidate]) => {
        seen.set(key, candidate.length);
        return candidate;
      });
    }
    return proof;
  }

  // Search the newest snapshot first. Reserve the last pass for the earliest
  // available position when the overall exploration budget is reached.
  function recover(current, history, onProgress) {
    const states = [current].concat(history);
    const total = 65000;
    let nodes = 0;
    let incomplete = false;
    for (let undo = 0; undo < states.length; undo++) {
      if (nodes > total - 3500 && undo < states.length - 1) {
        incomplete = true;
        undo = states.length - 1;
      }
      const state = R.deserialize(states[undo]);
      const cap = states.length === 1 || undo === states.length - 1 ? 12000 : 3500;
      const progress = onProgress && (n => onProgress(nodes + n));
      let result = solve(state, cap, progress);
      if (!result.ok && result.nodes > 1 && nodes <= total - cap) {
        nodes += result.nodes;
        result = solve(state, cap, progress, true);
      }
      nodes += result.nodes;
      if (onProgress) onProgress(nodes);
      if (result.ok) {
        const commands = shorten(state, result.commands, progress);
        return { undo, commands, incomplete };
      }
      incomplete ||= Boolean(result.capped);
    }
    return null;
  }

  return { solve, recover };
});
