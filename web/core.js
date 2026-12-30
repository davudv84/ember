// Numeric core shared by the page and by test/core.test.mjs. No DOM in here.
export const N = 512, PX = N * N;

async function gunzip(buf) {
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf; // some hosts already decode .gz in transit
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

// File layout (pipeline/build.py): 6 x uint16 reflectance*1e4, uint8 model score, uint8 label (255 = unlabelled).
export async function decodeScene(gz) {
  const buf = await gunzip(gz);
  if (buf.byteLength !== PX * 14) throw new Error("unexpected scene size " + buf.byteLength);
  const refl = new Uint16Array(buf, 0, PX * 6);
  const model = new Uint8Array(buf, PX * 12, PX), label = new Uint8Array(buf, PX * 13, PX);
  const observed = new Uint8Array(PX), valid = new Uint8Array(PX), nbr = new Uint8Array(PX);
  let nValid = 0;
  for (let i = 0; i < PX; i++) {
    let ok = 1;
    for (let b = 0; b < 6; b++) if (refl[b * PX + i] === 0) ok = 0; // the files declare 0 as no-data
    observed[i] = ok;
    valid[i] = ok && label[i] !== 255 ? 1 : 0;
    nValid += valid[i];
    // Baseline score: (1 - NBR) / 2 = SWIR2 / (NIR + SWIR2), scaled to 0..255. Same arithmetic as build.py.
    const nir = refl[3 * PX + i], sw = refl[5 * PX + i], den = nir + sw;
    nbr[i] = den > 0 ? Math.floor((255 * sw) / den + 0.5) : 0;
  }
  return { refl, model, label, observed, valid, nbr, nValid };
}

// cls: 0 nothing, 1 both, 2 estimate only, 3 reference only, 4 estimate where no label exists, 255 not imaged.
export function classify(score, t, S) {
  const cls = new Uint8Array(PX), edge = new Uint8Array(PX), est = new Uint8Array(PX);
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (let i = 0; i < PX; i++) {
    if (!S.observed[i]) { cls[i] = 255; continue; }
    const e = score[i] >= t, l = S.label[i];
    est[i] = e ? 1 : 0;
    if (l === 255) cls[i] = e ? 4 : 0;
    else if (e && l) { cls[i] = 1; tp++; }
    else if (e) { cls[i] = 2; fp++; }
    else if (l) { cls[i] = 3; fn++; }
    else tn++;
  }
  for (let y = 0, i = 0; y < N; y++)
    for (let x = 0; x < N; x++, i++)
      if (est[i] && ((x > 0 && !est[i - 1]) || (x < N - 1 && !est[i + 1]) || (y > 0 && !est[i - N]) || (y < N - 1 && !est[i + N]))) edge[i] = 1;
  return { cls, edge, counts: { tp, fp, fn, tn } };
}

export function scoresOf({ tp, fp, fn }) {
  return { iou: tp / (tp + fp + fn), precision: tp / (tp + fp), recall: tp / (tp + fn) };
}

export function histograms(score, S) {
  const pos = new Uint32Array(256), neg = new Uint32Array(256);
  for (let i = 0; i < PX; i++) if (S.valid[i]) (S.label[i] ? pos : neg)[score[i]]++;
  return { pos, neg };
}

export function countsAt(pos, neg, t) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (let q = 0; q < 256; q++) {
    if (q >= t) { tp += pos[q]; fp += neg[q]; } else { fn += pos[q]; tn += neg[q]; }
  }
  return { tp, fp, fn, tn };
}
