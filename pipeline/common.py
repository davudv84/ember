"""Shared paths and scene loading for the EMBER pipeline."""
from pathlib import Path

import numpy as np
import rasterio

ROOT = Path(__file__).resolve().parent.parent
DATASET = ROOT / "data" / "hf_dataset"
MODEL = ROOT / "data" / "hf_model"
OUT = ROOT / "data" / "out"
WEB_DATA = ROOT / "web" / "data"

BANDS = ["BLUE", "GREEN", "RED", "NIR_NARROW", "SWIR_1", "SWIR_2"]
PIXEL_M = 30.0
HA_PER_PIXEL = PIXEL_M * PIXEL_M / 10_000  # 0.09 ha


def split_ids(name):
    """Scene ids of the split published with the model (train / val / test)."""
    return [l.strip() for l in (MODEL / "splits" / f"{name}.txt").read_text().splitlines() if l.strip()]


def scene_paths(scene_id):
    stem = f"subsetted_512x512_HLS.S30.{scene_id}.4"
    for folder in ("training", "validation"):  # the dataset's own folders; the model card re-splits them
        img = DATASET / folder / f"{stem}_merged.tif"
        if img.exists():
            return img, DATASET / folder / f"{stem}.mask.tif"
    raise FileNotFoundError(scene_id)


def load_scene(scene_id):
    """Return reflectance (6,H,W float32), label (H,W int8: 1 burn, 0 not, -1 no label),
    valid (H,W bool), and georeferencing. Refuses scenes whose image and mask grids differ."""
    img_path, mask_path = scene_paths(scene_id)
    with rasterio.open(img_path) as src:
        refl = src.read().astype("float32")
        transform, crs, nodata = src.transform, src.crs, src.nodata
        lon, lat = src.lnglat()
    with rasterio.open(mask_path) as src:
        label = src.read(1)
        assert src.transform == transform and src.crs == crs, f"{scene_id}: image/mask grids differ"
    assert refl.shape == (6, 512, 512) and label.shape == (512, 512), scene_id
    # A few files carry float noise in the transform (30.000000000000004), hence the tolerance.
    assert abs(abs(transform.a) - PIXEL_M) < 1e-6 and abs(abs(transform.e) - PIXEL_M) < 1e-6, f"{scene_id}: pixel is not 30 m"
    assert transform.b == 0 and transform.d == 0, f"{scene_id}: grid is rotated"
    assert crs.linear_units == "metre", scene_id
    assert set(np.unique(label)) <= {-1, 0, 1}, scene_id
    # Valid = labelled and every band observed (the files declare 0.0 as no-data).
    observed = np.isfinite(refl).all(0) & (refl != nodata).all(0)
    valid = observed & (label != -1)
    return dict(id=scene_id, refl=refl, label=label.astype("int8"), valid=valid, observed=observed,
                transform=transform, crs=crs, lon=lon, lat=lat)


def nbr(refl):
    """Normalized Burn Ratio from a single date: (NIR - SWIR2) / (NIR + SWIR2)."""
    nir, swir2 = refl[3], refl[5]
    den = nir + swir2
    return np.where(den > 0, (nir - swir2) / np.where(den > 0, den, 1), 0).astype("float32")


def counts(pred, label, valid):
    """Confusion counts over valid pixels only."""
    p, y = pred[valid].astype(bool), label[valid] == 1
    return dict(tp=int((p & y).sum()), fp=int((p & ~y).sum()), fn=int((~p & y).sum()), tn=int((~p & ~y).sum()))


def scores(c):
    tp, fp, fn, tn = c["tp"], c["fp"], c["fn"], c["tn"]
    div = lambda a, b: a / b if b else float("nan")
    return dict(iou=div(tp, tp + fp + fn), precision=div(tp, tp + fp), recall=div(tp, tp + fn),
                iou_not_burned=div(tn, tn + fp + fn), accuracy=div(tp + tn, tp + fp + fn + tn))
