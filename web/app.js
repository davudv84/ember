// Ember: every picture and number on the page is computed here from the raw arrays in data/.
// What to say and where the visitor is live in flow.js; the arithmetic lives in core.js.
import { N, PX, decodeScene, classify, scoresOf, histograms, countsAt } from "./core.js";
import { STEPS, SHEETS, VIEW, initial, reduce, parseHash, toHash, neighbour, story, spot } from "./flow.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const EST = [255, 178, 26], REF = [77, 180, 255], AGREE = [236, 231, 218];
const BANDS = ["Blue", "Green", "Red", "NIR", "SWIR 1", "SWIR 2"];
const BAND_NM = [490, 560, 665, 865, 1610, 2190];
const fmtHa = (px) => Math.round(px * 0.09).toLocaleString("en-US");
const pct = (x) => (Number.isFinite(x) ? (x * 100).toFixed(1) + "%" : "n/a");
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const minus = (x) => x.toFixed(2).replace("-", "−");
const dateOf = (iso, month) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month, year: "numeric", timeZone: "UTC" });
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const phone = matchMedia("(max-width: 1179px), (max-aspect-ratio: 1/1)"); // where the rail is a picker (styles.css)

let M;            // manifest
let S;            // current location: raw arrays plus derived display layers
let C;            // current classification: cls, edge, counts
let st;           // guide state (flow.js): scene, step, sheet, method, thr
// What the picture shows right now. ir / est / chk fade between views; split is the share of the picture,
// from the left, that the comparison line has uncovered back to the original photo.
const ui = { ir: 0, est: 0, chk: 0, split: 0, hold: false, outline: false, probe: -1, pinned: false };

const view = $("#view"), ctx = view.getContext("2d");
const frame = ctx.createImageData(N, N);
const thrInput = $("#thr"), splitInput = $("#split");

// ---------- loading a location ----------

function composite(refl, bands, p, gamma) {
  // Display stretch only: shared black and white points across the three bands keep their ratios honest.
  const lo = Math.min(...bands.map((b) => p["2"][b])) * 1e4;
  const hi = Math.max(...bands.map((b) => p["99.5"][b])) * 1e4;
  const lut = new Uint8Array(65536);
  for (let v = 0; v < 65536; v++) lut[v] = Math.round(255 * clamp01((v - lo) / (hi - lo)) ** gamma);
  const out = new Uint8ClampedArray(PX * 3);
  for (let i = 0, j = 0; i < PX; i++, j += 3)
    for (let c = 0; c < 3; c++) out[j + c] = lut[refl[bands[c] * PX + i]];
  return out;
}

let loading = 0;
async function loadScene(id) {
  const meta = M.featured.find((f) => f.id === id), turn = ++loading, status = $("#status");
  status.hidden = false;
  status.textContent = "Loading the satellite image…";
  let next;
  try {
    const res = await fetch("data/" + meta.file);
    if (!res.ok) throw new Error(res.status);
    next = { meta, ...(await decodeScene(await res.arrayBuffer())) };
  } catch (err) {
    if (turn !== loading) return false;
    console.error(err);
    // Never a dead end: say why, and offer the way back to a location that is already here.
    status.innerHTML = `<span>${meta.state} could not be loaded. If you are offline, a location needs a connection the first time you open it. ` +
      (S ? `<a href="${toHash({ scene: S.meta.id, step: "photo", sheet: "" }, M)}">Back to ${S.meta.state}, ${S.when}</a>` : "Otherwise check that web/data/ is being served, then reload.") + "</span>";
    return false;
  }
  if (turn !== loading) return false;
  S = next;
  S.when = dateOf(meta.date, "long");
  S.nat = composite(S.refl, [2, 1, 0], meta.percentiles, 0.62);
  S.swir = composite(S.refl, [5, 3, 2], meta.percentiles, 0.72);
  S.hist = { model: histograms(S.model, S), nbr: histograms(S.nbr, S) };
  // Per reference class: mean spectrum (for the probe) and mean infrared colour (for the infrared legend).
  S.mean = [new Float64Array(6), new Float64Array(6)];
  const n = [0, 0], tone = [[0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < PX; i++) {
    if (!S.valid[i]) continue;
    const k = S.label[i];
    n[k]++;
    for (let b = 0; b < 6; b++) S.mean[k][b] += S.refl[b * PX + i];
    for (let c = 0; c < 3; c++) tone[k][c] += S.swir[i * 3 + c];
  }
  for (const k of [0, 1]) for (let b = 0; b < 6; b++) S.mean[k][b] /= (n[k] || 1) * 1e4;
  S.tone = tone.map((t, k) => `rgb(${t.map((v) => Math.round(v / (n[k] || 1))).join(" ")})`);

  ui.probe = -1;
  $("#scene-meta").textContent =
    `HLS S30 · tile ${meta.id.slice(0, 6)} · ${Math.abs(meta.lat).toFixed(2)}°${meta.lat >= 0 ? "N" : "S"} ${Math.abs(meta.lon).toFixed(2)}°${meta.lon >= 0 ? "E" : "W"} · UTM ${meta.utm.zone}N · 30 m pixels`;
  view.setAttribute("aria-label", `Satellite image over ${meta.state}, ${S.when}, 15.36 km across. Arrow keys move a pin over single pixels.`);
  $$("#scatter .dot").forEach((c) => c.classList.toggle("now", c.dataset.id === id));
  status.hidden = true;
  drawAir();
  reclassify();
  probe(-1);
  return true;
}

// The canvas behind the interface: the location's own photo, reduced to 32 × 32 and blurred by CSS.
function drawAir() {
  const sum = new Float64Array(1024 * 4), air = $("#air").getContext("2d"), im = air.createImageData(32, 32);
  for (let i = 0; i < PX; i++) {
    if (!S.observed[i]) continue;
    const o = ((i >> 13) * 32 + ((i & 511) >> 4)) * 4;
    sum[o] += S.nat[i * 3]; sum[o + 1] += S.nat[i * 3 + 1]; sum[o + 2] += S.nat[i * 3 + 2]; sum[o + 3]++;
  }
  for (let o = 0; o < sum.length; o += 4) {
    const k = sum[o + 3] || 1;
    im.data[o] = sum[o] / k; im.data[o + 1] = sum[o + 1] / k; im.data[o + 2] = sum[o + 2] / k; im.data[o + 3] = 255;
  }
  air.putImageData(im, 0, 0);
}

// ---------- classification and readouts ----------

const score = () => (st.method === "model" ? S.model : S.nbr);
const defaultThr = (m) => M.summary[m].threshold;
const atDefault = () => st.thr[st.method] === defaultThr(st.method);

function reclassify() {
  C = classify(score(), st.thr[st.method], S);
  const { tp, fp, fn } = C.counts, s = scoresOf(C.counts);
  $("#r-est").textContent = fmtHa(tp + fp);
  $("#r-ref").textContent = fmtHa(tp + fn);
  $("#r-iou").textContent = pct(s.iou);
  $("#r-p").textContent = pct(s.precision);
  $("#r-r").textContent = pct(s.recall);
  $("#r-method").textContent = st.method === "model" ? "the AI model" : "the simple rule";

  const validShare = S.nValid / PX, chk = $("#r-check"), ref = S.meta[st.method];
  const same = atDefault() && ["tp", "fp", "fn", "tn"].every((k) => ref[k] === C.counts[k]);
  chk.className = "fine" + (same ? " ok" : "");
  chk.textContent =
    (atDefault()
      ? same ? "Recounted in your browser; matches the pipeline pixel for pixel."
             : "Warning: browser count differs from the pipeline's."
      : "Threshold moved; counted live in your browser.") +
    ` Scored on ${(validShare * 100).toFixed(validShare > 0.9995 ? 0 : 1)}% of the image` +
    (validShare < 0.9995 ? "; the rest was not imaged or not labelled." : ".");
  drawHist();
  invalidate();
}

// ---------- drawing the picture ----------

let pending = false;
function invalidate() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; render(); });
}

function render() {
  if (!S || !C) return;
  const a = ui.ir, e = ui.hold ? 0 : ui.est, v = ui.hold ? 0 : ui.chk, cut = Math.round(ui.split * N);
  const d = frame.data, { nat, swir } = S, { cls, edge } = C;
  for (let i = 0, j = 0, k = 0, x = 0; i < PX; i++, j += 3, k += 4, x = x === N - 1 ? 0 : x + 1) {
    const c = cls[i];
    d[k + 3] = 255;
    if (c === 255) { // never imaged: hatch, so it cannot be mistaken for dark ground
      const h = ((x + ((i / N) | 0)) & 7) < 2 ? 44 : 22;
      d[k] = h; d[k + 1] = h; d[k + 2] = h - 3;
      continue;
    }
    let r = nat[j] + (swir[j] - nat[j]) * a;
    let g = nat[j + 1] + (swir[j + 1] - nat[j + 1]) * a;
    let b = nat[j + 2] + (swir[j + 2] - nat[j + 2]) * a;
    if (x >= cut) { // right of the comparison line; left of it stays the untouched photo
      if (v > 0) { // recede to a dim monochrome so the disagreement reads first
        const y = (0.3 * r + 0.5 * g + 0.2 * b) * 0.58;
        r += (y - r) * v; g += (y - g) * v; b += (y - b) * v;
      }
      if (e > 0 && c) {
        let col = EST, al = 0;
        if (c === 3) { col = REF; al = 0.9 * v; }
        else if (c === 1) { col = v > 0 ? [EST[0] + (AGREE[0] - EST[0]) * v, EST[1] + (AGREE[1] - EST[1]) * v, EST[2] + (AGREE[2] - EST[2]) * v] : EST; al = e * (0.3 + 0.25 * v); }
        else al = e * (0.3 + (c === 2 ? 0.6 * v : 0));
        if (edge[i]) al = Math.max(al, e * (1 - v) * 0.95);
        r += (col[0] - r) * al; g += (col[1] - g) * al; b += (col[2] - b) * al;
      }
    }
    d[k] = r; d[k + 1] = g; d[k + 2] = b;
  }
  ctx.putImageData(frame, 0, 0);
  if (ui.probe >= 0) drawLoupe();
}

let anim = 0;
function tween(to, ms) {
  cancelAnimationFrame(anim);
  const from = { ...ui }, t0 = performance.now();
  const step = (t) => {
    const u = clamp01((t - t0) / ms), eased = u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
    for (const k in to) ui[k] = from[k] + (to[k] - from[k]) * eased;
    setSplit(ui.split);
    invalidate();
    if (u < 1) anim = requestAnimationFrame(step);
  };
  anim = requestAnimationFrame(step);
}

function setSplit(x) {
  ui.split = x;
  splitInput.value = Math.round(x * N);
  splitInput.setAttribute("aria-valuetext", `${Math.round(x * 100)}% of the picture shows the original photo`);
}

// ---------- the guide ----------

function showStep(from, instant) {
  const [ir, est, chk] = VIEW[st.step], to = { ir, est: st.step === "infrared" && ui.outline ? 1 : est, chk };
  cancelAnimationFrame(anim);
  if (instant || reducedMotion) { Object.assign(ui, to); setSplit(0); invalidate(); }
  else if (from === "photo" && st.step === "estimate") {
    // The reveal: the estimate is uncovered by the same line the visitor can then drag back.
    Object.assign(ui, to); setSplit(1);
    tween({ split: 0 }, 1100);
  } else { setSplit(0); tween(to, 380); }
}

function say() {
  if (!S || !C || S.meta.id !== st.scene) return;
  const f = S.meta, i = M.featured.indexOf(f), step = st.step, who = st.method === "model" ? "the AI" : "the simple rule";
  const t = story(step, C.counts, f, st.method, atDefault());
  const to = (patch) => toHash({ ...st, sheet: "", ...patch }, M);
  // Choosing a location from inside an open sheet keeps the sheet and the view; otherwise it starts at the photo.
  const place = (id) => toHash({ scene: id, step: st.sheet ? step : "photo", sheet: st.sheet }, M);
  const show = (sel, text) => { const el = $(sel); el.hidden = !text; if (text) el.textContent = text; };

  document.body.dataset.step = step;
  document.title = `${f.state}, ${S.when} · Ember`;
  $("#scene-title").textContent = `${f.state}, ${S.when}`;
  $("#scene-count").textContent = `${i + 1} of ${M.featured.length}`;
  $("#pick-name").textContent = `${f.state}, ${dateOf(f.date, "short")}`;
  $("#say-head").textContent = t.head;
  $("#say-head").classList.toggle("long", step === "estimate");
  show("#say-body", t.body);
  show("#key-text", step === "estimate" && `Amber: ground ${who} marked as burned.`);

  $("#key").hidden = step !== "estimate";
  show("#say-diff", t.diff);
  show("#say-caveat", t.caveat);
  show("#say-scope", t.scope);
  show("#say-gap", t.gap);
  $("#legend").hidden = step !== "check";
  if (t.legend) $("#legend").innerHTML = t.legend.map(([k, label, val]) => `<li><i class="sw sw-${k}"></i><span>${label}</span><b>${val}</b></li>`).join("");
  $("#ir-legend").hidden = step !== "infrared";
  $("#ir-legend").innerHTML =
    `<li><i class="sw" style="background:${S.tone[1]}"></i><span>Average colour inside the mapped burn</span></li>` +
    `<li><i class="sw" style="background:${S.tone[0]}"></i><span>Average colour of the land around it</span></li>`;

  const nextId = neighbour(f.id, 1, M), nx = M.featured.find((x) => x.id === nextId);
  const main = {
    photo: ["Show burned area", to({ step: "estimate" })],
    infrared: ["Show burned area", to({ step: "estimate" })],
    estimate: ["Check the estimate", to({ step: "check" })],
    check: [`Try another location: ${nx.state}`, to({ scene: nextId, step: "photo" })],
  }[step];
  $("#primary").textContent = main[0];
  $("#primary").href = main[1];
  $("#hold").hidden = $("#hint").hidden = step !== "estimate";
  splitInput.hidden = step !== "estimate";
  $("#outline-wrap").hidden = step !== "infrared";
  $("#outline-text").textContent = `Show ${who === "the AI" ? "the AI’s" : "the simple rule’s"} burned area on this view`;

  $$("#steps a").forEach((el) => { el.href = to({ step: el.dataset.step }); el.setAttribute("aria-current", el.dataset.step === step ? "step" : "false"); });
  $("#steps").style.setProperty("--i", STEPS.indexOf(step));
  $$("#places a").forEach((el) => { el.href = place(el.dataset.id); el.setAttribute("aria-current", el.dataset.id === f.id ? "page" : "false"); });
  $("#places").style.setProperty("--i", i);
  $("#prev").href = place(neighbour(f.id, -1, M));
  $("#next").href = place(nextId);
  $("#to-infrared").href = to({ step: "infrared" });
  $("#to-infrared").hidden = step === "photo" || step === "infrared";
  for (const id of ["#to-details", "#to-details-2"]) $(id).href = to({ sheet: "details" });
  for (const id of ["#to-about", "#credit", "#credit-2"]) $(id).href = to({ sheet: "about" });
  for (const el of [$("#to-details"), $("#to-about")]) el.setAttribute("aria-current", el.id === "to-" + st.sheet ? "page" : "false");
  $$("[data-close]").forEach((el) => { el.href = to({}); });
}

let opener = null;
function showSheet(prev) {
  for (const name of SHEETS) {
    const el = $("#sheet-" + name), open = st.sheet === name;
    el.classList.toggle("open", open);
    el.inert = !open;
  }
  $("#guide").inert = !!st.sheet;
  document.body.dataset.sheet = st.sheet;
  if (st.sheet && st.sheet !== prev) {
    if (!prev) opener = document.activeElement;
    $("#h-" + st.sheet).focus({ preventScroll: true });
  } else if (!st.sheet && prev) {
    // Back where the visitor was: same location, same view, same control.
    const back = opener && opener !== document.body && opener.isConnected && !opener.closest("[inert]") ? opener : $("#primary");
    back.focus({ preventScroll: true });
  }
}

function dispatch(action) {
  const prev = st;
  st = reduce(st, action, M);
  const h = toHash(st, M);
  if ((location.hash || "#/") !== h) history[action.type === "home" ? "pushState" : "replaceState"](null, "", h);
  return sync(prev);
}

async function sync(prev) {
  const moved = !S || S.meta.id !== st.scene;
  if (moved) { if (!(await loadScene(st.scene))) return; }
  else if (prev.method !== st.method || prev.thr !== st.thr) reclassify();
  if (moved || prev.step !== st.step) showStep(prev.step, moved);
  if (moved || prev.sheet !== st.sheet) showSheet(prev.sheet);
  $$(".seg button").forEach((o) => o.setAttribute("aria-pressed", o.dataset.method === st.method));
  say();
  if (ui.probe >= 0) probe(ui.probe);
}

async function home() {
  stopPlay(); setPick(false);
  ui.outline = $("#outline").checked = false;
  await dispatch({ type: "home" });
  probe(-1);
  showStep("", true);
  scrollTo({ top: 0 });
}

// The four views in their original order, as one sequence.
let playing = false, playTimer = 0;
function stopPlay() { playing = false; clearTimeout(playTimer); $("#replay").textContent = "Play all four views"; }
function play() {
  stopPlay();
  playing = true;
  $("#replay").textContent = "Stop";
  const order = ["photo", "infrared", "estimate", "check"];
  const go = (k) => {
    if (!playing) return;
    dispatch({ type: "route", route: { ...st, sheet: "", step: order[k] } });
    if (k < 3) playTimer = setTimeout(() => go(k + 1), k ? 2600 : 1600); else stopPlay();
  };
  go(0);
}

function setPick(open) {
  document.body.classList.toggle("picking", open);
  $("#pick").setAttribute("aria-expanded", open);
  $("#scrim").hidden = !open;
  $("#rail").inert = phone.matches && !open;
  $(".surface").inert = open;
  if (open) ($("#places [aria-current=page]") || $("#pick-close")).focus();
}

// ---------- threshold histogram ----------

function drawHist() {
  const W = 320, H = 96, mid = 52, h = S.hist[st.method], t = st.thr[st.method];
  // Log height: nearly every pixel scores 0 or 1, and the interesting ones are the few in between.
  const top = Math.log1p(Math.max(1, ...h.pos, ...h.neg));
  const area = (arr, dir, room) => {
    let p = `M0 ${mid}`;
    for (let i = 0; i < 256; i++) {
      const y = mid - dir * (Math.log1p(arr[i]) / top) * room, x0 = (i / 256) * W, x1 = ((i + 1) / 256) * W;
      p += `L${x0.toFixed(1)} ${y.toFixed(1)}L${x1.toFixed(1)} ${y.toFixed(1)}`;
    }
    return p + `L${W} ${mid}Z`;
  };
  const x = (t / 256) * W;
  $("#hist").innerHTML =
    `<rect x="${x}" y="0" width="${W - x}" height="${H}" fill="#ffb21a" opacity=".1"/>` +
    `<path d="${area(h.pos, 1, mid - 2)}" fill="#4db4ff"/>` +
    `<path d="${area(h.neg, -1, H - mid - 2)}" fill="#5d6366"/>` +
    `<line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="#0b0d0e" stroke-width="1" vector-effect="non-scaling-stroke"/>` +
    `<line x1="${x}" x2="${x}" y1="0" y2="${H}" stroke="#ffb21a" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
  thrInput.value = t;
  const isModel = st.method === "model";
  $("#thr-axis").textContent = (isModel ? "score 0 → 1" : "NBR +1 → −1") + " · log counts";
  $("#thr-text").innerHTML = isModel
    ? `Burned if the model's probability is at least <b>${(t / 255).toFixed(2)}</b>.`
    : `Burned if NBR is at most <b>${minus(1 - (2 * t) / 255)}</b>.`;
  $("#thr-reset").hidden = atDefault();
  thrInput.setAttribute("aria-valuetext", $("#thr-text").textContent);
}

// ---------- one spot ----------

function probe(i) {
  ui.probe = i;
  if (i < 0) ui.pinned = false;
  const on = i >= 0 && !!S;
  $("#cross").hidden = !on;
  $("#chip").hidden = !on;
  $("#probe-empty").hidden = on;
  $("#probe-body").hidden = !on;
  if (!on) return;
  const x = i % N, y = (i / N) | 0, u = S.meta.utm;
  $("#cross").style.setProperty("--x", ((x + 0.5) / N) * 100 + "%");
  $("#cross").style.setProperty("--y", ((y + 0.5) / N) * 100 + "%");
  const obs = S.observed[i], lab = S.label[i];
  const est = obs && score()[i] >= st.thr[st.method];
  const nbr = obs ? minus(1 - (2 * S.nbr[i]) / 255) : "n/a";
  const verdict = !obs ? "not imaged" : lab === 255 ? "no reference here" : est && lab ? "both agree: burned" : est ? "estimate only" : lab ? "reference only" : "both agree: unburned";
  // In words first; the raw values wait in Technical details.
  $("#chip").textContent = spot({ observed: obs, est, label: lab }, st.step, st.method);
  $("#probe-list").innerHTML = [
    ["Easting", Math.round(u.west + (x + 0.5) * 30).toLocaleString("en-US") + " m"],
    ["Northing", Math.round(u.north - (y + 0.5) * 30).toLocaleString("en-US") + " m"],
    ["Model score", obs ? (S.model[i] / 255).toFixed(2) : "n/a"],
    ["NBR", nbr],
    ["Reference", lab === 255 ? "no label" : lab ? "burned" : "not burned"],
    ["Verdict", verdict],
  ].map(([k, val]) => `<dt>${k}</dt><dd>${val}</dd>`).join("");
  drawLoupe();
  drawSpectrum(i, obs);
}

function drawLoupe() {
  const lc = $("#loupe").getContext("2d"), x = ui.probe % N, y = (ui.probe / N) | 0;
  lc.clearRect(0, 0, 13, 13);
  lc.putImageData(frame, 6 - x, 6 - y, x - 6, y - 6, 13, 13);
  lc.strokeStyle = "#f5f5f2"; lc.lineWidth = 0.12; lc.strokeRect(6, 6, 1, 1);
}

function drawSpectrum(i, obs) {
  const W = 340, H = 150, L = 30, R = 104, T = 10, B = 26;
  const px = Array.from({ length: 6 }, (_, b) => S.refl[b * PX + i] / 1e4);
  const max = Math.max(0.3, ...px, ...S.mean[0], ...S.mean[1]);
  const top = Math.ceil(max * 10) / 10;
  const X = (b) => L + (b / 5) * (W - L - R), Y = (v) => T + (1 - v / top) * (H - T - B);
  const line = (arr) => Array.from(arr, (v, b) => `${b ? "L" : "M"}${X(b).toFixed(1)} ${Y(v).toFixed(1)}`).join("");
  // Direct labels at the line ends, nudged apart so they never collide.
  const ends = [
    { y: Y(S.mean[1][5]), t: "ref. burned mean", c: "#4db4ff" },
    { y: Y(S.mean[0][5]), t: "unburned mean", c: "#8e9396" },
  ];
  if (obs) ends.push({ y: Y(px[5]), t: "this pixel", c: "#f5f5f2" });
  ends.sort((p, q) => p.y - q.y);
  for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 13);
  let g = "";
  for (const v of [0, top / 2, top]) g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v.toFixed(2)}</text>`;
  BANDS.forEach((n, b) => { g += `<text x="${X(b)}" y="${H - 8}" text-anchor="middle">${n.replace("SWIR ", "SW")}</text>`; });
  g += `<path d="${line(S.mean[0])}" fill="none" stroke="#8e9396" stroke-width="1.5" stroke-dasharray="3 3"/>`;
  g += `<path d="${line(S.mean[1])}" fill="none" stroke="#4db4ff" stroke-width="1.5" stroke-dasharray="3 3"/>`;
  if (obs) {
    g += `<path d="${line(px)}" fill="none" stroke="#f5f5f2" stroke-width="2"/>`;
    px.forEach((v, b) => { g += `<circle cx="${X(b)}" cy="${Y(v)}" r="3" fill="#f5f5f2"><title>${BANDS[b]} (${BAND_NM[b]} nm): ${v.toFixed(4)}</title></circle>`; });
  }
  for (const e of ends) g += `<text x="${W - R + 8}" y="${e.y + 4}" style="fill:${e.c}">${e.t}</text>`;
  $("#spectrum").setAttribute("viewBox", `0 0 ${W} ${H}`);
  $("#spectrum").innerHTML = g;
}

function pixelAt(ev) {
  const r = view.getBoundingClientRect();
  const x = Math.floor(((ev.clientX - r.left) / r.width) * N), y = Math.floor(((ev.clientY - r.top) / r.height) * N);
  return x < 0 || y < 0 || x >= N || y >= N ? -1 : y * N + x;
}

// ---------- the benchmark: all 120 test images ----------

const iouOf = (c) => c.tp / (c.tp + c.fp + c.fn) || 0;
const thumbAt = (i) => `background-position:${((i % 12) / 11) * 100}% ${(Math.floor(i / 12) / 9) * 100}%`;

// One dot per test image: the simple rule's overlap across, the AI's upward. Above the diagonal, the AI did better.
function drawScatter() {
  const W = 360, L = 38, T = 26, side = W - L - 10, H = T + side + 40;
  const X = (v) => L + v * side, Y = (v) => T + (1 - v) * side;
  const open = new Set(M.featured.map((f) => f.id));
  let g = `<text class="ink" x="0" y="12">AI model, overlap with the reference</text>`;
  for (const v of [0, 0.5, 1]) {
    g += `<line class="axis" x1="${L}" x2="${X(1)}" y1="${Y(v)}" y2="${Y(v)}"/><line class="axis" x1="${X(v)}" x2="${X(v)}" y1="${T}" y2="${Y(0)}"/>`;
    g += `<text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${v * 100}%</text><text x="${X(v)}" y="${Y(0) + 16}" text-anchor="middle">${v * 100}%</text>`;
  }
  g += `<line x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}" stroke="#5d6366" stroke-dasharray="3 4"/>`;
  g += `<text class="ink" x="${X(0.5)}" y="${H - 6}" text-anchor="middle">Simple rule (NBR), overlap with the reference</text>`;
  const dots = M.scenes.map((s, i) => ({ s, i, x: iouOf(s.nbr), y: iouOf(s.model), open: open.has(s.id) })).sort((p, q) => p.open - q.open);
  for (const d of dots)
    g += `<circle class="dot${d.open ? " open" : ""}" data-id="${d.s.id}" data-i="${d.i}" cx="${X(d.x).toFixed(1)}" cy="${Y(d.y).toFixed(1)}" r="${d.open ? 5.5 : 3.5}"` +
      (d.open ? ' tabindex="0" role="link"' : "") + ` aria-label="${d.s.id}: AI ${pct(d.y)}, simple rule ${pct(d.x)}${d.open ? ". Open this location" : ""}"/>`;
  $("#scatter").innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Overlap with the reference for the AI model and the simple rule, on each of the 120 test images">${g}</svg>`;
  const median = (k) => { const v = M.scenes.map((s) => iouOf(s[k])).sort((p, q) => p - q); return (v[59] + v[60]) / 2; };
  $("#scatter-say").textContent = `Above the dashed line the AI did better than the simple rule: ${dots.filter((d) => d.y > d.x).length} of 120 images. ` +
    `Typical (median) overlap: AI ${pct(median("model"))}, simple rule ${pct(median("nbr"))}.`;
}

function drawTable() {
  const row = (name, note, s) => `<tr><th scope="row">${name}<small>${note}</small></th>` +
    ["iou", "precision", "recall"].map((k) => `<td class="num">${s[k] == null ? "–" : (s[k] * 100).toFixed(1)}</td>`).join("") + "</tr>";
  const m = M.summary.model.scores, b = M.summary.nbr.scores, c = M.model.card_protocol.scores;
  $("#score-rows").innerHTML =
    row("Prithvi-EO-2.0, this page", "valid pixels only; what the guide uses", m) +
    row("Prithvi-EO-2.0, official test command", "run on this machine; Ember's code gives the identical figure under that protocol", { iou: M.model.official_harness_iou, precision: c.precision, recall: c.recall }) +
    row("Prithvi-EO-2.0, as published", "model card; not reproduced here", { iou: M.model.card_iou }) +
    row("Simple rule (NBR threshold)", `NBR ≤ ${minus(M.nbr.nbr_max)}, cut-off fitted on the training split`, b);
  $("#m-nbr").textContent = minus(M.nbr.nbr_max);
}

function chartFrame(W, H, xl, yl) {
  const L = 40, B = 44, T = 30, R = 12, X = (v) => L + v * (W - L - R), Y = (v) => T + (1 - v) * (H - T - B);
  let g = `<text class="ink" x="0" y="12">${yl}</text>`;
  for (let v = 0; v <= 1.001; v += 0.25) {
    g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 8}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v * 100)}%</text>`;
    g += `<text x="${X(v)}" y="${H - B + 18}" text-anchor="middle">${v.toFixed(2)}</text>`;
  }
  return { g: g + `<text x="${X(0.5)}" y="${H - 6}" text-anchor="middle">${xl}</text>`, X, Y };
}

function drawSweep() {
  const W = 360, H = 250, f = chartFrame(W, H, "decision threshold on the 0 to 1 score", "pooled test IoU");
  let g = f.g;
  const curves = {};
  [["nbr", "Simple rule", "#8e9396"], ["model", "Prithvi-EO-2.0", "#ffb21a"]].forEach(([m, name, col]) => {
    const s = M.summary[m], pts = [];
    for (let t = 1; t < 256; t++) pts.push(iouOf(countsAt(s.hist_pos, s.hist_neg, t)));
    curves[m] = pts;
    g += `<path d="${pts.map((v, i) => `${i ? "L" : "M"}${f.X((i + 1) / 255).toFixed(1)} ${f.Y(v).toFixed(1)}`).join("")}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round"/>`;
    const dv = pts[s.threshold - 1], cx = f.X(s.threshold / 255), cy = f.Y(dv);
    g += `<circle cx="${cx}" cy="${cy}" r="4.5" fill="${col}" stroke="#0b0d0e" stroke-width="2"/>`;
    // Direct labels sit beside each method's default threshold, where the eye already is.
    g += m === "model"
      ? `<text class="ink" x="${cx}" y="${cy + 20}" text-anchor="middle">${name} · ${pct(dv)} at default</text>`
      : `<text class="ink" x="${cx + 10}" y="${cy - 6}">${name} · ${pct(dv)}</text>`;
  });
  g += `<line id="sweep-x" y1="${f.Y(1)}" y2="${f.Y(0)}" stroke="#f5f5f2" stroke-width="1" visibility="hidden"/>`;
  const svg = $("#sweep");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = g;
  svg.addEventListener("pointermove", (ev) => {
    const r = svg.getBoundingClientRect(), vx = ((ev.clientX - r.left) / r.width) * W;
    const t = Math.round(((vx - f.X(0)) / (f.X(1) - f.X(0))) * 255);
    const line = $("#sweep-x");
    if (t < 1 || t > 255) { line.setAttribute("visibility", "hidden"); return hideTip(); }
    line.setAttribute("x1", f.X(t / 255)); line.setAttribute("x2", f.X(t / 255)); line.setAttribute("visibility", "visible");
    showTip(ev, `<span></span><span><b>threshold ${(t / 255).toFixed(2)}</b><br>Prithvi ${pct(curves.model[t - 1])}<br>Simple rule ${pct(curves.nbr[t - 1])}</span>`);
  });
  svg.addEventListener("pointerleave", () => { $("#sweep-x").setAttribute("visibility", "hidden"); hideTip(); });
}

function drawCalib() {
  const W = 360, H = 250, f = chartFrame(W, H, "probability the model states", "share the reference calls burned");
  const { hist_pos: pos, hist_neg: neg } = M.summary.model;
  let g = f.g + `<line x1="${f.X(0)}" y1="${f.Y(0)}" x2="${f.X(1)}" y2="${f.Y(1)}" stroke="#5d6366" stroke-width="1" stroke-dasharray="3 4"/>`;
  g += `<text x="${f.X(0.5) - 8}" y="${f.Y(0.5) - 8}" text-anchor="end">perfectly calibrated</text>`;
  const pts = [];
  let ece = 0, total = 0;
  for (let b = 0; b < 10; b++) {
    let n = 0, p = 0, sum = 0;
    for (let q = Math.ceil(b * 25.5); q < (b === 9 ? 256 : Math.ceil((b + 1) * 25.5)); q++) { n += pos[q] + neg[q]; p += pos[q]; sum += (pos[q] + neg[q]) * (q / 255); }
    if (!n) continue;
    pts.push({ x: sum / n, y: p / n, n });
    ece += Math.abs(p / n - sum / n) * n; total += n;
  }
  g += `<path d="${pts.map((p, i) => `${i ? "L" : "M"}${f.X(p.x).toFixed(1)} ${f.Y(p.y).toFixed(1)}`).join("")}" fill="none" stroke="#ffb21a" stroke-width="2"/>`;
  pts.forEach((p) => { g += `<circle class="cal" cx="${f.X(p.x)}" cy="${f.Y(p.y)}" r="4.5" fill="#ffb21a" stroke="#0b0d0e" stroke-width="2" data-tip="<span></span><span><b>states ${pct(p.x)}</b><br>reference burned ${pct(p.y)}<br>${p.n.toLocaleString("en-US")} pixels</span>"/>`; });
  g += `<text class="ink" x="${f.X(0.66)}" y="${f.Y(0.4)}">Prithvi-EO-2.0</text>`;
  const svg = $("#calib");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = g;
  // Read the curve at 0.8 for the caption, by linear interpolation between neighbouring bins.
  const k = pts.findIndex((p) => p.x >= 0.8), p0 = pts[k - 1], p1 = pts[k];
  const at80 = p0.y + ((0.8 - p0.x) / (p1.x - p0.x)) * (p1.y - p0.y);
  $("#calib-say").textContent = `When it states 80%, the reference agrees about ${Math.round(at80 * 100)}% of the time. Expected calibration error: ${((100 * ece) / total).toFixed(1)} points.`;
}

function drawPlaces() {
  $("#places").innerHTML = M.featured.map((f, i) =>
    `<li><a href="#/" data-id="${f.id}"><span class="th" style="background-position:${(i / (M.featured.length - 1)) * 100}% 0"></span>` +
    `<span class="nm">${f.state}</span><span class="dt">${dateOf(f.date, "short")}</span></a></li>`).join("");
}

// ---------- tooltip ----------

const tip = $("#tip");
function showTip(ev, html) {
  tip.innerHTML = html; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(innerWidth - w - 8, Math.max(8, ev.clientX + 14)) + "px";
  tip.style.top = Math.max(8, ev.clientY - h - 14) + "px";
}
function hideTip() { tip.hidden = true; }

// ---------- wiring ----------

function wire() {
  // Every link on the page is a real address; following one lands here.
  addEventListener("hashchange", () => { stopPlay(); setPick(false); dispatch({ type: "route", route: parseHash(location.hash, M) }); });
  $$("[data-home]").forEach((a) => a.addEventListener("click", (ev) => { ev.preventDefault(); home(); }));
  $("#replay").addEventListener("click", () => (playing ? stopPlay() : play()));
  addEventListener("pointerdown", (ev) => { if (playing && !ev.target.closest("#replay")) stopPlay(); }, true);

  // Location picker (phones): the rail becomes a sheet.
  $("#pick").addEventListener("click", () => setPick(!document.body.classList.contains("picking")));
  const closePick = () => { setPick(false); $("#pick").focus(); };
  $("#pick-close").addEventListener("click", closePick);
  $("#scrim").addEventListener("click", closePick);
  phone.addEventListener("change", () => setPick(false));
  addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (document.body.classList.contains("picking")) closePick();
    else if (st.sheet) location.hash = toHash({ ...st, sheet: "" }, M);
  });

  // Comparing with the original: the line follows the pointer exactly; the keyboard moves it in larger steps.
  splitInput.addEventListener("input", () => { cancelAnimationFrame(anim); setSplit(splitInput.value / N); invalidate(); });
  splitInput.addEventListener("keydown", (ev) => {
    const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[ev.key];
    if (!d) return;
    ev.preventDefault(); cancelAnimationFrame(anim);
    setSplit(clamp01(ui.split + d * (ev.shiftKey ? 1 / 64 : 1 / 16))); invalidate();
  });
  const hold = $("#hold"), holdOn = (on) => { ui.hold = on; hold.setAttribute("aria-pressed", on); invalidate(); };
  hold.addEventListener("pointerdown", (ev) => { hold.setPointerCapture(ev.pointerId); holdOn(true); });
  for (const type of ["pointerup", "pointercancel", "blur"]) hold.addEventListener(type, () => holdOn(false));
  hold.addEventListener("keydown", (ev) => { if ((ev.key === " " || ev.key === "Enter") && !ev.repeat) holdOn(true); });
  hold.addEventListener("keyup", () => holdOn(false));
  hold.addEventListener("contextmenu", (ev) => ev.preventDefault());
  $("#outline").addEventListener("change", (ev) => { ui.outline = ev.target.checked; showStep(st.step); });

  // Technical details: a moved threshold or a switched method should be visible in the picture at once.
  const showEstimate = () => { if (!VIEW[st.step][1]) dispatch({ type: "route", route: { ...st, step: "check" } }); };
  thrInput.addEventListener("input", () => { dispatch({ type: "threshold", value: +thrInput.value }); showEstimate(); });
  $("#thr-reset").addEventListener("click", () => dispatch({ type: "threshold", value: defaultThr(st.method) }));
  $$(".seg button").forEach((b) => b.addEventListener("click", () => { dispatch({ type: "method", method: b.dataset.method }); showEstimate(); }));

  // One spot: pointing reads it, a press or tap pins it, arrow keys move the pin.
  view.addEventListener("pointerenter", (ev) => { if (ev.pointerType === "mouse" && !ev.buttons) ui.pinned = false; });
  view.addEventListener("pointermove", (ev) => { if (ev.buttons || (ev.pointerType === "mouse" && !ui.pinned)) probe(pixelAt(ev)); });
  view.addEventListener("pointerdown", (ev) => { view.setPointerCapture(ev.pointerId); probe(pixelAt(ev)); ui.pinned = ui.probe >= 0; });
  view.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse" && !ui.pinned) probe(-1); });
  view.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && ui.probe >= 0) { ev.stopPropagation(); return probe(-1); }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
    if (!d) return;
    ev.preventDefault();
    const k = ev.shiftKey ? 10 : 1, i = ui.probe < 0 ? (N / 2) * N + N / 2 : ui.probe;
    const x = Math.min(N - 1, Math.max(0, (i % N) + d[0] * k)), y = Math.min(N - 1, Math.max(0, ((i / N) | 0) + d[1] * k));
    probe(y * N + x); ui.pinned = true;
  });

  const scatter = $("#scatter");
  scatter.addEventListener("pointermove", (ev) => {
    const c = ev.target.closest(".dot");
    if (!c) return hideTip();
    const s = M.scenes[+c.dataset.i];
    showTip(ev, `<span class="th" style="${thumbAt(+c.dataset.i)}"></span><span><b>${s.id.slice(0, 6)} · ${s.date}</b><br>AI ${pct(iouOf(s.model))}<br>Simple rule ${pct(iouOf(s.nbr))}<br>${c.classList.contains("open") ? "click to open" : "score only"}</span>`);
  });
  scatter.addEventListener("pointerleave", hideTip);
  const openDot = (ev) => {
    const c = ev.target.closest(".dot.open");
    if (!c || (ev.type === "keydown" && ev.key !== "Enter" && ev.key !== " ")) return;
    ev.preventDefault();
    location.hash = toHash({ scene: c.dataset.id, step: "check", sheet: "details" }, M);
  };
  scatter.addEventListener("click", openDot);
  scatter.addEventListener("keydown", openDot);
  $("#calib").addEventListener("pointermove", (ev) => { const c = ev.target.closest(".cal"); c ? showTip(ev, c.dataset.tip) : hideTip(); });
  $("#calib").addEventListener("pointerleave", hideTip);
}

async function main() {
  if (!("DecompressionStream" in window)) {
    $("#status").textContent = "This browser cannot unpack the image files (it lacks DecompressionStream). Try a current Chrome, Firefox or Safari.";
    return;
  }
  M = await (await fetch("data/manifest.json")).json();
  st = { ...initial(M), ...parseHash(location.hash, M) };
  drawPlaces(); drawScatter(); drawTable(); drawSweep(); drawCalib();
  wire();
  setPick(false);
  window.ember = { ui, get st() { return st; }, get S() { return S; }, get C() { return C; }, M }; // for inspection from the console
  await sync({ ...st, step: "", sheet: "" });
  void document.body.offsetWidth; // commit the starting positions first, so the selections slide only on later changes
  document.body.classList.add("ready");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); // offline is a bonus, never a requirement
}

main().catch((err) => {
  console.error(err);
  if (!S) $("#status").textContent = "Ember could not load its data. Serve the web/ folder over HTTP (see README) and reload.";
});
