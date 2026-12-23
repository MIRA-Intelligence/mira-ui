# Requires an isolated Windows CI worker. Refuses an existing MIRA installation.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$helper = Join-Path $root 'build\nsis\migration\bin\MiraMigration.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$work = Join-Path $env:TEMP ('mira-migration-tests-' + [guid]::NewGuid().ToString('N'))
$legacy = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\5682f52a-4f5e-5489-80d1-2a559fae9bac'
$journal = Join-Path $env:LOCALAPPDATA 'MIRA\Installer\migration.xml'
if ((Get-Service MiraEngine -ErrorAction SilentlyContinue) -or (Test-Path "HKLM:\$legacy") -or (Test-Path "HKCU:\$legacy") -or (Test-Path $journal)) { throw 'Tests require an isolated machine without legacy MIRA' }
New-Item -ItemType Directory $work -Force | Out-Null
& $compiler /nologo /target:exe /reference:System.ServiceProcess.dll /reference:System.Windows.Forms.dll "/out:$work\fixture.exe" "$root\build\nsis\migration\Fixture.cs"
if ($LASTEXITCODE) { throw 'Fixture compilation failed' }
$data = Join-Path $env:USERPROFILE '.mira'
$runtime = Join-Path $data 'runtime'
if (Test-Path $data) { throw 'Tests refuse to overwrite an existing MIRA home' }
New-Item -ItemType Directory $runtime -Force | Out-Null
[IO.File]::WriteAllText("$data\keep-user-data.txt", 'account and conversations must survive')
$dataHash = (Get-FileHash "$data\keep-user-data.txt").Hash
$unsafeHook = Join-Path $env:USERPROFILE 'Mira-Migration-Unsafe-Hook'
$script:testCount = 0
function Assert($condition, [string]$message) { if (!$condition) { throw $message }; $script:testCount++ }
function Invoke-Helper([string]$mode, [int]$expected = 0) {
  $p = Start-Process $helper -ArgumentList $mode,'--silent' -Wait -PassThru -NoNewWindow
  Assert ($p.ExitCode -eq $expected) "$mode returned $($p.ExitCode), expected $expected"
}
function New-Legacy([bool]$machine = $false) {
  $base = if ($machine) { $env:ProgramFiles } else { Join-Path $env:LOCALAPPDATA 'Programs' }
  $dir = Join-Path $base 'Mira Migration Fixture'
  New-Item -ItemType Directory "$dir\resources\bundled-engine\win32\mira-engine" -Force | Out-Null
  Copy-Item "$work\fixture.exe" "$dir\Uninstall MIRA.exe"
  Copy-Item "$work\fixture.exe" "$dir\MIRA.exe"
  Copy-Item "$work\fixture.exe" "$dir\resources\bundled-engine\win32\mira-engine\mira-engine.exe"
  New-Item -ItemType File "$dir\.mira-migration-fixture" -Force | Out-Null
  $key = if ($machine) { "HKLM:\$legacy" } else { "HKCU:\$legacy" }
  New-Item $key -Force | Out-Null
  Set-ItemProperty $key -Name UninstallString -Value "`"$dir\Uninstall MIRA.exe`""
  Set-ItemProperty $key -Name DisplayName -Value 'MIRA migration fixture'
  Set-ItemProperty $key -Name InstallLocation -Value $dir
  return $dir
}
function New-LegacyService([string]$dir, [bool]$running) {
  $wrapper = "$runtime\MiraEngineService.exe"
  Copy-Item "$work\fixture.exe" $wrapper -Force
  $escape = [Security.SecurityElement]
  $xml = '<service><id>MiraEngine</id><executable>' + $escape::Escape("$dir\resources\bundled-engine\win32\mira-engine\mira-engine.exe") + '</executable><env name="MIRA_HOME" value="' + $escape::Escape($data) + '"/><env name="USERPROFILE" value="' + $escape::Escape($env:USERPROFILE) + '"/></service>'
  [IO.File]::WriteAllText("$runtime\MiraEngineService.xml", $xml)
  [IO.File]::WriteAllText("$runtime\agent-service-state.json", '{"installed":true,"running":true,"service_mode":"windows-service","custom_preserve":"yes"}')
  [IO.File]::WriteAllText("$runtime\gateway-token", 'fixture-local-token-not-a-real-credential')
  New-Service MiraEngine -BinaryPathName "`"$wrapper`"" -StartupType Automatic | Out-Null
  if ($running) { Start-Service MiraEngine }
}
function Invoke-SystemWorker([string]$mode, [string]$sid, [string]$id) {
  $name = 'MIRA-Migration-Fixture-' + $id
  $action = New-ScheduledTaskAction -Execute $helper -Argument "$mode $sid $id --silent"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
  Register-ScheduledTask -TaskName $name -Action $action -Settings $settings -User SYSTEM -RunLevel Highest -Force | Out-Null
  try {
    Start-ScheduledTask -TaskName $name
    $deadline = [DateTime]::UtcNow.AddMinutes(2)
    do {
      Start-Sleep -Milliseconds 300
      $task = Get-ScheduledTask -TaskName $name
      $info = Get-ScheduledTaskInfo -TaskName $name
    } while (($task.State -ne 'Ready' -or $info.LastRunTime.Year -lt 2020) -and [DateTime]::UtcNow -lt $deadline)
    Assert ($task.State -eq 'Ready' -and $info.LastTaskResult -eq 0) "Cross-identity $mode failed: $($info.LastTaskResult)"
  } finally { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
}
try {
  Invoke-Helper 'inspect'
  Invoke-Helper 'migrate'
  Assert (!(Test-Path $journal)) 'Fresh installation unexpectedly created a migration journal'

  $dir = New-Legacy
  $deepFile = Join-Path $dir (('x' * 100) + '\' + ('y' * 100) + '.txt')
  New-Item -ItemType Directory (Split-Path $deepFile) -Force | Out-Null
  [IO.File]::WriteAllText($deepFile, 'deep payload survives recovery')
  Invoke-Helper 'migrate'
  Assert (!(Test-Path "$dir\MIRA.exe")) 'Old per-user app survived migration'
  Assert (!(Test-Path $unsafeHook)) 'Old service hook executed during uninstall'
  Invoke-Helper 'rollback'
  Assert (Test-Path "$dir\MIRA.exe") 'Cancelled install did not restore the old app'
  Assert ([IO.File]::ReadAllText($deepFile) -eq 'deep payload survives recovery') 'Long-path payload was not restored'
  Invoke-Helper 'migrate'
  Invoke-Helper 'commit'
  Assert (!(Test-Path $journal)) 'Successful migration left an active journal'

  $dir = New-Legacy
  New-Item -ItemType File "$dir\hold-open" | Out-Null
  $gui = Start-Process "$dir\MIRA.exe" -PassThru
  Start-Sleep -Seconds 2
  Invoke-Helper 'migrate' 32
  Assert (!$gui.HasExited -and (Test-Path "$dir\MIRA.exe")) 'Busy old UI was forcibly terminated or removed'
  Remove-Item "$dir\hold-open"
  Invoke-Helper 'migrate'
  Invoke-Helper 'commit'

  foreach ($running in @($false, $true)) {
    $dir = New-Legacy $true
    New-LegacyService $dir $running
    Invoke-Helper 'migrate'
    Assert (!(Get-Service MiraEngine -ErrorAction SilentlyContinue)) 'Legacy service remains installed'
    $state = Get-Content "$runtime\agent-service-state.json" -Raw | ConvertFrom-Json
    Assert (!$state.installed -and $state.custom_preserve -eq 'yes') 'Runtime metadata not preserved correctly'
    Invoke-Helper 'rollback'
    Assert (Test-Path "$dir\MIRA.exe") 'Rollback did not restore machine installation'
    Assert (((Get-Service MiraEngine).Status -eq 'Running') -eq $running) 'Rollback changed the previous service running state'
    Invoke-Helper 'migrate'
    Invoke-Helper 'commit'
  }

  $dir = New-Legacy $true
  New-LegacyService $dir $true
  New-Item -ItemType File "$runtime\fixture-busy" | Out-Null
  Invoke-Helper 'migrate' 32
  Assert ((Get-Service MiraEngine).Status -eq 'Running') 'Busy engine was stopped'
  Remove-Item "$runtime\fixture-busy"
  $originalXml = [IO.File]::ReadAllText("$runtime\MiraEngineService.xml")
  [IO.File]::WriteAllText("$runtime\MiraEngineService.xml", $originalXml.Replace($env:USERPROFILE, 'C:\Users\AnotherUser'))
  Invoke-Helper 'migrate' 41
  Assert ((Get-Service MiraEngine).Status -eq 'Running') 'Foreign service was stopped'
  [IO.File]::WriteAllText("$runtime\MiraEngineService.xml", $originalXml)
  New-Item -ItemType File "$dir\fail-uninstall" | Out-Null
  Invoke-Helper 'migrate' 71
  Assert (Test-Path "$dir\MIRA.exe") 'Failed uninstall lost old app'
  Assert ((Get-Service MiraEngine).Status -eq 'Running') 'Failed uninstall did not restore service'
  Assert (!(Test-Path $journal)) 'Recovered failure still blocks retries'
  Remove-Item "$dir\fail-uninstall"
  Invoke-Helper 'migrate'
  Invoke-Helper 'commit'

  # A distinct elevated identity must still target the original user's service.
  $dir = New-Legacy $true
  New-LegacyService $dir $true
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $id = [guid]::NewGuid().ToString('N')
  Invoke-SystemWorker 'cleanup' $sid $id
  Assert (!(Get-Service MiraEngine -ErrorAction SilentlyContinue)) 'Cross-identity cleanup left the old service'
  Assert (!(Test-Path "$env:WINDIR\System32\config\systemprofile\Mira-Migration-Unsafe-Hook")) 'Old hook ran against elevated identity profile'
  Invoke-SystemWorker 'restore' $sid $id
  Assert ((Get-Service MiraEngine).Status -eq 'Running') 'Cross-identity recovery failed'
  Remove-Item (Join-Path $env:ProgramData "MIRA-Installer-Backups\$id") -Recurse -Force
  Invoke-Helper 'migrate'
  Invoke-Helper 'commit'

  $dir = New-Legacy
  Remove-Item "$dir\Uninstall MIRA.exe"
  Invoke-Helper 'migrate' 41
  Assert (Test-Path "$dir\MIRA.exe") 'Missing uninstaller modified old app'
  Remove-Item "HKCU:\$legacy" -Recurse
  Remove-Item $dir -Recurse -Force

  Assert ((Get-FileHash "$data\keep-user-data.txt").Hash -eq $dataHash) 'User data changed'
  Assert (!(Test-Path $unsafeHook)) 'Wrong-profile legacy hook executed'
  Write-Output "Migration integration checks passed: $script:testCount"
} finally {
  # This directory was absent before the test and contains only fixture data.
  if (!(Get-Service MiraEngine -ErrorAction SilentlyContinue)) { Remove-Item $data -Recurse -Force }
  Remove-Item $work -Recurse -Force
}
