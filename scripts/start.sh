#!/bin/sh
# Production startup script.
# Keep app boot separate from migrations so the web service can become healthy quickly.
set -e
exec node dist/main.js
