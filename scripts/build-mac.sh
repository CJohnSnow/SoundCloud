#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dist="$root/dist"
mkdir -p "$dist"
staging="$(mktemp -d "$dist/.build.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
app="$staging/声场.app"
contents="$app/Contents"

node_bin="$(node -p 'process.execPath')"
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
    echo "请使用 Node.js 22 或更新版本构建。" >&2
    exit 1
fi
lipo "$node_bin" -verify_arch arm64
if otool -L "$node_bin" | tail -n +2 | awk '{print $1}' | grep -Ev '^(/usr/lib/|/System/Library/)' | grep -q .; then
    echo "当前 Node.js 依赖外部动态库。请使用 nodejs.org 提供的 Apple Silicon 发行版。" >&2
    exit 1
fi

mkdir -p "$contents/MacOS" "$contents/Helpers" "$contents/Resources" "$staging/AppIcon.iconset"
xcrun swiftc -target arm64-apple-macosx13.5 -O "$root/desktop/main.swift" -o "$contents/MacOS/Soundfield"
xcrun swift "$root/desktop/make-icon.swift" "$staging/AppIcon.iconset"
iconutil -c icns "$staging/AppIcon.iconset" -o "$contents/Resources/AppIcon.icns"
cp "$root/desktop/Info.plist" "$contents/Info.plist"
cp "$root/desktop/lifecycle.mjs" "$contents/Resources/"
cp -R "$root/public" "$root/server" "$contents/Resources/"
cp "$node_bin" "$contents/Helpers/node"
node_license="$(dirname "$node_bin")/../LICENSE"
if [[ -f "$node_license" ]]; then
    cp "$node_license" "$contents/Resources/Node-LICENSE.txt"
fi
codesign --force --sign - "$contents/Helpers/node"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"

previous="$dist/声场.app"
if [[ -e "$previous" ]]; then
    mv "$previous" "$staging/previous.app"
fi
if ! mv "$app" "$dist"; then
    if [[ -d "$staging/previous.app" ]]; then mv "$staging/previous.app" "$previous"; fi
    exit 1
fi
echo "$previous"
