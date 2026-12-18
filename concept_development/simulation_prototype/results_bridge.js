// results_bridge.js — lets the exhibit's results screen (pi/static/display.js) run in a
// browser with no Pi, for results.html.
//
// display.js calls io() and listens for the Pi master's display events. This file
// defines a stand-in io() whose socket is fed from the BroadcastChannel that
// dashboard.js and the simulation already talk over, translating:
//
//   dashboard  params/state  -> nanoparticle_scanned, puzzle_loaded (state_reset on Reset)
//   dashboard  test          -> test_started
//   simulation stats         -> results_update   (merged across simulation windows)
//   simulation test_complete -> test_complete    (once every tissue under test is done)
//
// Exhibit mode never loads this file: the Pi serves display.js with the real Socket.IO.

(function () {
  const LIGAND_NAMES = ['Red', 'Blue', 'Green', 'Purple', 'Orange', 'Yellow'];
  const handlers = {};
  const fire = (event, data) => (handlers[event] || []).forEach(fn => fn(data));

  // The socket display.js gets back from io().
  const socket = {
    on(event, fn) { (handlers[event] = handlers[event] || []).push(fn); },
    emit() { /* join_display etc.: nothing to tell */ },
  };
  window.io = () => socket;

  let channel = null;
  let lastPuzzleJson = null;
  const statsByTissue = new Map(); // tissueIndex -> latest stat
  const windowsSeen = new Map();   // which-tissues key -> last time seen, to count windows
  let testing = false;
  let underTest = new Set();
  let doneTissues = new Set();

  const mergedStats = () =>
    [...statsByTissue.values()].sort((a, b) => a.tissueIndex - b.tissueIndex);

  function applyParams(msg) {
    if (msg.command === 'reset' || msg.command === 'restart') {
      testing = false;
      statsByTissue.clear();
      lastPuzzleJson = null;
      fire('state_reset', {});
    }
    if (msg.puzzle) {
      const json = JSON.stringify(msg.puzzle);
      if (json !== lastPuzzleJson) {
        lastPuzzleJson = json;
        fire('puzzle_loaded', { puzzle: msg.puzzle });
      }
    }
    if (Array.isArray(msg.ligandPositions)) {
      const positions = msg.ligandPositions.slice(0, 6);
      fire('nanoparticle_scanned', {
        ligandPositions: positions,
        colors: positions.map(p => LIGAND_NAMES[p] || 'None'),
        // On the exhibit this means "a puzzle card is in the reader".
        tagPresent: !!msg.puzzle,
      });
    }
  }

  function applyStats(stats) {
    if (!Array.isArray(stats) || stats.length === 0) return;
    for (const s of stats) {
      statsByTissue.set(s.tissueIndex, s);
      if (testing) underTest.add(s.tissueIndex);
    }
    const now = Date.now();
    windowsSeen.set(stats.map(s => s.tissueIndex).sort().join(','), now);
    for (const [k, t] of windowsSeen) if (now - t > 3000) windowsSeen.delete(k);
    fire('client_count', { count: windowsSeen.size });
    fire('results_update', { allStats: mergedStats() });
  }

  function applyTestComplete(finalStats) {
    if (!testing) return;
    applyStats(finalStats);
    (finalStats || []).forEach(s => doneTissues.add(s.tissueIndex));
    if ([...underTest].every(i => doneTissues.has(i))) {
      testing = false;
      fire('test_complete', { finalResults: mergedStats() });
    }
  }

  window.resultsBridge = {
    start() {
      if (typeof BroadcastChannel === 'undefined') {
        document.getElementById('connection-status').textContent =
          'This browser cannot link windows (no BroadcastChannel)';
        return;
      }
      channel = new BroadcastChannel('tdd-channel');
      channel.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.type === 'params' || msg.type === 'state') applyParams(msg);
        else if (msg.type === 'stats') applyStats(msg.stats);
        else if (msg.type === 'test') {
          testing = true;
          underTest = new Set();
          doneTissues = new Set();
          fire('test_started', {});
        } else if (msg.type === 'test_complete') applyTestComplete(msg.finalStats);
      };
      fire('connect');
      document.getElementById('connection-status').textContent =
        'Linked to this browser’s control panel and simulation windows';
      // Ask an already-open control panel for its current puzzle and ligands.
      channel.postMessage({ type: 'sync_request' });
    },
  };
})();
