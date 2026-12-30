"""Turn model outputs into the files the web app reads.

1. Fit the NBR baseline threshold on the TRAIN split only.
2. Score the model and the baseline on every scene of the TEST split.
3. Export the featured scenes as raw arrays (web/data/<id>.bin.gz) plus web/data/manifest.json.

Both methods are reduced to an 8-bit score per pixel, "burned if score >= threshold", so the browser
can recompute every number with integer comparisons and get exactly what this script got.
"""
import datetime
import gzip
import json

import numpy as np
from PIL import Image

from common import HA_PER_PIXEL, OUT, WEB_DATA, counts, load_scene, scores, split_ids

MODEL_THRESHOLD = 128  # round(p * 255) >= 128  <=>  p >= 0.5  <=>  argmax

# Hand-picked to show distinct behaviours; the app shows where each sits among all 120 test scenes.
FEATURED = [
    ("T10TGS.2019195.v1", "Washington", "The AI finds almost all of the mapped burn, and marks a little more around its edges than the reference outline includes."),
    ("T11TPH.2018244.v1", "Idaho", "The AI marks burned-looking ground that the reference outline leaves out."),
    ("T11SLB.2018197.v1", "California", "The reference outline covers nearly twice the area the AI finds in this image. An outline is drawn once a fire is over, and this picture may be from before that."),
    ("T17SPS.2020039.v1", "South Carolina", "This is the lowest score of all 120 test images: the AI marks about twenty times the area of the reference map."),
    ("T10UGU.2021249.v1", "Washington", "Half of this image was never recorded by the satellite. Missing pixels are left out of every number."),
    ("T10SEH.2018190.v1", "California", "This is the highest score of all 120 test images: fire fills most of the picture and the AI agrees."),
]


def quantise_reflectance(refl):
    """Reflectance as uint16 in HLS's native 1e-4 scale. Lossless for this dataset (checked)."""
    q = np.floor(refl.astype("float64") * 10000 + 0.5)
    assert q.min() >= 0 and q.max() <= 65535
    assert np.abs(q / 10000 - refl).max() < 1e-6, "reflectance is not on the 1e-4 grid"
    return q.astype("<u2")


def nbr_score(q):
    """Baseline burn score in 0..255 from quantised NIR and SWIR2.

    (1 - NBR) / 2 simplifies to SWIR2 / (NIR + SWIR2). Float64 with floor(x + 0.5) so that
    JavaScript reproduces it bit for bit."""
    nir, swir2 = q[3].astype("float64"), q[5].astype("float64")
    den = nir + swir2
    s = np.floor(255 * swir2 / np.where(den > 0, den, 1) + 0.5)
    return np.where(den > 0, s, 0).astype("uint8")


def prob_score(prob):
    return np.floor(prob.astype("float64") * 255 + 0.5).astype("uint8")


def hist_pair(score, label, valid):
    """256-bin score histograms of reference-burned and reference-unburned valid pixels."""
    pos = np.bincount(score[valid & (label == 1)], minlength=256)
    neg = np.bincount(score[valid & (label == 0)], minlength=256)
    return pos, neg


def counts_at(pos, neg, t):
    tp, fp = int(pos[t:].sum()), int(neg[t:].sum())
    return dict(tp=tp, fp=fp, fn=int(pos.sum()) - tp, tn=int(neg.sum()) - fp)


def prepared(scene_id):
    s = load_scene(scene_id)
    q = quantise_reflectance(s["refl"])
    assert ((q > 0).all(0) == s["observed"]).all(), "quantising changed the no-data mask"
    s["q"], s["nbr"] = q, nbr_score(q)
    return s


def fit_baseline():
    pos, neg = np.zeros(256, "int64"), np.zeros(256, "int64")
    for sid in split_ids("train"):
        s = prepared(sid)
        p, n = hist_pair(s["nbr"], s["label"], s["valid"])
        pos += p
        neg += n
    ious = [scores(counts_at(pos, neg, t))["iou"] for t in range(1, 256)]
    t = int(np.nanargmax(ious)) + 1
    return t, float(ious[t - 1])


def percentiles(q, observed):
    return {str(p): [round(float(np.percentile(q[b][observed], p)) / 10000, 4) for b in range(6)]
            for p in (0.5, 2, 50, 98, 99.5)}


def thumb(q, observed, size=128):
    """SWIR2 / NIR / red composite, display stretch only."""
    comp = np.stack([q[5], q[3], q[2]]).astype("float32")
    lo, hi = np.percentile(comp[:, observed], [0.5, 99.5])
    img = (np.clip((comp - lo) / (hi - lo), 0, 1) ** 0.8 * 255).astype("uint8")
    img[:, ~observed] = 0
    return Image.fromarray(np.moveaxis(img, 0, -1)).resize((size, size), Image.LANCZOS)


def natural_thumb(q, observed, pct, size=160):
    """Red / green / blue, with the same shared stretch the page uses for its photo view (composite() in app.js)."""
    lo = min(pct["2"][b] for b in (2, 1, 0)) * 1e4
    hi = max(pct["99.5"][b] for b in (2, 1, 0)) * 1e4
    img = (np.clip((q[[2, 1, 0]].astype("float32") - lo) / (hi - lo), 0, 1) ** 0.62 * 255).astype("uint8")
    img[:, ~observed] = 24
    return Image.fromarray(np.moveaxis(img, 0, -1)).resize((size, size), Image.LANCZOS)


def main():
    WEB_DATA.mkdir(parents=True, exist_ok=True)
    nbr_t, nbr_train_iou = fit_baseline()
    print(f"NBR baseline: threshold {nbr_t}/255 (NBR <= {1 - 2 * nbr_t / 255:.3f}), train IoU {nbr_train_iou:.4f}")

    featured_ids = [f[0] for f in FEATURED]
    test_ids = split_ids("test")
    assert set(featured_ids) <= set(test_ids), "featured scenes must come from the held-out test split"
    agg = {m: [np.zeros(256, "int64"), np.zeros(256, "int64")] for m in ("model", "nbr")}
    scenes, exported = [], {}
    card = dict(tp=0, fp=0, fn=0, tn=0)  # model-card protocol: every labelled pixel, observed or not
    sprite = Image.new("RGB", (128 * 12, 128 * 10))
    places = Image.new("RGB", (160 * len(FEATURED), 160))  # natural-colour thumbnails for the location list
    for i, sid in enumerate(test_ids):
        s = prepared(sid)
        prob = prob_score(np.load(OUT / "prob" / f"{sid}.npy").astype("float32"))
        row = dict(id=sid, lat=round(s["lat"], 4), lon=round(s["lon"], 4),
                   date=(datetime.date(int(sid[7:11]), 1, 1) + datetime.timedelta(int(sid[11:14]) - 1)).isoformat(),
                   valid=int(s["valid"].sum()), ref_burned=int((s["valid"] & (s["label"] == 1)).sum()))
        for name, score, t in (("model", prob, MODEL_THRESHOLD), ("nbr", s["nbr"], nbr_t)):
            pos, neg = hist_pair(score, s["label"], s["valid"])
            agg[name][0] += pos
            agg[name][1] += neg
            c = counts_at(pos, neg, t)
            assert c == counts(score >= t, s["label"], s["valid"])  # histogram route == direct route
            row[name] = c
        for k, v in counts(prob >= MODEL_THRESHOLD, s["label"], s["label"] != -1).items():
            card[k] += v
        scenes.append(row)
        sprite.paste(thumb(s["q"], s["observed"]), (128 * (i % 12), 128 * (i // 12)))

        if sid in featured_ids:
            label = s["label"].astype("uint8")  # int8 -1 wraps to 255 = unlabelled
            blob = s["q"].tobytes() + prob.tobytes() + label.tobytes()
            assert len(blob) == 512 * 512 * (6 * 2 + 2)
            (WEB_DATA / f"{sid}.bin.gz").write_bytes(gzip.compress(blob, 9, mtime=0))
            t = s["transform"]
            zone = int(sid[1:3])  # MGRS tile id carries the UTM zone
            assert s["crs"].to_dict().get("zone") == zone, (sid, s["crs"].to_dict())
            pct = percentiles(s["q"], s["observed"])
            places.paste(natural_thumb(s["q"], s["observed"], pct), (160 * featured_ids.index(sid), 0))
            exported[sid] = dict(
                row, file=f"{sid}.bin.gz", state=FEATURED[featured_ids.index(sid)][1],
                note=FEATURED[featured_ids.index(sid)][2],
                utm=dict(zone=zone, west=t.c, north=t.f, pixel=30),
                percentiles=pct,
                observed=int(s["observed"].sum()))
    sprite.save(WEB_DATA / "thumbs.jpg", quality=78)
    places.save(WEB_DATA / "places.jpg", quality=84)

    summary = {}
    for name, t in (("model", MODEL_THRESHOLD), ("nbr", nbr_t)):
        pos, neg = agg[name]
        c = counts_at(pos, neg, t)
        summary[name] = dict(threshold=t, counts=c, scores=scores(c), hist_pos=pos.tolist(), hist_neg=neg.tolist())
        print(name, "test:", c, {k: round(v, 4) for k, v in scores(c).items()})

    print("model, card protocol:", card, scores(card)["iou"])
    # Our independent implementation must agree with the official harness to float32 precision.
    assert abs(scores(card)["iou"] - 0.8484451174736023) < 1e-7
    manifest = dict(
        generated="pipeline/build.py",
        pixel_m=30, ha_per_pixel=HA_PER_PIXEL, size=512,
        layout="6 x uint16 LE reflectance*1e4 (blue, green, red, nir, swir1, swir2), uint8 model score, uint8 label (255 = unlabelled)",
        model=dict(name="Prithvi-EO-2.0-300M-BurnScars", card_iou=0.8752, card_miou=0.9300,
                   official_harness_iou=0.8484451174736023,  # `terratorch test` on this machine, see README
                   card_protocol=dict(counts=card, scores=scores(card))),
        nbr=dict(threshold=nbr_t, nbr_max=round(1 - 2 * nbr_t / 255, 4), train_iou=nbr_train_iou),
        summary=summary, featured=[exported[i] for i in featured_ids], scenes=scenes)
    (WEB_DATA / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")))
    print("wrote", len(exported), "scenes,", sum((WEB_DATA / e["file"]).stat().st_size for e in exported.values()) // 1024, "KB")


if __name__ == "__main__":
    main()
