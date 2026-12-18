; Keep the bundle separate from standalone. Preserve explicit paths.
!macro customInit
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
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MIRA.UserDesktop"
  ${endIf}
!macroend
