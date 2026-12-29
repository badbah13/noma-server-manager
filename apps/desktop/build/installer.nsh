; Custom uninstaller for Noma Server Manager.
; It asks one clear question before removing program files:
; "What should happen to Noma data?" with Keep selected by default.
; Nothing in Noma's data folders is deleted unless the user chooses Delete.
;
; Updates and "Fix app" run the uninstaller with --updated. That path never deletes data and
; never shows this page.

!ifdef BUILD_UNINSTALLER
  !include "LogicLib.nsh"
  !include "nsDialogs.nsh"

  Var nomaDataChoiceDialog
  Var nomaKeepDataRadio
  Var nomaDeleteDataRadio
  Var nomaDataChoice

  ; Default is always keep (0). This also covers silent uninstall, which skips the page.
  !macro customUnInit
    StrCpy $nomaDataChoice "0"
  !macroend

  !macro customUnWelcomePage
    UninstPage custom un.nomaDataChoicePage un.nomaDataChoicePageLeave

    Function un.nomaDataChoicePage
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      StrCpy $nomaDataChoice "0"
      !insertmacro MUI_HEADER_TEXT "What should happen to Noma data?" "Choose Keep or Delete before Noma Server Manager is removed."
      nsDialogs::Create 1018
      Pop $nomaDataChoiceDialog
      ${If} $nomaDataChoiceDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 0 100% 20u "Noma Server Manager is being removed. Choose what happens to the data Noma made or imported."
      Pop $0
      ${NSD_CreateRadioButton} 0 24u 100% 26u "Keep my data (default) - servers, worlds, configurations, backups and settings stay. Nothing is deleted."
      Pop $nomaKeepDataRadio
      ${NSD_Check} $nomaKeepDataRadio
      ${NSD_CreateRadioButton} 0 54u 100% 26u "Delete Noma data too - remove only Noma's own folders listed below."
      Pop $nomaDeleteDataRadio

      ${NSD_CreateLabel} 0 86u 100% 62u "If you choose Delete, Noma removes only these folders:$\r$\n  - $APPDATA\NomaServerManager (servers and worlds in Noma's folder, configurations, local backups, Java runtimes, logs, cache, settings, secrets)$\r$\n  - $LOCALAPPDATA\NomaServerManagerRuntime (Fix app downloads, helper tools, service copies)$\r$\n  - $LOCALAPPDATA\noma-updater and $LOCALAPPDATA\@nomadesktop-updater (update downloads)$\r$\nStop any running Minecraft server before deleting data. World files in use cannot be removed.$\r$\nNever deleted: server folders outside Noma's data folder, custom backup folders, your Minecraft launcher and its instances."
      Pop $0

      nsDialogs::Show
    FunctionEnd

    Function un.nomaDataChoicePageLeave
      ${NSD_GetState} $nomaDeleteDataRadio $0
      ${If} $0 == ${BST_CHECKED}
        StrCpy $nomaDataChoice "1"
      ${Else}
        StrCpy $nomaDataChoice "0"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customUnInstall
    ${IfNot} ${isUpdated}
      ; Stop the local Noma service for Keep and Delete so no service or server is left behind.
      ; This only stops processes; it does not delete any file.
      DetailPrint "Stopping Noma service..."
      InitPluginsDir
      SetOutPath $PLUGINSDIR
      File "/oname=noma-stop-service.ps1" "${BUILD_RESOURCES_DIR}\stop-noma-service.ps1"
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\noma-stop-service.ps1" -DaemonJson "$APPDATA\NomaServerManager\daemon.json"'
      Pop $0
      SetOutPath $INSTDIR
      ${If} $nomaDataChoice == "1"
        RMDir /r "$APPDATA\NomaServerManager"
        RMDir /r "$LOCALAPPDATA\NomaServerManagerRuntime"
        RMDir /r "$LOCALAPPDATA\noma-updater"
        RMDir /r "$LOCALAPPDATA\@nomadesktop-updater"
      ${EndIf}
    ${EndIf}
  !macroend
!endif
