#!/bin/sh
# Packages dist/kantban with a pinned Node runtime for one platform, as a zip that needs nothing installed.
#   scripts/package-distribution.sh linux-x64|linux-arm64|darwin-arm64|win-x64
# Run `pnpm dist` first. The Node runtime is downloaded from nodejs.org and checked against its published checksums.
set -eu
PLATFORM="${1:?Give a platform: linux-x64, linux-arm64, darwin-arm64 or win-x64}"
NODE_VERSION="${NODE_VERSION:-v22.21.0}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
[ -f "$ROOT/dist/kantban/server.mjs" ] || { echo "Run 'pnpm dist' first." >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
NAME="kantban-$VERSION-$PLATFORM"
cp -R "$ROOT/dist/kantban" "$WORK/$NAME"

case "$PLATFORM" in win-*) ARCHIVE="node-$NODE_VERSION-$PLATFORM.zip" ;; *) ARCHIVE="node-$NODE_VERSION-$PLATFORM.tar.gz" ;; esac
BASE="https://nodejs.org/dist/$NODE_VERSION"
curl -fsSL -o "$WORK/$ARCHIVE" "$BASE/$ARCHIVE"
curl -fsSL -o "$WORK/SHASUMS256.txt" "$BASE/SHASUMS256.txt"
(cd "$WORK" && grep " $ARCHIVE\$" SHASUMS256.txt | { command -v sha256sum >/dev/null && sha256sum -c - || shasum -a 256 -c -; })

mkdir -p "$WORK/$NAME/node"
case "$PLATFORM" in
  win-*)
    (cd "$WORK" && unzip -q "$ARCHIVE")
    cp "$WORK/node-$NODE_VERSION-$PLATFORM/node.exe" "$WORK/$NAME/node/node.exe"
    rm "$WORK/$NAME/kantban"
    ;;
  *)
    mkdir -p "$WORK/$NAME/node/bin"
    tar -xzf "$WORK/$ARCHIVE" -C "$WORK" "node-$NODE_VERSION-$PLATFORM/bin/node"
    cp "$WORK/node-$NODE_VERSION-$PLATFORM/bin/node" "$WORK/$NAME/node/bin/node"
    rm "$WORK/$NAME/kantban.cmd"
    ;;
esac
cp "$WORK/node-$NODE_VERSION-$PLATFORM/LICENSE" "$WORK/$NAME/node/LICENSE" 2>/dev/null || true

mkdir -p "$ROOT/dist"
rm -f "$ROOT/dist/$NAME.zip"
(cd "$WORK" && zip -qr "$ROOT/dist/$NAME.zip" "$NAME")
echo "Packaged dist/$NAME.zip"
