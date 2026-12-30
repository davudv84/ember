// The guide's logic, with no DOM in it: where the visitor is (location, step, open sheet), the settings,
// and every plain-language sentence. Kept apart from app.js so test/flow.test.mjs can check it in node.

export const STEPS = ["photo", "estimate", "check", "infrared"];
export const SHEETS = ["details", "about"];
// How much of each layer a step shows: [infrared base, estimate overlay, check colouring].
export const VIEW = { photo: [0, 0, 0], estimate: [0, 1, 0], check: [0, 1, 1], infrared: [1, 0, 0] };
const HA = 0.09, PX = 512 * 512; // one 30 m pixel in hectares; pixels in a full image

export const slug = (f) => `${f.state.toLowerCase().replace(/\s+/g, "-")}-${f.date}`;

export function initial(M) {
  return {
    scene: M.featured[0].id, step: "photo", sheet: "", method: "model",
    thr: { model: M.summary.model.threshold, nbr: M.summary.nbr.threshold },
  };
}

// Deep links look like #/washington-2019-07-14/check/details. Unknown parts are ignored.
export function parseHash(hash, M) {
  const r = { scene: M.featured[0].id, step: "photo", sheet: "" };
  for (const p of hash.replace(/^#\/?/, "").split("/")) {
    const f = M.featured.find((x) => slug(x) === p);
    if (f) r.scene = f.id;
    else if (STEPS.includes(p)) r.step = p;
    else if (SHEETS.includes(p)) r.sheet = p;
  }
  return r;
}

export function toHash(r, M) {
  const f = M.featured.find((x) => x.id === r.scene);
  if (f === M.featured[0] && r.step === "photo" && !r.sheet) return "#/";
  return `#/${slug(f)}/${r.step}${r.sheet ? "/" + r.sheet : ""}`;
}

export function neighbour(id, d, M) {
  const n = M.featured.length, i = M.featured.findIndex((f) => f.id === id);
  return M.featured[(i + d + n) % n].id;
}

export function reduce(s, a, M) {
  switch (a.type) {
    case "route": return { ...s, scene: a.route.scene, step: a.route.step, sheet: a.route.sheet }; // a link or the address bar
    case "method": return { ...s, method: a.method };
    case "threshold": return { ...s, thr: { ...s.thr, [s.method]: a.value } };
    case "home": return initial(M); // the way home also puts every setting back
    default: return s;
  }
}

// ---------- plain-language sentences, all derived from live pixel counts ----------

const nf = (x) => x.toLocaleString("en-US");
export const hectares = (px) => nf(Math.round(px * HA));
export function area(px) {
  const km2 = (px * HA) / 100;
  // A no-break space keeps each number on the same line as its unit.
  if (km2 >= 9.95) return `${Math.round(km2)}\u00a0km²`;
  if (km2 >= 0.095) return `${km2.toFixed(1)}\u00a0km²`;
  return `${hectares(px)}\u00a0hectares`;

}
const WHO = { model: "the AI", nbr: "the simple infrared rule" };
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// f is the location's manifest entry. atDefault: the model at its published threshold, which the notes describe.
export function story(step, { tp, fp, fn }, f, method = "model", atDefault = true) {
  const who = WHO[method], est = tp + fp;
  const missing = Math.round((1 - f.observed / PX) * 100);
  const gap = missing ? `The striped grey part, ${missing}% of this image, was never recorded by the satellite. It is left out of every number.` : "";
  if (step === "photo")
    return { head: "Where did the wildfire burn?", body: `This satellite image was taken after a fire. See which areas ${who} marked as burned.`, gap };
  if (step === "infrared")
    return {
      head: "Why infrared helps", gap,
      body: "Satellites also record infrared light, which our eyes cannot see. Shown as colour, freshly burned ground usually turns rust red and living plants green, so a burn that hides in the normal photo stands out.",
    };
  if (step === "estimate") {
    if (!est) return { head: `${cap(who)} marked nothing as burned in this image.`, body: "", gap };
    const share = (est / f.observed) * 100;
    return {
      head: `${cap(who)} marked about ${area(est)} as burned in this image.`,
      body: `That is ${share < 1 ? "less than 1" : Math.round(share)}% of ${missing ? "the part of this picture the satellite recorded" : "this picture"}, or ${hectares(est)} hectares.`,
      scope: "This is the area inside this picture only, not the size of the whole fire. It is one picture taken after the fire, not a before and after.",
      gap,
    };
  }
  const either = tp + fp + fn, p = Math.round((tp / either) * 100);
  const legend = [["agree", "Both say burned", area(tp)], ["est", `Marked only by ${who}`, area(fp)], ["ref", `Missed by ${who} (map only)`, area(fn)]];
  if (!either) return { head: "Nothing to compare", body: `Neither ${who} nor the reference map marks anything as burned here.`, diff: "", legend, gap };
  return {
    head: `${p >= 80 ? "A close match" : p >= 40 ? "A partial match" : "A poor match"}: ${p}%`,
    body: `Fire analysts drew their own outline of this fire, the reference map. Of the ground either one calls burned, they agree on ${p}%.`,
    diff: (fp >= fn
      ? `The biggest difference here: ${who} marked ${area(fp)} that the reference map leaves out.`
      : `The biggest difference here: ${who} missed ${area(fn)} that the reference map counts as burned.`) +
      (method === "model" && atDefault ? " " + f.note : ""),
    caveat: "The reference map can be wrong too. Unburned patches inside its outline still count as burned, and a fire nobody mapped counts as unburned.",
    legend, gap,
  };
}

// One spot under the pointer. label: 1 burned, 0 not, 255 no reference. The reference only enters once it has been introduced.
export function spot({ observed, est, label }, step, method = "model") {
  if (!observed) return "No data here. The satellite did not record this spot.";
  const s = `${cap(WHO[method])} ${est ? "marked" : "did not mark"} this spot as burned.`;
  if (step !== "check") return s;
  if (label === 255) return s + " There is no reference map here.";
  return s + (!!label === !!est ? " The reference map agrees." : label ? " The reference map says it burned." : " The reference map says it did not.");
}
