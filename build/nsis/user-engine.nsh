; Keep the bundle separate from standalone. Preserve explicit paths.
!include "LogicLib.nsh"
!ifndef BUILD_UNINSTALLER
Var miraMigrationStarted
Var miraMigrationCommitted
Var miraMigrationBusy
!endif

!macro customInit
  StrCpy $miraMigrationStarted "0"
  StrCpy $miraMigrationCommitted "0"
  StrCpy $miraMigrationBusy "0"
  InitPluginsDir
  File /oname=$PLUGINSDIR\MiraMigration.exe "${BUILD_RESOURCES_DIR}\nsis\migration\bin\MiraMigration.exe"
  !insertmacro GetDParameter $R0
  ${If} $perUserInstallationFolder == ""
  ${AndIf} $R0 == ""
    StrCpy $INSTDIR "$INSTDIR-bundle"
  ${EndIf}
!macroend

; Never kill processes by name across accounts or installations. A mapped
; executable cannot be opened for writing. Retry only the files in this install.
!macro miraCheckInUse EXE
  ${If} ${FileExists} "${EXE}"
    ${Do}
      ClearErrors
      FileOpen $R9 "${EXE}" a
      ${Unless} ${Errors}
        FileClose $R9
        ${ExitDo}
      ${EndUnless}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Please quit MIRA from the system tray, wait for tasks to finish, and retry." /SD IDCANCEL IDRETRY +3
      SetErrorLevel 32
      Quit
    ${Loop}
  ${EndIf}
!macroend

!macro customCheckAppRunning
  !insertmacro miraCheckInUse "$INSTDIR\MIRA.exe"
  !insertmacro miraCheckInUse "$INSTDIR\resources\bundled-engine\win32\mira-engine\mira-engine.exe"
!ifndef BUILD_UNINSTALLER
  migration_retry:
    StrCpy $miraMigrationStarted "1"
    DetailPrint "Checking the previous MIRA installation. User data will be preserved."
    StrCpy $miraMigrationBusy "1"
    ${If} ${Silent}
      nsExec::ExecToLog '"$PLUGINSDIR\MiraMigration.exe" migrate --silent'
    ${Else}
      nsExec::ExecToLog '"$PLUGINSDIR\MiraMigration.exe" migrate'
    ${EndIf}
    Pop $R8
    StrCpy $miraMigrationBusy "0"
    ${If} $R8 == "error"
    ${OrIf} $R8 == "timeout"
      StrCpy $R8 "40"
    ${EndIf}
    StrCmp $R8 "0" migration_done
    StrCmp $R8 "1223" migration_cancel
    IfSilent migration_cancel
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "MIRA could not finish migrating the old installation (code $R8). The new installation has not started. Resolve the issue shown by the migration assistant, then retry. Cancel to restore the previous installation." IDRETRY migration_retry
  migration_cancel:
    SetErrorLevel $R8
    !insertmacro miraRollback
    Quit
  migration_done:
!endif
!macroend

!macro customInstall
  nsExec::ExecToLog '"$PLUGINSDIR\MiraMigration.exe" commit --silent'
  Pop $R8
  StrCpy $miraMigrationCommitted "1"
  ${If} $R8 != "0"
    DetailPrint "MIRA was installed, but the migration backup could not be cleaned up (code $R8)."
  ${EndIf}
!macroend

!macro miraRollback
  ${If} $miraMigrationStarted == "1"
  ${AndIf} $miraMigrationCommitted != "1"
    StrCpy $miraMigrationStarted "0"
    DetailPrint "Restoring the previous MIRA installation..."
    ${If} ${Silent}
      nsExec::ExecToLog '"$PLUGINSDIR\MiraMigration.exe" rollback --silent'
    ${Else}
      nsExec::ExecToLog '"$PLUGINSDIR\MiraMigration.exe" rollback'
    ${EndIf}
    Pop $R8
    ${If} $R8 != "0"
      DetailPrint "Recovery needs attention (code $R8). Migration backups have been kept."
    ${EndIf}
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
; MUI owns .onUserAbort; register our guard through its supported callback.
!define MUI_CUSTOMFUNCTION_ABORT miraOnUserAbort
Function miraOnUserAbort
  ${If} $miraMigrationBusy == "1"
    Abort
  ${EndIf}
FunctionEnd

Function .onInstFailed
  !insertmacro miraRollback
FunctionEnd

Function .onGUIEnd
  !insertmacro miraRollback
FunctionEnd
!endif

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MIRA.UserDesktop"
  ${endIf}
!macroend
