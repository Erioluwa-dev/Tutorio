#!/bin/sh
set -eu
cd "$(dirname "$0")/../ui"
dest="${1:?Pass a new absolute preview directory}"
mkdir "$dest" "$dest/fonts"
cp rede.html "$dest/index.html"
cp rede-mark.svg rede-dusk.webp rede.css rede-icons.svg rede-agent.js rede-study.css rede-study.js rede.js lucide-LICENSE.txt "$dest/"
cp fonts/*-latin-wght-normal.woff2 fonts/*-LICENSE.txt "$dest/fonts/"
