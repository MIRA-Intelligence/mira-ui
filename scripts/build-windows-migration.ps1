$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path $compiler)) { throw 'The Windows .NET Framework compiler is required on the build runner.' }
$out = Join-Path $root 'build\nsis\migration\bin'
New-Item -ItemType Directory $out -Force | Out-Null
& $compiler /nologo /codepage:65001 /target:exe /platform:anycpu /optimize+ /reference:System.ServiceProcess.dll /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll /reference:System.Xml.dll /reference:System.Core.dll "/out:$out\MiraMigration.exe" (Join-Path $root 'build\nsis\migration\Migration.cs')
if ($LASTEXITCODE -ne 0) { throw 'Migration helper compilation failed' }
