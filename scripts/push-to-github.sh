#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

REPO_URL="${1:-}"
if [ -z "$REPO_URL" ]; then
  read -r -p "Paste your GitHub repo URL (e.g. https://github.com/USERNAME/mousaad-network-app.git): " REPO_URL
fi
if [ -z "$REPO_URL" ]; then
  echo "No repository URL entered."
  exit 1
fi

if [ ! -d ".git" ]; then
  git init -b main
fi

git add -A
if ! git diff --cached --quiet; then
  git commit -m "Update Mousaad Network App and Android APK CI"
fi

git branch -M main
git remote remove origin 2>/dev/null || true
git remote add origin "$REPO_URL"
git push -u origin main

echo ""
echo "Done! GitHub Actions is now building Mousaad-Network-App.apk automatically."
echo "Open your repository -> Actions / Releases tab in ~3 minutes to download and install the APK!"
