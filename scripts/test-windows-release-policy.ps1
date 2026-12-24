# Exercise the real release gate with synthetic signature results. No private
# keys or signing service are needed; Windows packaging verifies real files.
$ErrorActionPreference = 'Stop'
$gate = Join-Path $PSScriptRoot 'check-windows-release.ps1'
$root = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$savedLocation = Get-Location
$savedMode = $env:MIRA_SIGN_RELEASE
$savedTag = $env:RELEASE_TAG
$savedSummary = $env:GITHUB_STEP_SUMMARY
$cases = @(
  @{ Name='explicit 0.7.1 unsigned'; Mode='0'; Tag='v0.7.1'; Status='NotSigned'; Pass=$true },
  @{ Name='future unsigned rejected'; Mode='0'; Tag='v0.7.2'; Status='NotSigned'; Pass=$false },
  @{ Name='RC unsigned rejected'; Mode='0'; Tag='v0.7.1rc1'; Status='NotSigned'; Pass=$false },
  @{ Name='missing opt-in rejected'; Mode=$null; Tag='v0.7.1'; Status='NotSigned'; Pass=$false },
  @{ Name='invalid signature rejected'; Mode='0'; Tag='v0.7.1'; Status='HashMismatch'; Pass=$false },
  @{ Name='signed with timestamp'; Mode='1'; Tag='v0.7.2'; Status='Valid'; Timestamp=$true; Pass=$true },
  @{ Name='missing timestamp rejected'; Mode='1'; Tag='v0.7.2'; Status='Valid'; Pass=$false },
  @{ Name='mixed publisher rejected'; Mode='1'; Tag='v0.7.2'; Status='Valid'; Timestamp=$true; Mixed=$true; Pass=$false },
  @{ Name='missing payload rejected'; Mode='0'; Tag='v0.7.1'; Status='NotSigned'; Missing=$true; Pass=$false }
)
function Get-AuthenticodeSignature {
  param([string]$LiteralPath)
  if (!(Test-Path -LiteralPath $LiteralPath)) { throw "Missing fixture: $LiteralPath" }
  $thumbprint = if ($scenario.Mixed -and $LiteralPath.EndsWith('MIRA.exe')) { 'different' } else { 'publisher' }
  [pscustomobject]@{
    Status = $scenario.Status
    TimeStamperCertificate = $(if ($scenario.Timestamp) { [pscustomobject]@{ Subject='timestamp' } } else { $null })
    SignerCertificate = [pscustomobject]@{ Thumbprint=$thumbprint }
  }
}
try {
  New-Item -ItemType Directory -Path $root | Out-Null
  Set-Location $root
  $env:GITHUB_STEP_SUMMARY = $null
  foreach ($variant in @('standalone', 'bundle')) {
    $outputDir = if ($variant -eq 'bundle') { 'release-bundle' } else { 'release' }
    $files = @("$outputDir/MIRA-$variant-0.7.1-win-x64-setup.exe", "$outputDir/win-unpacked/MIRA.exe")
    if ($variant -eq 'bundle') {
      $files += @('release-bundle/win-unpacked/resources/bundled-engine/win32/mira-engine/mira-engine.exe',
        'build/nsis/migration/bin/MiraMigration.exe')
    }
    foreach ($scenario in $cases) {
      foreach ($file in $files) {
        New-Item -ItemType Directory -Path (Split-Path $file) -Force | Out-Null
        Set-Content -LiteralPath $file -Value 'release-policy fixture'
      }
      if ($scenario.Missing) { Remove-Item -LiteralPath $files[-1] }
      $env:MIRA_SIGN_RELEASE = $scenario.Mode
      $env:RELEASE_TAG = $scenario.Tag
      $passed = $true
      try { & $gate -Variant $variant | Out-Null } catch { $passed = $false }
      if ($passed -ne $scenario.Pass) { throw "Unexpected gate result: $variant / $($scenario.Name)" }
      Write-Output "PASS: $variant / $($scenario.Name)"
    }
  }
} finally {
  Set-Location $savedLocation
  $env:MIRA_SIGN_RELEASE = $savedMode
  $env:RELEASE_TAG = $savedTag
  $env:GITHUB_STEP_SUMMARY = $savedSummary
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
