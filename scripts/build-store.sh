#!/usr/bin/env bash
# Builds the Chrome Web Store zip from extension/ into dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(python3 -c "import json;print(json.load(open('extension/manifest.json'))['version'])")
OUT=dist/alock-$VERSION.zip
rm -rf dist/build && mkdir -p dist/build
cp -R extension/. dist/build/
find dist/build -name .DS_Store -delete
rm -f "$OUT"
(cd dist/build && zip -qr "../alock-$VERSION.zip" .)
rm -rf dist/build
echo "built $OUT ($(du -h "$OUT" | cut -f1))"
