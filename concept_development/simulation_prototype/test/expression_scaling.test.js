// expression_scaling.test.js — pins the contract of EXPRESSION_SCALING.normalizeExpression.
//
// Run:  node test/expression_scaling.test.js   (from concept_development/simulation_prototype)
//
// The whole point of normalising is that it changes CAPACITY without changing TARGETING.
// These tests assert both halves: colour shares (which is all binding responds to) are
// preserved exactly, while receptor count, radius and membrane resolution become
// independent of however large the authored concentrations happened to be.

const assert = require('node:assert');
const path = require('node:path');
const SRC = path.join(__dirname, '..', 'src');

global.window = global;
global.TWO_PI = Math.PI * 2;
global.map = (v, a, b, c, d) => c + ((v - a) / (b - a)) * (d - c);
global.noise = () => 0.5;              // circular cells: geometry only, no shape noise
global.colorForIndex = () => 0;

require(path.join(SRC, 'constants.js'));
require(path.join(SRC, 'Receptor.js'));
require(path.join(SRC, 'Cell.js'));

const { Cell, EXPRESSION_SCALING } = global;
const PALETTE = { fill: [0], stroke: [0] };
const BASE_R = 65;

const make = r => new Cell(0, 0, BASE_R, 0.4, r, false, PALETTE);
const sum = r => r.reduce((a, b) => a + b, 0);
const shares = r => { const s = sum(r); return r.map(v => v / s); };

function withNormalisation(on, fn) {
  const prev = EXPRESSION_SCALING.normalizeExpression;
  EXPRESSION_SCALING.normalizeExpression = on;
  try { return fn(); } finally { EXPRESSION_SCALING.normalizeExpression = prev; }
}

const results = [];
const test = (name, fn) => {
  try { fn(); results.push({ name, ok: true }); }
  catch (err) { results.push({ name, ok: false, err }); }
};

// Real tissues from Jada_very easy puzzle_02 — totals 1.58 to 4.00
const LOW  = [0.14, 0.122, 0.253, 0.674, 0.317, 0.077];   // sum 1.58
const HIGH = [0.959, 0.157, 0.799, 0.499, 0.9, 0.687];    // sum 4.00
const MID  = [0.406, 0.896, 0.658, 0.043, 0.275, 0.279];  // sum 2.56

test('colour shares survive normalisation exactly', () => {
  withNormalisation(true, () => {
    for (const raw of [LOW, HIGH, MID]) {
      const cell = make(raw);
      const before = shares(raw);
      const after = shares(cell.receptorConcentrations);
      for (let i = 0; i < 6; i++) {
        assert.ok(Math.abs(before[i] - after[i]) < 1e-12,
          `share of c${i} moved: ${before[i]} -> ${after[i]}`);
      }
    }
  });
});

test('receptor count and radius no longer track total expression', () => {
  withNormalisation(true, () => {
    const cells = [LOW, HIGH, MID].map(make);
    const counts = cells.map(c => c.receptors.length);
    const radii = cells.map(c => c.radius);
    // Rounding to whole receptors leaves at most a receptor or two of slack
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 2,
      `receptor counts still spread: ${counts.join(', ')}`);
    assert.ok(Math.max(...radii) - Math.min(...radii) < 0.5,
      `radii still spread: ${radii.map(r => r.toFixed(2)).join(', ')}`);
  });
});

test('without normalisation the spread is large (guards against a vacuous test)', () => {
  withNormalisation(false, () => {
    const counts = [LOW, HIGH, MID].map(r => make(r).receptors.length);
    assert.ok(Math.max(...counts) - Math.min(...counts) > 10,
      `expected a wide spread when scaling by expression, got ${counts.join(', ')}`);
  });
});

test('proportional tissues are indistinguishable once normalised', () => {
  withNormalisation(true, () => {
    const a = make(MID);
    const b = make(MID.map(v => v * 2.5));     // same ratios, 2.5x the magnitude
    assert.strictEqual(a.receptors.length, b.receptors.length);
    assert.ok(Math.abs(a.radius - b.radius) < 1e-9);
    assert.strictEqual(a.numShapePoints, b.numShapePoints);
  });
});

test('normalised total lands on the configured target', () => {
  withNormalisation(true, () => {
    for (const raw of [LOW, HIGH, MID]) {
      const cell = make(raw);
      assert.ok(Math.abs(cell.totalExpression - EXPRESSION_SCALING.normalizedTotal) < 1e-9,
        `total ${cell.totalExpression} != ${EXPRESSION_SCALING.normalizedTotal}`);
    }
  });
});

test('rawConcentrations preserves what the puzzle file specified', () => {
  withNormalisation(true, () => {
    const cell = make(HIGH);
    assert.deepStrictEqual(cell.rawConcentrations, HIGH);
    assert.notDeepStrictEqual(cell.receptorConcentrations, HIGH);
  });
});

test('updateConcentrations normalises the same way as the constructor', () => {
  withNormalisation(true, () => {
    const viaCtor = make(HIGH);
    const viaUpdate = make(LOW);
    viaUpdate.updateConcentrations(HIGH, BASE_R);
    assert.strictEqual(viaUpdate.receptors.length, viaCtor.receptors.length);
    assert.ok(Math.abs(viaUpdate.radius - viaCtor.radius) < 1e-9);
    assert.deepStrictEqual(viaUpdate.rawConcentrations, HIGH);
  });
});

test('an all-zero tissue does not divide by zero', () => {
  withNormalisation(true, () => {
    const cell = make([0, 0, 0, 0, 0, 0]);
    assert.strictEqual(cell.receptors.length, 0);
    assert.ok(Number.isFinite(cell.radius) && cell.radius > 0);
    assert.ok(Number.isFinite(cell.totalExpression));
  });
});

let failed = 0;
for (const r of results) {
  if (r.ok) console.log(`  PASS  ${r.name}`);
  else { failed++; console.log(`  FAIL  ${r.name}`); console.log(`        ${r.err.message}`); }
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
