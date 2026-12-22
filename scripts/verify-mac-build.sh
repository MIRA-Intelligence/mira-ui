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
  test -x "$engine"
  lipo "$engine" -verify_arch "$(uname -m)"
  shasum -a 256 "$engine"
  hdiutil verify "$output/MIRA-$kind-$DESKTOP_VERSION-mac-$arch.dmg" >/dev/null
  runtime="$(dirname "$engine")/_internal"
  test -s "$runtime/base_library.zip"
  test -x "$runtime/uv"
  lipo "$runtime/uv" -verify_arch "$(uname -m)"
  node --input-type=module - "$(dirname "$engine")" <<'JS'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { sha256Directory } from './scripts/engine-payload-hash.mjs'

const dir = process.argv[2]
const exclude = ['mira-engine.manifest.json', 'mira-engine.feedback.json'].map(file => path.join(dir, file))
const manifest = JSON.parse(await readFile(exclude[0], 'utf8'))
assert.equal(manifest.checkedLaunchdUpdate, true)
assert.equal(manifest.arch, process.arch)
assert.equal(manifest.uiBundleVersion, process.env.DESKTOP_VERSION)
if (process.env.MIRA_ENGINE_RELEASE_TAG) {
  assert.equal(manifest.engineReleaseTag, process.env.MIRA_ENGINE_RELEASE_TAG)
}
const actual = await sha256Directory(dir, { exclude, includeLinks: true })
assert.equal(actual.sha256, manifest.sha256, 'Packaged Engine directory changed during bundling')
assert.equal(actual.size, manifest.size)
JS
fi
echo "Verified MIRA $kind $DESKTOP_VERSION for macOS $arch"
