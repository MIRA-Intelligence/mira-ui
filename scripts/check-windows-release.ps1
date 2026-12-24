# Run on release builds, after electron-builder packages the binaries.
param([ValidateSet('bundle', 'standalone')][string]$Variant = 'bundle')
$ErrorActionPreference = 'Stop'
$allowUnsigned = $env:MIRA_SIGN_RELEASE -eq '0'
if ($allowUnsigned -and $env:RELEASE_TAG -ne 'v0.7.1') {
  throw 'Unsigned public releases are allowed only for the explicit v0.7.1 exception'
}
$outputDir = if ($Variant -eq 'bundle') { 'release-bundle' } else { 'release' }
$setups = @(Get-Item -Path "$outputDir/*-setup.exe")
if ($setups.Count -ne 1) { throw "Expected exactly one Windows $Variant installer" }
$files = @($setups[0].FullName, "$outputDir/win-unpacked/MIRA.exe")
if ($Variant -eq 'bundle') {
  $files += @('release-bundle/win-unpacked/resources/bundled-engine/win32/mira-engine/mira-engine.exe',
    'build/nsis/migration/bin/MiraMigration.exe')
}
$publisher = $null
foreach ($file in $files) {
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  if ($allowUnsigned) {
    if ($sig.Status -ne 'NotSigned') {
      throw "Expected explicitly unsigned v0.7.1 file: $file ($($sig.Status))"
    }
  } else {
    if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) {
      throw "A valid timestamped signature is required for $file ($($sig.Status))"
    }
    if (!$publisher) { $publisher = $sig.SignerCertificate.Thumbprint }
    if ($publisher -ne $sig.SignerCertificate.Thumbprint) { throw "Publisher mismatch for $file" }
  }
  Get-FileHash -LiteralPath $file
}
if ($allowUnsigned) {
  $notice = 'Windows v0.7.1 is unsigned. SmartScreen or managed-device policies may warn or block installation.'
  Write-Output "::notice::$notice"
  if ($env:GITHUB_STEP_SUMMARY) { Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $notice }
}
