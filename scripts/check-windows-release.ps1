# Run on release builds, after electron-builder signs the binaries.
$ErrorActionPreference = 'Stop'
$setups = @(Get-Item -Path 'release-bundle/*-setup.exe')
if ($setups.Count -ne 1) { throw 'Expected exactly one Windows bundle installer' }
$files = @($setups[0].FullName, 'release-bundle/win-unpacked/MIRA.exe',
  'release-bundle/win-unpacked/resources/bundled-engine/win32/mira-engine/mira-engine.exe',
  'build/nsis/migration/bin/MiraMigration.exe')
foreach ($file in $files) {
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) {
    throw "A valid timestamped signature is required for $file ($($sig.Status))"
  }
  if (!$publisher) { $publisher = $sig.SignerCertificate.Thumbprint }
  if ($publisher -ne $sig.SignerCertificate.Thumbprint) { throw "Publisher mismatch for $file" }
  Get-FileHash -LiteralPath $file
}
