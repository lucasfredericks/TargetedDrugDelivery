#!/usr/bin/env node
//
// validate_puzzles.js — check puzzle files against the exhibit's design intent before
// cards get printed.
//
//   node tools/validate_puzzles.js                        invariant check only (instant)
//   node tools/validate_puzzles.js --simulate             also run the real binding engine
//   node tools/validate_puzzles.js --simulate --what-if   also test proposed repairs
//   node tools/validate_puzzles.js --dir <path> --cells N
//   node tools/validate_puzzles.js --normalize 2.5       what DATA-level normalising would look like
//
// Cell.js already normalises expression internally (EXPRESSION_SCALING.normalizeExpression),
// so --normalize does not change the simulation. It rewrites the puzzle data before the
// invariant check, showing what the cards and authored numbers would become if the JSON
// were normalised too — which is what makes the card and the engine agree.
//
// Exits non-zero if any puzzle fails, so it can gate a print run.
//
// ---------------------------------------------------------------------------------
// THE DESIGN INTENT
//
//   Easy puzzle: exactly ONE colour where the tumour out-expresses every healthy
//     tissue by a clear margin. The expected solution is a uniform nanoparticle of
//     that colour; mixing in anything else should cost healthy tissue.
//
//   Hard puzzle: no colour has a clear margin, because healthy tissues also express
//     what the tumour does. The visitor must combine colours to hit the tumour while
//     limiting collateral damage.
//
// The failure this catches: TWO clear leaders. That hands the visitor two cost-free
// colours, so combining them is strictly better than either alone, and the easy/hard
// distinction collapses — every puzzle teaches "always mix". Binding acts on pairs of
// adjacent receptors, so a drug carrying two colours reaches (p_a + p_b)^2 of the
// membrane's binding sites instead of p_a^2, and that advantage is only balanced when
// the extra colour costs something somewhere.
//
// NOTE ON SIMULATION: --simulate drives the real Cell.js / BindingLogic.js, but p5's
// Perlin noise is replaced by a stand-in, and the particle model is simplified (one
// collision attempt per arrival, no deflection, fixed absorption delay, cells in
// isolation). Pass/fail verdicts are meaningful; absolute absorbed counts are not
// calibrated against the running app.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// --- args ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = n => argv.includes(n);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const DO_SIM = flag('--simulate');
const DO_WHATIF = flag('--what-if');
const CELLS = parseInt(opt('--cells', '10'), 10);
const PUZZLE_DIR = path.resolve(opt('--dir', path.join(__dirname, '..', '..', '..', 'pi', 'puzzles')));

const NORMALIZE = (() => {
  if (!flag('--normalize')) return null;
  const n = parseFloat(opt('--normalize', ''));
  return Number.isFinite(n) && n > 0 ? n : 2.5;
})();

// Scale every tissue's receptor vector to the same total.
//
// Binding depends only on r_c / sum(r), which this leaves EXACTLY unchanged -- so pair
// abundances, and therefore each tissue's affinity profile, are identical before and
// after. What does change is absolute receptor COUNT (round(r_c * maxReceptorsPerColor)),
// and through it cell radius, membrane resolution and receptor spacing. Any difference
// this makes to outcomes is a capacity effect, not a targeting one.
function normalisePuzzle(p, total) {
  for (const t of p.tissues) {
    const s = t.receptors.reduce((a, b) => a + b, 0);
    if (s > 0) t.receptors = t.receptors.map(v => (v * total) / s);
  }
}

const CLEAR_MARGIN = 0.25;        // clear lead in card units (absolute r_c)
// Same cut expressed as a membrane fraction. Totals average ~2.5 across the current
// puzzles, so 0.25 of card scale is ~0.10 of membrane fraction.
const CLEAR_MARGIN_NORM = 0.10;
const SKIP = new Set(['index.json']);

// --- invariant ----------------------------------------------------------------------

const tumorOf = p => p.tissues.find(t => /tumor|tumour/i.test(t.name));
const healthyOf = p => p.tissues.filter(t => !/tumor|tumour/i.test(t.name));

function analyse(puzzle) {
  const tumor = tumorOf(puzzle);
  const healthy = healthyOf(puzzle);
  if (!tumor || healthy.length === 0) return { error: 'no tumour tissue, or no healthy tissues' };

  const tumorSum = tumor.receptors.reduce((a, b) => a + b, 0) || 1;
  const leaders = [];
  for (let c = 0; c < 6; c++) {
    let worst = -Infinity, worstName = '-';
    for (const h of healthy) {
      const v = h.receptors[c] || 0;
      if (v > worst) { worst = v; worstName = h.name; }
    }
    // Two margins, because they can disagree:
    //   card   — absolute r_c, what a designer and a visitor read off the printed card
    //   engine — r_c / sum(r), the fraction of the membrane that is this colour, which
    //            is the only thing binding actually responds to
    // They coincide only when every tissue has the same total expression. Until then a
    // tissue with a high total looks more dominant on the card than it behaves.
    const margin = (tumor.receptors[c] || 0) - worst;
    let worstNorm = -Infinity, worstNormName = '-';
    for (const h of healthy) {
      const hs = h.receptors.reduce((a, b) => a + b, 0) || 1;
      const v = (h.receptors[c] || 0) / hs;
      if (v > worstNorm) { worstNorm = v; worstNormName = h.name; }
    }
    const marginNorm = (tumor.receptors[c] || 0) / tumorSum - worstNorm;
    if (margin > 0 || marginNorm > 0) {
      leaders.push({
        c, tumour: tumor.receptors[c] || 0, worst, worstName,
        margin, marginNorm, worstNormName,
        clear: marginNorm > CLEAR_MARGIN_NORM,          // engine decides
        clearOnCard: margin > CLEAR_MARGIN,
        misleading: (margin > CLEAR_MARGIN) !== (marginNorm > CLEAR_MARGIN_NORM)
      });
    }
  }
  leaders.sort((a, b) => b.margin - a.margin);

  const clear = leaders.filter(l => l.clear);
  let verdict, detail;
  if (clear.length === 1) {
    verdict = 'PASS';
    detail = `easy-conforming: one clear leader (c${clear[0].c})`;
  } else if (clear.length === 0) {
    verdict = 'PASS';
    detail = 'hard: no clear leader, diversity required';
  } else {
    verdict = 'FAIL';
    detail = `${clear.length} clear leaders (${clear.map(l => 'c' + l.c).join(', ')}) — mixing them is cost-free`;
  }

  // What the visitor would naively build: the tumour's tallest bar
  const naive = tumor.receptors.indexOf(Math.max(...tumor.receptors));

  return { tumor, healthy, leaders, clear, verdict, detail, naive,
           intended: clear.length === 1 ? clear[0].c : null,
           threshold: tumor.deathThreshold || 5 };
}

// --- simulation ---------------------------------------------------------------------
let engine = null;
function loadEngine() {
  if (engine) return engine;
  const SRC = path.join(__dirname, '..', 'src');

  global.window = global;
  global.TWO_PI = Math.PI * 2;
  global.map = (v, a, b, c, d) => c + ((v - a) / (b - a)) * (d - c);
  const h2 = (x, y) => {
    let h = (x | 0) * 374761393 + (y | 0) * 668265263;
    h = (h ^ (h >> 13)) * 1274126177;
    return ((h ^ (h >> 16)) >>> 0) / 4294967295;
  };
  const sm = t => t * t * (3 - 2 * t);
  global.noise = (x, y = 0) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const sx = sm(xf), sy = sm(yf);
    const a = h2(xi, yi), b = h2(xi + 1, yi), c = h2(xi, yi + 1), d = h2(xi + 1, yi + 1);
    return (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
  };
  global.colorForIndex = () => 0;

  require(path.join(SRC, 'constants.js'));
  require(path.join(SRC, 'Receptor.js'));
  require(path.join(SRC, 'Cell.js'));
  require(path.join(SRC, 'BindingLogic.js'));

  engine = {
    Cell: global.Cell,
    PHYSICS: global.PHYSICS_DEFAULTS,
    attempt: global.attemptNodeBinding,
    SPRITE: global.PHYSICS_DEFAULTS.particleSpriteSize
  };
  return engine;
}

const SIM = { frames: 600, dose: 0.3, absorbDelay: 30, settle: 400, radius: 65 };

function permute(a0) {
  const a = a0.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildEnsemble(receptors) {
  const { Cell, PHYSICS } = loadEngine();
  const out = [];
  for (let i = 0; i < CELLS; i++) {
    const cell = new Cell(600, 400, SIM.radius, 0.1 + i * 0.0137, receptors, true,
      { fill: [0], stroke: [0] });
    for (let f = 1; f <= SIM.settle; f++) cell.update(PHYSICS, f, null);
    out.push(cell);
  }
  return out;
}

function placeParticle(cell) {
  const { SPRITE } = loadEngine();
  const theta = Math.random() * Math.PI * 2;
  let best = null, bestD = Infinity;
  for (const pt of cell.shape) {
    let d = Math.abs(Math.atan2(pt.y - cell.cy, pt.x - cell.cx) - theta);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d < bestD) { bestD = d; best = pt; }
  }
  const ox = best.x - cell.cx, oy = best.y - cell.cy, olen = Math.hypot(ox, oy) || 1;
  return {
    x: best.x + (ox / olen) * SPRITE * 0.5,
    y: best.y + (oy / olen) * SPRITE * 0.5,
    angle: Math.random() * Math.PI * 2
  };
}

// Mean drugs absorbed per cell over one test
function absorbed(ensemble, ligands) {
  const { PHYSICS, attempt, SPRITE } = loadEngine();
  let total = 0;
  for (const cell of ensemble) {
    cell.resetBindings();
    let frame = 900000, carry = 0;
    const pending = [];
    for (let f = 0; f < SIM.frames; f++) {
      cell.update(PHYSICS, ++frame, null);
      for (let i = pending.length - 1; i >= 0; i--) {
        if (frame >= pending[i].release) {
          for (const r of pending[i].receptors) r.startRefractory();
          pending.splice(i, 1);
        }
      }
      carry += SIM.dose;
      while (carry >= 1) {
        carry -= 1;
        const res = attempt(placeParticle(cell), cell, permute(ligands), SPRITE);
        if (!res.success) continue;
        total++;
        const claimed = [];
        for (let j = 0; j < res.matchedCellNodes.length; j++) {
          const cn = res.matchedCellNodes[j], pn = res.matchedParticleNodes[j];
          cn.bound = true;
          cn.receptor1.bound = cn.receptor1.latched = true;
          cn.receptor1.latchedLigandColor = pn.color1;
          cn.receptor2.bound = cn.receptor2.latched = true;
          cn.receptor2.latchedLigandColor = pn.color2;
          claimed.push(cn.receptor1, cn.receptor2);
        }
        pending.push({ release: frame + SIM.absorbDelay, receptors: claimed });
      }
    }
  }
  return total / ensemble.length;
}

function candidateDrugs(a) {
  const drugs = [];
  const seen = new Set();
  const add = (label, lig, role) => {
    const key = lig.join(',');
    if (seen.has(key)) return;
    seen.add(key);
    drugs.push({ label, lig, role });
  };

  if (a.intended !== null) add(`uniform c${a.intended}`, Array(6).fill(a.intended), 'intended');
  add(`uniform c${a.naive} (tallest bar)`, Array(6).fill(a.naive), 'naive');

  // Mixes: the intended (or naive) colour plus the next two the tumour expresses most,
  // at several ratios. Designers reason in ratios ("4-5 red and the rest green"), so a
  // candidate set of only 3+3 can miss the intended solution entirely.
  const base = a.intended !== null ? a.intended : a.naive;
  const others = [...Array(6).keys()]
    .filter(c => c !== base)
    .sort((x, y) => a.tumor.receptors[y] - a.tumor.receptors[x])
    .slice(0, 2);
  for (const o of others) {
    for (const n of [1, 2, 3]) {
      const lig = Array(6 - n).fill(base).concat(Array(n).fill(o));
      add(`${6 - n}x c${base} + ${n}x c${o}`, lig, 'mix');
    }
  }
  return drugs;
}

function simulatePuzzle(a) {
  const ens = { tumour: buildEnsemble(a.tumor.receptors) };
  for (const h of a.healthy) ens[h.name] = buildEnsemble(h.receptors);

  const rows = [];
  for (const drug of candidateDrugs(a)) {
    const t = absorbed(ens.tumour, drug.lig);
    let worst = 0, worstName = '-';
    for (const h of a.healthy) {
      const v = absorbed(ens[h.name], drug.lig);
      if (v > worst) { worst = v; worstName = h.name; }
    }
    rows.push({
      ...drug, tumour: t, worst, worstName,
      kills: t >= a.threshold,
      harms: worst >= a.threshold,
      solves: t >= a.threshold && worst < a.threshold
    });
  }
  return rows;
}

// Two puzzle shapes need two different criteria:
//
//   EASY  — one clear leader AND it is the tumour's tallest bar. A visitor reading the
//           display picks that colour, so a uniform particle must solve it, and must not
//           be beaten by a mix. Otherwise the exhibit teaches "always mix" and the
//           easy/hard ramp collapses.
//
//   TRADEOFF — the tallest bar is not the safe answer, or no colour leads clearly. Here
//           mixing is the intended skill, so a mix solving is correct. What must NOT
//           happen is the naive tallest-bar pick succeeding, and something must solve.
function simVerdict(a, rows) {
  const problems = [];
  const naive = rows.find(r => r.role === 'naive');
  const intended = rows.find(r => r.role === 'intended');
  const mixes = rows.filter(r => r.role === 'mix');
  const isEasy = a.intended !== null && a.intended === a.naive;

  if (!rows.some(r => r.solves)) {
    problems.push('NO tested drug solves this puzzle — tumour never dies without collateral damage');
  }

  if (isEasy) {
    if (intended && !intended.kills) problems.push('the uniform answer does not kill the tumour');
    if (intended && intended.harms) problems.push(`the uniform answer damages ${intended.worstName}`);
    // Mixing must not be a free upgrade over the uniform answer
    const better = mixes.filter(m => m.solves && intended && m.tumour > intended.tumour * 1.2);
    if (better.length) {
      problems.push(`mixing beats the uniform answer for free (${better[0].label}: ` +
        `${better[0].tumour.toFixed(1)} vs ${intended.tumour.toFixed(1)} tumour, healthy still spared)` +
        ' — the visitor learns to always mix');
    }
  } else {
    if (naive && naive.solves) {
      problems.push('the naive tallest-bar pick solves it outright, so there is no tradeoff to discover');
    }
  }
  return problems;
}

// --- proposed repairs, applied IN MEMORY ONLY (never written to disk) ---------------
const WHAT_IF = {
  'Jada_very easy puzzle_01': {
    note: 'tumour c1 0.60 -> 0.15, leaving c0 the sole clear leader',
    apply: p => { tumorOf(p).receptors[1] = 0.15; }
  },
  'Jada_easy puzzle_02': {
    note: 'Heart c2 0.25 -> 0.50, leaving c4 the sole clear leader',
    apply: p => {
      const h = healthyOf(p).find(t => /heart/i.test(t.name));
      if (h) h.receptors[2] = 0.50;
    }
  }
};

// --- report -------------------------------------------------------------------------

function printLeaders(a) {
  for (const l of a.leaders) {
    console.log(`     c${l.c}: card +${l.margin.toFixed(3)} ${(l.clearOnCard ? 'CLEAR' : 'slim ')}` +
      `  engine +${l.marginNorm.toFixed(3)} ${(l.clear ? 'CLEAR' : 'slim ')}` +
      `  (tumour ${l.tumour.toFixed(2)} vs ${l.worstName.slice(0, 6)})` +
      (l.misleading ? '   <-- CARD MISLEADS' : ''));
  }
  const bad = a.leaders.filter(l => l.misleading);
  if (bad.length) {
    console.log(`     !! ${bad.length} colour(s) look different on the card than they behave.` +
      ' Normalising every tissue to the same total expression would remove this.');
  }
}

function printSim(a, rows) {
  console.log(`     ${'drug'.padEnd(26)} ${'tumour'.padStart(7)} ${'healthy'.padStart(8)}  outcome`);
  for (const r of rows) {
    const outcome = r.solves ? 'solves (tumour dies, healthy spared)'
      : r.kills ? `kills tumour BUT harms ${r.worstName}`
        : r.harms ? `fails to kill, harms ${r.worstName}`
          : 'nothing dies';
    console.log(`     ${(r.label + ` [${r.role}]`).padEnd(26)} ${r.tumour.toFixed(1).padStart(7)} ` +
      `${r.worst.toFixed(1).padStart(8)}  ${outcome}`);
  }
}

function main() {
  if (!fs.existsSync(PUZZLE_DIR)) {
    console.error(`puzzle directory not found: ${PUZZLE_DIR}`);
    process.exit(2);
  }
  const files = fs.readdirSync(PUZZLE_DIR).filter(f => f.endsWith('.json') && !SKIP.has(f)).sort();

  console.log(`Validating ${files.length} puzzles in ${PUZZLE_DIR}`);
  if (NORMALIZE) console.log(`NORMALISED: every tissue scaled to total expression ${NORMALIZE}`);
  console.log(`clear-margin threshold ${CLEAR_MARGIN}` +
    (DO_SIM ? `; simulating with ${CELLS} cells/tissue` : '; invariant only (pass --simulate for more)'));
  console.log('='.repeat(88));

  let failures = 0;

  for (const file of files) {
    let puzzle;
    try {
      puzzle = JSON.parse(fs.readFileSync(path.join(PUZZLE_DIR, file), 'utf8'));
    } catch (err) {
      console.log(`\n${file}\n  FAIL  unreadable: ${err.message}`);
      failures++;
      continue;
    }

    if (NORMALIZE) normalisePuzzle(puzzle, NORMALIZE);

    const a = analyse(puzzle);
    console.log(`\n${puzzle.id || file}`);
    if (a.error) { console.log(`  FAIL  ${a.error}`); failures++; continue; }

    const shape = (a.intended !== null && a.intended === a.naive) ? 'EASY (uniform answer)' : 'TRADEOFF (mixing required)';
    console.log(`  [${a.verdict}] ${a.detail}`);
    console.log(`  shape: ${shape}`);
    printLeaders(a);
    if (a.intended !== null && a.naive !== a.intended) {
      console.log(`     note: the tallest tumour bar is c${a.naive}, not the safe answer c${a.intended}`);
    }
    if (a.verdict === 'FAIL') failures++;

    if (DO_SIM) {
      const rows = simulatePuzzle(a);
      printSim(a, rows);
      const problems = simVerdict(a, rows);
      if (problems.length) {
        for (const p of problems) console.log(`     >> ${p}`);
        if (a.verdict !== 'FAIL') failures++;
      } else {
        console.log('     >> plays as designed');
      }
    }

    if (DO_WHATIF && WHAT_IF[puzzle.id]) {
      const w = WHAT_IF[puzzle.id];
      const patched = JSON.parse(JSON.stringify(puzzle));
      w.apply(patched);
      const pa = analyse(patched);
      console.log(`\n     WHAT-IF (in memory only, nothing written): ${w.note}`);
      console.log(`     [${pa.verdict}] ${pa.detail}`);
      printLeaders(pa);
      if (DO_SIM) {
        const rows = simulatePuzzle(pa);
        printSim(pa, rows);
        const problems = simVerdict(pa, rows);
        if (problems.length) for (const p of problems) console.log(`     >> still wrong: ${p}`);
        else console.log('     >> repair works: plays as designed');
      }
    }
  }

  console.log('\n' + '='.repeat(88));
  console.log(failures === 0
    ? `All ${files.length} puzzles pass.`
    : `${failures} of ${files.length} puzzles need attention.`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
