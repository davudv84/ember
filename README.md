# Ember

Where did the wildfire burn? Ember shows real satellite images taken after
wildfires, the area an AI model marked as burned, and how that compares with the
outline fire analysts drew. It is written for visitors with no science
background, with the full numbers one click away.

Ember is an independent project that uses publicly available NASA resources. It
is not affiliated with or endorsed by NASA, IBM, USGS or the USDA Forest Service.
It **evaluates a published, pretrained model**; no model was trained here.

**Live demo:** https://ember-burn-map.vercel.app

![Ember comparing the model's burned area with the reference map for a scene in Washington state](screenshots/1440x900-3-check.png)

| Estimate | Technical details | Phone |
|---|---|---|
| ![The model's estimate in amber over the natural-colour image](screenshots/1440x900-2-result.png) | ![Per-scene area, IoU, precision and recall](screenshots/1440x900-4-details.png) | ![The estimate on a phone](screenshots/390x844-2-result.png) |

## Run it

Needs Node.js with npm (tested with Node 24) and Python 3. There is nothing to
install or build.

```bash
git clone https://github.com/davudv84/ember.git
cd ember
npm start
```

Open http://localhost:8137. Run the tests with:

```bash
npm test
```

The 14 tests recount the six exported scenes with the browser's own code and
check that every count equals the Python pipeline's, then check the guide's
states and sentences.

## Results

Burn-scar class, pooled over the 120 held-out test scenes, run on an M1 Pro.

| Method and protocol | IoU | Precision | Recall |
|---|---|---|---|
| Prithvi-EO-2.0, valid pixels only (what the page uses) | 84.9 | 89.6 | 94.2 |
| Prithvi-EO-2.0, official `terratorch test` command | 84.8 | 89.5 | 94.2 |
| Prithvi-EO-2.0, as published on the model card | 87.5 | – | – |
| NBR threshold baseline (cut-off fitted on train) | 47.6 | 82.0 | 53.2 |

**The published 87.5 did not reproduce.** The official test command and Ember's
independent scoring agree with each other to eight digits, so the gap is not in
Ember's scoring code. Its cause is unknown. Per scene, the median IoU is 87.3%
and the lowest is 4.5%.

### Evaluation splits

The split is the one published with the model: 524 training, 160 validation and
120 test scenes, with no scene in more than one list. It differs from the
dataset's own `training/` and `validation/` folders.

- **Test (120):** every reported score. All six scenes on the page come from here.
- **Train (524):** used here only to fit the NBR baseline's threshold.
- **Validation (160):** not used here.

## Reproduce the analysis

Needs Python 3.12 and about 7 GB of disk. The dataset and the model weights are
not in this repository; `pipeline/fetch.sh` downloads them from Hugging Face.
The official harness is configured for Apple Silicon; on other machines change
`accelerator` in `pipeline/official_test.yaml`.

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r pipeline/requirements.txt
sh pipeline/fetch.sh
.venv/bin/python pipeline/infer.py test
.venv/bin/python pipeline/build.py
```

`infer.py` writes one probability map per scene to `data/out/prob/`. `build.py`
fits the baseline, scores both methods and rewrites `web/data/`. It stops if the
pooled IoU drifts from the official harness figure by more than 1e-7.

To run the official harness, from the repository root:

```bash
cd data/official
../../.venv/bin/terratorch test -c test_config.yaml --ckpt_path ../hf_model/Prithvi_EO_V2_300M_BurnScars.pt
```

## Architecture

```
pipeline/     Python, run once offline
  fetch.sh      downloads the data and model, lays out the official test folder
  common.py     loads scenes; refuses mismatched grids, units or labels
  infer.py      runs the pretrained model on the test split
  build.py      fits the baseline, scores everything, exports web/data/
web/          static site, no build step or dependencies
  core.js       pixel arithmetic, shared with the tests
  flow.js       the guide's states and sentences
  app.js        drawing and controls
  sw.js         offline support
  data/         six packed scenes, thumbnails and scores for all 120
test/         Node tests
```

Scores ship as 8-bit integers and reflectance as lossless 16-bit integers, so
the browser recounts areas exactly as Python did. A pixel is scored only if all
six bands were observed and the mask has a label. Area is pixels × 0.09 ha. The
page loads nothing from other sites.

## Limitations

- The reference is a mapped fire perimeter, not ground truth. It includes
  unburned islands and can post-date or pre-date the image, so some "errors"
  are the label's.
- One image per fire, so no before-and-after comparison and no burn severity.
- United States only, 2018 to 2021, in chips chosen to contain fires. The scores
  say nothing about other regions or about detecting whether a fire happened.
- The model's confidence runs high: at a stated 80%, the reference agrees about
  67% of the time.
- Results are precomputed. The browser re-thresholds stored scores; it does not
  run the model. Not fit for emergency use.

## Sources and licences

| What | Source | Licence |
|---|---|---|
| Imagery and labels | [HLS Burn Scars](https://huggingface.co/datasets/ibm-nasa-geospatial/hls_burn_scars): 804 chips, 512 × 512, 30 m, six bands | CC BY 4.0 |
| Model and splits | [Prithvi-EO-2.0-300M-BurnScars](https://huggingface.co/ibm-nasa-geospatial/Prithvi-EO-2.0-300M-BurnScars), [paper](https://arxiv.org/abs/2412.02732) | Apache 2.0 |
| Satellite product | [Harmonized Landsat and Sentinel-2](https://hls.gsfc.nasa.gov/), NASA | via the dataset |
| Fire perimeters | [MTBS](https://mtbs.gov/), USGS and USDA Forest Service | via the dataset |

Attribution and changes are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
No licence has been chosen yet for Ember's own code.
