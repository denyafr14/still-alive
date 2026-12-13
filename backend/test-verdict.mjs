/* Offline exactness test: the Worker's verdict function against the
 * bundled samples. public/sample-checks.json stores, per sample, the raw
 * CoinGecko responses and the verdict verdict.py computed from them.
 * This test recomputes each verdict with worker.js and requires a
 * field-for-field match (tier, checklist, headline numbers, base rates).
 *
 * One deliberate exception: checked_at. Python stamps microseconds; JS
 * Dates carry milliseconds, so the recomputed stamp ends in "000Z" where
 * Python's may not. The test checks the format, not the exact digits.
 *
 * Run:  node backend/test-verdict.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { computeVerdict } from "./worker.js";

const here = dirname(fileURLToPath(import.meta.url));
const doc = JSON.parse(
  readFileSync(join(here, "..", "public", "sample-checks.json"), "utf8"));

let failures = 0;

function diff(path, expected, actual) {
  if (typeof expected !== typeof actual ||
      (expected === null) !== (actual === null) ||
      Array.isArray(expected) !== Array.isArray(actual)) {
    console.log(`  MISMATCH ${path}: expected ${JSON.stringify(expected)}, ` +
                `got ${JSON.stringify(actual)}`);
    failures++;
    return;
  }
  if (Array.isArray(expected)) {
    if (expected.length !== actual.length) {
      console.log(`  MISMATCH ${path}.length: expected ${expected.length}, ` +
                  `got ${actual.length}`);
      failures++;
    }
    expected.forEach((item, i) => diff(`${path}[${i}]`, item, actual[i]));
    return;
  }
  if (expected !== null && typeof expected === "object") {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of keys) {
      if (!(key in expected) || !(key in actual)) {
        console.log(`  MISMATCH ${path}.${key}: present in one side only ` +
                    `(expected ${JSON.stringify(expected[key])}, ` +
                    `got ${JSON.stringify(actual[key])})`);
        failures++;
      } else {
        diff(`${path}.${key}`, expected[key], actual[key]);
      }
    }
    return;
  }
  if (expected !== actual) {
    console.log(`  MISMATCH ${path}: expected ${JSON.stringify(expected)}, ` +
                `got ${JSON.stringify(actual)}`);
    failures++;
  }
}

for (const sample of doc.samples) {
  const expected = sample.verdict;
  const actual = computeVerdict(
    sample.mint, sample.raw.token, sample.raw.pools, sample.raw.info,
    new Date(expected.checked_at),
    sample.raw.top_holders ?? null, sample.raw.rpc ?? null);
  console.log(`${sample.label} (${sample.mint.slice(0, 8)}…): ` +
              `expected ${expected.status}, got ${actual.status}`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?Z$/
        .test(actual.checked_at)) {
    console.log(`  MISMATCH checked_at format: ${actual.checked_at}`);
    failures++;
  }
  const { checked_at: _expectedAt, ...expectedRest } = expected;
  const { checked_at: _actualAt, ...actualRest } = actual;
  diff("verdict", expectedRest, actualRest);
}

if (failures > 0) {
  console.log(`FAIL: ${failures} mismatch(es)`);
  process.exit(1);
}
console.log(`PASS: ${doc.samples.length} sample verdicts match ` +
            `verdict.py field-for-field`);
