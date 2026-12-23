# WIN_CSC_LINK in release jobs is the base64 PFX also used by electron-builder.
$ErrorActionPreference = 'Stop'
if (!$env:WIN_CSC_LINK) { throw 'Windows release signing identity missing' }
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new(
  [Convert]::FromBase64String($env:WIN_CSC_LINK), $env:WIN_CSC_KEY_PASSWORD,
  [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
try {
  foreach ($file in @('bundled-engine/win32/mira-engine/mira-engine.exe', 'build/nsis/migration/bin/MiraMigration.exe')) {
    $sig = Set-AuthenticodeSignature -FilePath $file -Certificate $cert -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com'
    if ($sig.Status -ne 'Valid' -or !$sig.TimeStamperCertificate) { throw "Signing failed for $file ($($sig.Status))" }
  }
} finally { $cert.Dispose() }
