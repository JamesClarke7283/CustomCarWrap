#!/bin/sh
# Needs the Tailwind v4 CLI: a `tailwindcss` binary, or npm (npx fetches it).
# Pass --watch while editing.
cd "$(dirname "$0")/.." || exit 1
if command -v tailwindcss >/dev/null; then run="tailwindcss"; else run="npx @tailwindcss/cli"; fi
exec $run -i customcarwrap/styles/input.css -o customcarwrap/static/css/app.css --minify "$@"
