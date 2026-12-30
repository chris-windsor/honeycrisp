#!/usr/bin/env bash
# Package the extension and publish it as a GitHub Release.
#
#   scripts/release.sh 1.0.0            # set version, build, tag, publish
#   scripts/release.sh 1.0.0 --draft    # same, but leave the release as a draft
set -euo pipefail

VERSION="${1:?usage: scripts/release.sh <version> [--draft]}"
DRAFT_FLAG=""; [[ "${2:-}" == "--draft" ]] && DRAFT_FLAG="--draft"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "error: version must look like 1.2.3" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# ── This project ─────────────────────────────────────────────────────────────
VERSION_FILE="src/manifest.json"
NAME="$(plutil -extract name raw -o - "$VERSION_FILE")"
FILE="honeycrisp"
EXTENSION_ID="pejdijmoenmkgeppbflobdenhhabjlaj"
OUT="$ROOT/build/release"
DIR="$OUT/$FILE-$VERSION"  # the folder people load with "Load unpacked"
ZIP="$DIR.zip"

set_version() {
  sed -i '' -E "s/^(  \"version\": )\"[^\"]*\"/\1\"$VERSION\"/" "$VERSION_FILE"
}

# Leaves the finished file at $ZIP, and fails if it isn't right.
build() {
  mkdir -p "$DIR"
  cp -R src/ "$DIR/"
  cp -R README.md LICENSE docs "$DIR/"  # docs/ too, so the README's icon and links work in the folder
  find "$DIR" -name .DS_Store -delete
  [[ "$(plutil -extract version raw -o - "$DIR/manifest.json")" == "$VERSION" ]] \
    || { echo "error: built version doesn't match $VERSION" >&2; exit 1; }
  # Without Apple's public key the extension gets another ID, and the Passwords helper won't talk to it.
  [[ "$(plutil -extract key raw -o - "$DIR/manifest.json" | base64 -D | shasum -a 256 | cut -c1-32 | tr '0-9a-f' 'a-p')" == "$EXTENSION_ID" ]] \
    || { echo "error: the manifest key doesn't give the ID $EXTENSION_ID" >&2; exit 1; }
  for f in README.md LICENSE docs/icon.png icons/icon16.png icons/icon32.png icons/icon128.png; do
    [[ -s "$DIR/$f" ]] || { echo "error: $f is missing from the build" >&2; exit 1; }
  done
  ditto -c -k --norsrc --keepParent "$DIR" "$ZIP"
}

INSTALL="1. Unzip and move the folder somewhere it can stay: the browser loads it from there every time.
2. Open \`chrome://extensions\` (\`brave://extensions\` in Brave). If **iCloud Passwords** is installed, remove it (this replaces it).
3. Turn on **Developer mode**, click **Load unpacked**, and choose the folder.
4. Click the extension's icon, then **Connect**, and type the 6-digit code from the macOS notification.

**Updating:** replace the folder's contents with the new ones and click the reload arrow in \`chrome://extensions\`.

Requires macOS 14 or later and Google Chrome or Brave, signed in to iCloud with Passwords turned on."
# ─────────────────────────────────────────────────────────────────────────────

[[ -z "$(git status --porcelain)" ]] || { echo "error: commit or stash your changes first" >&2; exit 1; }
git rev-parse "v$VERSION" >/dev/null 2>&1 && { echo "error: tag v$VERSION already exists" >&2; exit 1; }

rm -rf "$OUT"
set_version
build
[[ -f "$ZIP" ]] || { echo "error: build failed" >&2; exit 1; }
SHA="$(shasum -a 256 "$ZIP" | cut -d' ' -f1)"

git add "$VERSION_FILE"
git diff --cached --quiet || git commit -m "Release $VERSION" >/dev/null
git tag -a "v$VERSION" -m "$NAME $VERSION"
git push origin HEAD "v$VERSION"

NOTES="## Install
$INSTALL

**SHA-256** \`$SHA\`"
gh release create "v$VERSION" "$ZIP" --title "$NAME $VERSION" --notes "$NOTES" --generate-notes $DRAFT_FLAG
echo "✓ Released $NAME $VERSION"
