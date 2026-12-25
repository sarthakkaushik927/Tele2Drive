; Hooks for electron-builder's assisted NSIS installer. electron-builder removes the copy registered
; in the scope being installed. These hooks also remove: an all-users copy when installing for one
; user, unregistered leftovers in the known folders (including the old "Tele2Drive" product name),
; stale shortcuts and the cached installer. User data in %APPDATA% is never touched, and only
; folders holding this product's own executable are considered (see t2dIsOurs).

; "TeleDrive Public" -> "Tele2Drive Public"; the personal build ("TeleDrive") -> "Tele2Drive".
!searchreplace T2D_OLD_NAME "${PRODUCT_FILENAME}" "TeleDrive" "Tele2Drive"

; Where the all-users copy is registered and how its uninstaller is started. test/test-installer.ts
; overrides these to exercise the same code without administrator rights.
!define /ifndef T2D_MACHINE_ROOT HKLM
!define /ifndef T2D_MACHINE_KEY "Software\${APP_GUID}"
!define /ifndef T2D_MACHINE_UNINSTALL_KEY "${UNINSTALL_REGISTRY_KEY}"
!define /ifndef T2D_MACHINE_VERB "runas"
!define /ifndef T2D_MACHINE_ARGS "/allusers /S --updated"
!define /ifndef T2D_MACHINE_SILENT IDNO

; in: folder. Runs a PowerShell expression over $$p, the processes started from that folder (the
; app in the tray and its rclone child), except this installer. out: its exit code.
!macro t2dProcesses EXPRESSION
  Exch $R0
  Push $R1
  System::Call "kernel32::GetCurrentProcessId() i .R1"
  System::Call 'kernel32::SetEnvironmentVariable(t "T2D_DIR", t "$R0\")'
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "$$p = @(Get-CimInstance -ClassName Win32_Process | ? { $$_.Path -and $$_.Path.StartsWith($$env:T2D_DIR, 'OrdinalIgnoreCase') -and $$_.ProcessId -ne $R1 }); ${EXPRESSION}"`
  Pop $R0
  Pop $R1
  Exch $R0
!macroend

!macro t2dCloseIn DIR
  Push "${DIR}"
  Call t2dIsOurs
  Pop $R0
  ${if} $R0 == "1"
    Push "${DIR}"
    Call t2dStopProcesses
  ${endIf}
!macroend

!macro t2dCheckIn DIR
  ${if} $R1 != "0"
    Push "${DIR}"
    Call t2dIsOurs
    Pop $R0
    ${if} $R0 == "1"
      Push "${DIR}"
      Call t2dIsRunning
      Pop $R1
    ${endIf}
  ${endIf}
!macroend

!macro customHeader
  ; Defining customCheckAppRunning turns off electron-builder's own include and variable.
  !include "getProcessInfo.nsh"
  Var pid

  !ifndef BUILD_UNINSTALLER
    Var t2dUserDir    ; folder of the copy registered for this user, "" when there is none
    Var t2dMachineDir ; folder of the copy registered for all users, "" when there is none

    ; in: folder. out: "1" when it holds this product (current or old name), otherwise "0".
    Function t2dIsOurs
      Exch $R0
      Push $R1
      StrCpy $R1 "0"
      ${if} $R0 != ""
      ${andIf} ${FileExists} "$R0\resources\*.*"
        ${if} ${FileExists} "$R0\${PRODUCT_FILENAME}.exe"
        ${orIf} ${FileExists} "$R0\Uninstall ${PRODUCT_FILENAME}.exe"
        ${orIf} ${FileExists} "$R0\${T2D_OLD_NAME}.exe"
        ${orIf} ${FileExists} "$R0\Uninstall ${T2D_OLD_NAME}.exe"
          StrCpy $R1 "1"
        ${endIf}
      ${endIf}
      StrCpy $R0 $R1
      Pop $R1
      Exch $R0
    FunctionEnd

    Function t2dIsRunning ; out: "0" when something runs from the folder
      !insertmacro t2dProcesses "if ($$p.Count) { exit 0 } else { exit 1 }"
    FunctionEnd
    Function t2dStopProcesses
      !insertmacro t2dProcesses "$$p | % { Stop-Process -Id $$_.ProcessId -Force }"
      Exch $R0
      Pop $R0
    FunctionEnd

    ; electron-builder's running-app check looks only in the new folder, misses a single process (such
    ; as an rclone left behind) and is skipped in the elevated half of an all-users setup.
    Function t2dCloseOldCopies
      Push $R0
      !insertmacro t2dCloseIn $INSTDIR
      !insertmacro t2dCloseIn $t2dUserDir
      ${if} $installMode == "all"
        !insertmacro t2dCloseIn $t2dMachineDir
      ${endIf}
      Sleep 300 ; let Windows release the files
      Pop $R0
    FunctionEnd

    ; Runs between the folder page and the installation; shows no page of its own.
    Function t2dBeforeInstall
      Push $R0
      Push $R1
      StrCpy $R1 "1"
      !insertmacro t2dCheckIn $INSTDIR
      !insertmacro t2dCheckIn $t2dUserDir
      ${if} $installMode == "all"
        !insertmacro t2dCheckIn $t2dMachineDir
      ${endIf}
      ${if} $R1 == "0"
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDOK +2
        Quit
        Call t2dCloseOldCopies
      ${endIf}
      Pop $R1
      Pop $R0
    FunctionEnd

    ; in: folder. Deletes a leftover copy. Only packaged files go; anything else in there is kept.
    Function t2dRemoveCopy
      Exch $R0
      Push $R1
      Push $R2
      GetFullPathName $R0 "$R0"
      Push $R0
      Call t2dIsOurs
      Pop $R1
      ${if} $R1 == "1"
        ; never the folder being installed to, nor a parent of it
        StrLen $R1 "$R0\"
        StrCpy $R2 "$INSTDIR\" $R1
        ${if} $R2 != "$R0\"
          DetailPrint "Removing the old copy in $R0"
          Push $R0
          Call t2dStopProcesses
          Sleep 300
          RMDir /r "$R0\locales"
          RMDir /r "$R0\resources"
          Delete "$R0\*.pak"
          Delete "$R0\*.dll"
          Delete "$R0\icudtl.dat"
          Delete "$R0\snapshot_blob.bin"
          Delete "$R0\v8_context_snapshot.bin"
          Delete "$R0\vk_swiftshader_icd.json"
          Delete "$R0\LICENSE.electron.txt"
          Delete "$R0\LICENSES.chromium.html"
          Delete "$R0\uninstallerIcon.ico"
          Delete "$R0\${T2D_OLD_NAME}.exe"
          Delete "$R0\Uninstall ${T2D_OLD_NAME}.exe"
          Delete "$R0\${PRODUCT_FILENAME}.exe"
          Delete "$R0\Uninstall ${PRODUCT_FILENAME}.exe"
          RMDir "$R0"
        ${endIf}
      ${endIf}
      ClearErrors
      Pop $R2
      Pop $R1
      Pop $R0
    FunctionEnd

    ; in: .lnk path. Deletes the shortcut when the program it opens no longer exists. A target on a
    ; drive that is not connected right now is not treated as missing.
    Function t2dRemoveStaleLink
      Exch $R0
      Push $R1
      Push $R2
      Push $R3
      Push $R4
      ${if} ${FileExists} "$R0"
        StrCpy $R3 ""
        System::Call "ole32::CoCreateInstance(g '{00021401-0000-0000-C000-000000000046}', p 0, i 1, g '{000214F9-0000-0000-C000-000000000046}', *p .R1) i .R4"
        ${if} $R4 == 0
          System::Call "$R1->0(g '{0000010B-0000-0000-C000-000000000046}', *p .R2) i .R4"
          ${if} $R4 == 0
            System::Call "$R2->5(w R0, i 0) i .R4"
            ${if} $R4 == 0
              System::Call "$R1->3(w .R3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .R4"
            ${endIf}
            System::Call "$R2->2()"
          ${endIf}
          System::Call "$R1->2()"
        ${endIf}
        StrCpy $R2 $R3 3
        ${if} $R3 != ""
        ${andIf} ${FileExists} "$R2*.*"
        ${andIfNot} ${FileExists} "$R3"
          WinShell::UninstShortcut "$R0"
          Delete "$R0"
        ${endIf}
      ${endIf}
      ClearErrors
      Pop $R4
      Pop $R3
      Pop $R2
      Pop $R1
      Pop $R0
    FunctionEnd

    ; Installing for one user while an all-users copy exists: electron-builder leaves it in place.
    Function t2dRemoveMachineCopy
      Push $R0
      Push $R1
      Push $R2
      Push $t2dMachineDir
      Call t2dIsOurs
      Pop $R0
      ${if} $R0 == "1"
        StrCpy $R1 "$t2dMachineDir\Uninstall ${PRODUCT_FILENAME}.exe"
        ${ifNot} ${FileExists} "$R1"
          StrCpy $R1 "$t2dMachineDir\Uninstall ${T2D_OLD_NAME}.exe"
        ${endIf}
        ${if} ${FileExists} "$R1"
          ${if} ${UAC_IsAdmin}
            StrCpy $R2 "open"
          ${else}
            StrCpy $R2 "${T2D_MACHINE_VERB}"
            MessageBox MB_YESNO|MB_ICONQUESTION "An older copy of ${PRODUCT_NAME}, installed for all users, is in:$\r$\n$t2dMachineDir$\r$\n$\r$\nRemove it? Windows will ask for administrator permission. Your sign-in, settings and files are kept." /SD ${T2D_MACHINE_SILENT} IDYES +2
            StrCpy $R2 ""
          ${endIf}
          ${if} $R2 != ""
            ; Started from its own protected folder. The uninstaller re-launches itself from the
            ; temp folder, so wait for its file to go instead of for the process.
            ClearErrors
            ExecShellWait "$R2" "$R1" "${T2D_MACHINE_ARGS}" SW_HIDE
            ${ifNot} ${errors}
              StrCpy $R0 0
              ${doWhile} ${FileExists} "$R1"
                IntOp $R0 $R0 + 1
                ${if} $R0 > 240
                  ${break}
                ${endIf}
                Sleep 500
              ${loop}
            ${endIf}
          ${endIf}
        ${endIf}
      ${endIf}
      ClearErrors
      Pop $R2
      Pop $R1
      Pop $R0
    FunctionEnd

    ; electron-builder ran the registered uninstaller; $R0 is its exit code, the error flag means it
    ; could not be started. Finish the removal by hand instead of refusing to install.
    Function t2dFinishUninstall
      Exch $R1 ; folder of the old copy
      ${if} ${errors}
      ${orIf} $R0 != 0
        DetailPrint "The old uninstaller did not finish (code $R0)."
        Push $R1
        Call t2dStopProcesses
        Push $R1
        Call t2dRemoveCopy
      ${endIf}
      ClearErrors
      Pop $R1
    FunctionEnd

    ; Unregistered leftovers and dead shortcuts, once the new version is in place.
    Function t2dSweep
      Push $R0
      Push $R1
      ReadRegStr $R0 ${T2D_MACHINE_ROOT} "${T2D_MACHINE_KEY}" InstallLocation
      Push $t2dUserDir
      Call t2dRemoveCopy
      ${if} ${UAC_IsAdmin}
        Push $t2dMachineDir
        Call t2dRemoveCopy
        ${if} $installMode != "all"
        ${andIf} $t2dMachineDir != ""
          Push $t2dMachineDir
          Call t2dIsOurs
          Pop $R1
          ${if} $R1 == "0"
            DeleteRegKey ${T2D_MACHINE_ROOT} "${T2D_MACHINE_KEY}"
            DeleteRegKey ${T2D_MACHINE_ROOT} "${T2D_MACHINE_UNINSTALL_KEY}"
          ${endIf}
        ${endIf}
        Push "$PROGRAMFILES64\${T2D_OLD_NAME}"
        Call t2dRemoveCopy
      ${endIf}
      ; A registered all-users copy the user chose to keep stays.
      GetFullPathName $R1 "$INSTDIR\..\${T2D_OLD_NAME}"
      ${if} $R1 != $R0
        Push $R1
        Call t2dRemoveCopy
      ${endIf}

      SetShellVarContext current ; cache, per-user programs and pinned links are always per user
      Push "$LOCALAPPDATA\Programs\${T2D_OLD_NAME}"
      Call t2dRemoveCopy
      Push "$LOCALAPPDATA\Programs\${PRODUCT_FILENAME}"
      Call t2dRemoveCopy
      ; electron-builder keeps a full copy of the installer for electron-updater, which is not used.
      !ifdef APP_INSTALLER_STORE_FILE
        Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
        GetFullPathName $R1 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}\.."
        RMDir "$R1"
      !endif
      Call t2dSweepLinks
      Push "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${T2D_OLD_NAME}.lnk"
      Call t2dRemoveStaleLink
      SetShellVarContext all
      Call t2dSweepLinks
      ${if} $installMode != "all"
        SetShellVarContext current
      ${endIf}
      ClearErrors
      Pop $R1
      Pop $R0
    FunctionEnd

    Function t2dSweepLinks
      Push "$DESKTOP\${T2D_OLD_NAME}.lnk"
      Call t2dRemoveStaleLink
      Push "$SMPROGRAMS\${T2D_OLD_NAME}.lnk"
      Call t2dRemoveStaleLink
      Push "$DESKTOP\${SHORTCUT_NAME}.lnk"
      Call t2dRemoveStaleLink
      Push "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
      Call t2dRemoveStaleLink
    FunctionEnd
  !endif
!macroend

!macro customPageAfterChangeDir
  Page custom t2dBeforeInstall
!macroend

; Remember where the old copies are: uninstalling and installing both rewrite these keys.
!macro customInit
  ReadRegStr $t2dUserDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $t2dMachineDir ${T2D_MACHINE_ROOT} "${T2D_MACHINE_KEY}" InstallLocation
  ; An elevated silent upgrade gets neither the wizard pages nor customCheckAppRunning.
  ${if} ${UAC_IsInnerInstance}
  ${andIf} ${Silent}
    Call t2dCloseOldCopies
  ${endIf}
  ClearErrors
!macroend

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    Call t2dCloseOldCopies
    ${if} $installMode != "all"
      Call t2dRemoveMachineCopy
    ${endIf}
  !endif
!macroend

; Both run right after the registered uninstaller of that scope and before the new files.
!macro customUnInstallCheck
  ${if} $installMode == "all"
    Push $t2dMachineDir
  ${else}
    Push $t2dUserDir
  ${endIf}
  Call t2dFinishUninstall
!macroend
!macro customUnInstallCheckCurrentUser
  Push $t2dUserDir
  Call t2dFinishUninstall
  ; Only runs when installing for all users: no per-user copy is registered from here on.
  DeleteRegKey HKCU "${INSTALL_REGISTRY_KEY}"
  DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"
!macroend

; WinFsp is required for the drive to accept files over 50 MB. Installed only when missing;
; Windows asks for administrator permission for it.
!macro customInstall
  Call t2dSweep
  IfFileExists "$PROGRAMFILES32\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$PROGRAMFILES64\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$INSTDIR\resources\vendor\winfsp.msi" 0 teledisco_winfsp_ok
    DetailPrint "Installing WinFsp (drive component)..."
    ExecWait '"$SYSDIR\msiexec.exe" /i "$INSTDIR\resources\vendor\winfsp.msi" /passive /norestart' $0
    DetailPrint "WinFsp: exit code $0"
  teledisco_winfsp_ok:
!macroend
