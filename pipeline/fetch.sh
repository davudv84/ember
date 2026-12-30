#!/bin/sh
# Download the dataset and the model into data/ (about 6.5 GB on disk), then lay out
# the folder the official TerraTorch test command expects. Safe to re-run.
set -eu
cd "$(dirname "$0")/.."
ROOT=$(pwd)
HF=https://huggingface.co
MODEL=$HF/ibm-nasa-geospatial/Prithvi-EO-2.0-300M-BurnScars/resolve/main
DATA=$HF/datasets/ibm-nasa-geospatial/hls_burn_scars/resolve/main

mkdir -p data/hf_model/splits data/hf_dataset data/official/hls_burn_scars/data
for f in Prithvi_EO_V2_300M_BurnScars.pt burn_scars_config.yaml splits/train.txt splits/val.txt splits/test.txt; do
  [ -s "data/hf_model/$f" ] || curl -fL --retry 3 -o "data/hf_model/$f" "$MODEL/$f"
done

if [ ! -d data/hf_dataset/training ]; then
  curl -fL --retry 3 -o data/hf_dataset/hls_burn_scars.tar.gz "$DATA/hls_burn_scars.tar.gz"
  tar -xzf data/hf_dataset/hls_burn_scars.tar.gz -C data/hf_dataset
  rm data/hf_dataset/hls_burn_scars.tar.gz
fi

# The model's splits cut across the dataset's own training/validation folders,
# so the official harness needs every chip in one folder.
ln -sfn ../../hf_model/splits data/official/hls_burn_scars/splits
for f in "$ROOT"/data/hf_dataset/training/*.tif "$ROOT"/data/hf_dataset/validation/*.tif; do
  ln -sf "$f" data/official/hls_burn_scars/data/
done
cp pipeline/official_test.yaml data/official/test_config.yaml
echo "ready: $(ls data/official/hls_burn_scars/data | wc -l | tr -d ' ') files linked (expect 1608)"
