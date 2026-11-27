#!/usr/bin/env bash
# Sirve PDF Fácil en http://localhost:8080 para probarlo en este equipo.
# (Para que otros lo instalen hay que publicarlo en un sitio con https, ver README.)
cd "$(dirname "$0")"
node scripts/precache.mjs
echo "Abre http://localhost:${1:-8080} en Chrome o Edge (Ctrl+C para terminar)"
python3 -m http.server "${1:-8080}" --bind 127.0.0.1
