// Checks the guide's logic (web/flow.js) against the real data: the first interaction, changing examples,
// resetting, deep links and the spot sentences. Run: npm test
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { classify, decodeScene } from "../web/core.js";
import { STEPS, VIEW, initial, neighbour, parseHash, reduce, slug, spot, story, toHash } from "../web/flow.js";

const data = new URL("../web/data/", import.meta.url);
const M = JSON.parse(await readFile(new URL("manifest.json", data)));
const route = (s, patch) => reduce(s, { type: "route", route: { scene: s.scene, step: s.step, sheet: s.sheet, ...patch } }, M);
async function countsOf(f, method = "model", t = M.summary[method].threshold) {
  const buf = await readFile(new URL(f.file, data));
  const S = await decodeScene(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return classify(method === "model" ? S.model : S.nbr, t, S).counts;
}

test("first interaction: one tap reveals the estimate and says the live result in plain words", async () => {
  const s0 = initial(M), f = M.featured[0];
  assert.equal(toHash(s0, M), "#/");
  assert.deepEqual(VIEW[s0.step], [0, 0, 0], "opens on the untouched photo");
  assert.equal(story("photo", f.model, f).head, "Where did the wildfire burn?");

  const s1 = route(s0, parseHash(toHash({ ...s0, step: "estimate" }, M), M)); // what the primary button links to
  assert.equal(s1.step, "estimate");
  assert.deepEqual(VIEW.estimate, [0, 1, 0], "the estimate sits on the natural image, not the infrared one");
  const live = await countsOf(f);
  assert.deepEqual(live, f.model, "live recount equals the pipeline");
  const t = story("estimate", live, f);
  assert.equal(t.head, "The AI marked about 62\u00a0km² as burned in this image.");
  assert.match(t.body, /6,244 hectares/);
  assert.match(t.body, /^That is 26% of this picture, or 6,244 hectares\.$/);
  assert.match(t.scope, /inside this picture only, not the size of the whole fire/);
});

test("the sentence follows the threshold and the method", async () => {
  const f = M.featured[0];
  const strict = story("estimate", await countsOf(f, "model", 200), f);
  assert.equal(strict.head, "The AI marked about 59\u00a0km² as burned in this image.");
  const rule = story("estimate", await countsOf(f, "nbr"), f, "nbr");
  assert.match(rule.head, /^The simple infrared rule marked about 42\skm²/);
});

test("South Carolina: about 52\u00a0km² marked, a poor match, and the miss is named", () => {
  const f = M.featured.find((x) => x.state === "South Carolina");
  assert.equal(story("estimate", f.model, f).head, "The AI marked about 52\u00a0km² as burned in this image.");
  const c = story("check", f.model, f);
  assert.equal(c.head, "A poor match: 4%");
  assert.match(c.diff, /the AI marked 49\skm² that the reference map leaves out/);
  assert.match(c.caveat, /reference map can be wrong too/);
  assert.equal(c.legend.length, 3);
});

test("every location tells a consistent story at every step", () => {
  for (const f of M.featured)
    for (const step of STEPS) {
      const t = story(step, f.model, f);
      assert.ok(t.head && !/NaN|undefined/.test(JSON.stringify(t)), `${f.id} ${step}`);
    }
  const half = M.featured.find((f) => f.observed < 200000); // the image the satellite only half recorded
  assert.match(story("photo", half.model, half).gap, /50% of this image, was never recorded/);
  assert.match(story("estimate", half.model, half).body, /^That is 9% of the part of this picture the satellite recorded, or 1,102 hectares\.$/);
  const worse = M.featured.find((f) => f.model.fn > f.model.fp); // a location where the AI misses ground
  assert.match(story("check", worse.model, worse).diff, /the AI missed 27\skm²/);
});

test("changing examples: next and previous wrap, a new location starts at the photo, settings stay", () => {
  let s = reduce(route(initial(M), { step: "check" }), { type: "threshold", value: 200 }, M);
  const ids = M.featured.map((f) => f.id);
  assert.equal(neighbour(ids[0], -1, M), ids[5]);
  assert.equal(neighbour(ids[5], 1, M), ids[0]);
  s = route(s, { scene: neighbour(s.scene, 1, M), step: "photo" });
  assert.equal(s.scene, ids[1]);
  assert.equal(s.step, "photo");
  assert.equal(s.thr.model, 200, "a moved threshold carries over, so sentences stay live");
  assert.equal(new Set(M.featured.map(slug)).size, 6, "six distinct links");
  for (const f of M.featured)
    for (const step of STEPS)
      for (const sheet of ["", "details", "about"]) {
        const r = { scene: f.id, step, sheet };
        assert.deepEqual(parseHash(toHash(r, M), M), r);
      }
  assert.deepEqual(parseHash("#/about", M), { scene: ids[0], step: "photo", sheet: "about" });
  assert.deepEqual(parseHash("#/nowhere/whatever", M), { scene: ids[0], step: "photo", sheet: "" });
});

test("resetting: the way home restores the first location and every setting", () => {
  let s = route(initial(M), { scene: M.featured[3].id, step: "check", sheet: "details" });
  s = reduce(reduce(s, { type: "method", method: "nbr" }, M), { type: "threshold", value: 60 }, M);
  assert.equal(s.thr.nbr, 60);
  s = reduce(s, { type: "home" }, M);
  assert.deepEqual(s, initial(M));
  assert.equal(toHash(s, M), "#/");
});

test("spot sentences lead with what was marked, and handle missing data", () => {
  assert.equal(spot({ observed: 1, est: 1, label: 1 }, "estimate"), "The AI marked this spot as burned.");
  assert.equal(spot({ observed: 1, est: 0, label: 1 }, "photo"), "The AI did not mark this spot as burned.");
  assert.equal(spot({ observed: 0, est: 0, label: 0 }, "check"), "No data here. The satellite did not record this spot.");
  assert.match(spot({ observed: 1, est: 1, label: 0 }, "check"), /marked this spot as burned\. The reference map says it did not\.$/);
  assert.match(spot({ observed: 1, est: 0, label: 1 }, "check"), /did not mark .* The reference map says it burned\.$/);
  assert.match(spot({ observed: 1, est: 0, label: 255 }, "check"), /no reference map here/);
  assert.match(spot({ observed: 1, est: 1, label: 1 }, "check", "nbr"), /^The simple infrared rule marked .* agrees\.$/);
});
