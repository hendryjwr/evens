#!/bin/sh
# Copies only the app's own files to dist/ and stamps the release version.
# usage: scripts/build.sh <version> [output folder]
set -eu
cd "$(dirname "$0")/.."
out="${2:-dist}"
mkdir -p "$out"
cp -R index.html styles.css config.js manifest.webmanifest js icons fonts themes "$out/"
sed "s/const VERSION = 'dev'/const VERSION = '$1'/" sw.js > "$out/sw.js"
grep -q "const VERSION = '$1'" "$out/sw.js"
