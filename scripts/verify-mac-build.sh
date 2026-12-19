#!/usr/bin/env bash
# Check the app that electron-builder used for the DMG on this native runner.
set -euo pipefail

kind=${1:?expected standalone or bundle}
case "$kind" in
  standalone) output=release ;;
  bundle) output=release-bundle ;;
  *) exit 2 ;;
esac

case "$(uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) exit 2 ;;
esac
test "$(node -p process.arch)" = "$arch"
test -s "$output/MIRA-$kind-$DESKTOP_VERSION-mac-$arch.dmg"
apps=("$output"/mac*/MIRA.app/Contents)
test "${#apps[@]}" -eq 1
lipo "${apps[0]}/MacOS/MIRA" -verify_arch "$(uname -m)"
if [[ "$kind" == bundle ]]; then
  engine="${apps[0]}/Resources/bundled-engine/darwin/mira-engine"
  lipo "$engine" -verify_arch "$(uname -m)"
  shasum -a 256 "$engine"
fi
echo "Verified MIRA $kind $DESKTOP_VERSION for macOS $arch"
