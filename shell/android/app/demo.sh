#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
dest=build/demoAssets
mkdir -p "$dest/mobile"
cp -R ../../../prototype/mobile/{index.html,css,js} "$dest/mobile/"
cp -R ../../../prototype/shared "$dest/"
cp ../../../THIRD_PARTY_NOTICES.md "$dest/"
sed -i 's/原型 · 模拟数据/离线体验 · 模拟数据/g' "$dest/mobile/index.html"
for js in "$dest"/mobile/js/*.js "$dest"/shared/{three.iife,site}.js; do node --check "$js"; done
cd ..
gradle -PofflineDemo=true :app:assembleDebug --no-daemon
