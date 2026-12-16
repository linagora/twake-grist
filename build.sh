#!/usr/bin/env bash
# Builds the twake-grist image: grist-core at the commit of GRIST_CORE_SHA, with
# ext/ of this repository compiled in. Usage: ./build.sh [tag]
set -euo pipefail
cd "$(dirname "$0")"
GRIST_CORE_SHA=$(cat GRIST_CORE_SHA)
SRC=.grist-core
if [[ "$(git -C "$SRC" rev-parse HEAD 2>/dev/null)" != "$GRIST_CORE_SHA" ]]; then
  rm -rf "$SRC"
  git init -q "$SRC"
  git -C "$SRC" fetch -q --depth 1 https://github.com/gristlabs/grist-core "$GRIST_CORE_SHA"
  git -C "$SRC" checkout -q FETCH_HEAD
fi
# The front of the extension goes in ext/assets, which the image keeps
(cd front && npm ci --no-audit --no-fund && npx vite build --config vite.bar.config.ts && npx vite build --config vite.share.config.ts)
cp manifest/icon.svg ext/assets/icon.svg
cp front/assets/*.svg ext/assets/
# The licence and the notice of grist-core go in the image with the extension
cp LICENSE NOTICE ext/assets/
docker buildx build --load -t "twake-grist:${1:-dev}" \
  --build-arg GRIST_BUILD_CHANNEL=release \
  --build-arg GRIST_BUILD_COMMIT="${GRIST_CORE_SHA:0:7}" \
  --build-context ext=ext "$SRC"
