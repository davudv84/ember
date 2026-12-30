# Third-party material

This repository contains or derives from the following works. Their terms apply
to those parts only; they do not license the rest of the repository.

## HLS Burn Scars dataset (CC BY 4.0)

Christopher Phillips, Sujit Roy, Kumar Ankur and Rahul Ramachandran, *HLS
Foundation Burnscars Dataset*, August 2023, doi:10.57967/hf/0956.
Source: https://huggingface.co/datasets/ibm-nasa-geospatial/hls_burn_scars
Licence: https://creativecommons.org/licenses/by/4.0/

Used in `web/data/`, `web/og.jpg` and `screenshots/`. Changes made: six scenes
repacked as integer arrays together with model scores, small JPEG composites
rendered from all 120 test scenes, and per-scene statistics computed. The
imagery is NASA's Harmonized Landsat and Sentinel-2 product; the masks were
derived by the dataset authors from Monitoring Trends in Burn Severity (MTBS)
perimeters.

## Prithvi-EO-2.0-300M-BurnScars (Apache License 2.0)

IBM and NASA. Szwarcman et al., arXiv:2412.02732.
Source: https://huggingface.co/ibm-nasa-geospatial/Prithvi-EO-2.0-300M-BurnScars
Licence text: [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)

`pipeline/official_test.yaml` is a modified copy of the model's
`burn_scars_config.yaml`: paths, device, precision and logging were changed so
the published checkpoint can be tested locally. The scores in `web/data/` are
outputs of the model. The weights are not included; `pipeline/fetch.sh`
downloads them from the source above.
