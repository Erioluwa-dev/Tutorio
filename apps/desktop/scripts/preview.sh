#!/bin/sh
set -eu
cd "$(dirname "$0")/../ui"
dest="${1:?Pass a new absolute preview directory}"
mkdir "$dest" "$dest/fonts"
cp rede.html "$dest/index.html"
cp rede-theme.js rede-theme.css rede-appearance.js rede-appearance.css rede-night.svg rede-parchment.svg rede-summit.svg rede-mark-dark.svg rede-course.css rede-storage.js rede-course.js rede-depth.js rede-logos.svg lobe-icons-LICENSE.txt rede-composer.css rede-mark.svg rede-logo.svg rede-logo-dark.svg rede-splash.css rede-splash.js rede-sources.css rede-sources.js rede-snow.svg rede.css rede-markdown.css rede-markdown.js rede-icons.svg rede-agent.js rede-live.js rede-proposals.css rede-proposals.js rede-study.css rede-notes.js rede-media.js rede-media.css rede-note-style.js rede-note-style.css rede-study.js rede.js lucide-LICENSE.txt "$dest/"
cp fonts/*-latin-wght-normal.woff2 fonts/*-LICENSE.txt "$dest/fonts/"
cp ../preview/retrieval.html ../preview/retrieval.css ../preview/retrieval.js "$dest/"
