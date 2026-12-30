"""Run Prithvi-EO-2.0-300M-BurnScars on every scene of the held-out test split.

Writes data/out/prob/<scene>.npy (float32 burn probability) and prints the split-level IoU
so it can be compared with the figure on the model card.
"""
import sys
import time

import numpy as np
import torch
import yaml
from terratorch.tasks import SemanticSegmentationTask

from common import MODEL, OUT, counts, load_scene, scores, split_ids


def load_model(device):
    cfg = yaml.safe_load((MODEL / "burn_scars_config.yaml").read_text())
    args = cfg["model"]["init_args"]
    args["model_args"]["backbone_pretrained"] = False  # the checkpoint already holds the fine-tuned backbone
    task = SemanticSegmentationTask(**args)
    state = torch.load(MODEL / "Prithvi_EO_V2_300M_BurnScars.pt", map_location="cpu", weights_only=True)
    state = state.get("state_dict", state)
    missing, unexpected = task.load_state_dict(state, strict=False)
    # Loss buffers may be absent; any missing model weight would mean we are not running the published model.
    assert not [k for k in missing if k.startswith("model.")], missing[:5]
    assert not [k for k in unexpected if k.startswith("model.")], unexpected[:5]
    data = cfg["data"]["init_args"]
    mean = torch.tensor(data["means"]).view(1, 6, 1, 1)
    std = torch.tensor(data["stds"]).view(1, 6, 1, 1)
    return task.model.eval().to(device), mean.to(device), std.to(device)


def main(split="test"):
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    model, mean, std = load_model(device)
    (OUT / "prob").mkdir(parents=True, exist_ok=True)
    total = dict(tp=0, fp=0, fn=0, tn=0)
    total_card = dict(total)
    t0 = time.time()
    ids = split_ids(split)
    for i, sid in enumerate(ids):
        s = load_scene(sid)
        # Same preprocessing as the fine-tuning config: reflectance, no-data already 0, standardise per band.
        x = (torch.from_numpy(s["refl"]).unsqueeze(0).to(device) - mean) / std
        with torch.no_grad():
            logits = model(x).output
        prob = torch.softmax(logits.float(), dim=1)[0, 1].cpu().numpy()
        np.save(OUT / "prob" / f"{sid}.npy", prob.astype("float32"))
        pred = prob > 0.5  # identical to argmax over two classes
        for k, v in counts(pred, s["label"], s["valid"]).items():
            total[k] += v
        # The model card scores every labelled pixel (it ignores only label == -1).
        for k, v in counts(pred, s["label"], s["label"] != -1).items():
            total_card[k] += v
        if i % 20 == 0:
            print(f"{i + 1}/{len(ids)} {sid} {time.time() - t0:.0f}s", flush=True)
    print(f"device={device} scenes={len(ids)} seconds={time.time() - t0:.0f}")
    print("valid pixels (labelled and observed):", total, scores(total))
    print("model-card protocol (labelled pixels):", total_card, scores(total_card))


if __name__ == "__main__":
    main(*sys.argv[1:])
