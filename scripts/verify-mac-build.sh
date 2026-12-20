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
  if [[ -d "$(dirname "$engine")/_internal" || -n "${MIRA_ENGINE_LOCAL_DIR:-}" ]]; then
    node --input-type=module - "$(dirname "$engine")" <<'JS'
import assert from 'node:assert/strict'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { sha256Directory } from './scripts/engine-payload-hash.mjs'

const dir = process.argv[2]
const exclude = ['mira-engine.manifest.json', 'mira-engine.feedback.json'].map(file => path.join(dir, file))
const manifest = JSON.parse(await readFile(exclude[0], 'utf8'))
assert.equal(manifest.checkedLaunchdUpdate, true)
const actual = await sha256Directory(dir, { exclude, includeLinks: true })
assert.equal(actual.sha256, manifest.sha256, 'Packaged Engine directory changed during bundling')
assert.equal(actual.size, manifest.size)
JS
  fi
fi
echo "Verified MIRA $kind $DESKTOP_VERSION for macOS $arch"
