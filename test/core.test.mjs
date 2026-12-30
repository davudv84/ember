// Checks that the browser's arithmetic (web/core.js) reproduces the Python pipeline's counts exactly.
// Run: npm test
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { classify, countsAt, decodeScene, histograms, scoresOf } from "../web/core.js";

const data = new URL("../web/data/", import.meta.url);
const M = JSON.parse(await readFile(new URL("manifest.json", data)));

test("manifest sanity", () => {
  assert.equal(M.scenes.length, 120);
  assert.equal(M.ha_per_pixel, 0.09);
  assert.equal(M.summary.model.threshold, 128);
  // Pooled counts are the sum of the per-scene counts.
  for (const m of ["model", "nbr"])
    for (const k of ["tp", "fp", "fn", "tn"])
      assert.equal(M.scenes.reduce((a, s) => a + s[m][k], 0), M.summary[m].counts[k], `${m}.${k}`);
  // Pooled histograms give the same counts at the default threshold.
  for (const m of ["model", "nbr"])
    assert.deepEqual(countsAt(M.summary[m].hist_pos, M.summary[m].hist_neg, M.summary[m].threshold), M.summary[m].counts);
  // Our card-protocol figure equals the official harness to float32 precision.
  assert.ok(Math.abs(M.model.card_protocol.scores.iou - M.model.official_harness_iou) < 1e-7);
});

for (const f of M.featured) {
  test(`scene ${f.id} recounts to the pipeline's numbers`, async () => {
    const buf = await readFile(new URL(f.file, data));
    const S = await decodeScene(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    assert.equal(S.nValid, f.valid);
    assert.equal(S.observed.reduce((a, b) => a + b, 0), f.observed);
    for (const [m, score] of [["model", S.model], ["nbr", S.nbr]]) {
      const t = M.summary[m].threshold, c = classify(score, t, S).counts;
      assert.deepEqual(c, f[m], m);
      const h = histograms(score, S);
      assert.deepEqual(countsAt(h.pos, h.neg, t), f[m], m + " via histogram");
      assert.equal(c.tp + c.fp + c.fn + c.tn, f.valid);
      assert.equal(c.tp + c.fn, f.ref_burned);
    }
    const s = scoresOf(f.model);
    assert.ok(s.iou >= 0 && s.iou <= 1);
  });
}
