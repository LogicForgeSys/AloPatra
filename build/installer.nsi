; AloPatra installer (per user, no administrator rights needed)
Unicode true
!include "MUI2.nsh"
!define APP "AloPatra"
!define VERSION "1.0.1"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP}"

Name "${APP}"
OutFile "..\dist\AloPatra-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "AloPatra ${VERSION}"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\AloPatra.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open AloPatra"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "${APP} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Arnob"

!macro CloseCheck
  retry:
  IfFileExists "$INSTDIR\AloPatra.exe" 0 free
  ClearErrors
  FileOpen $0 "$INSTDIR\AloPatra.exe" a
  IfErrors 0 closeit
    MessageBox MB_RETRYCANCEL "Please close AloPatra, then press Retry." /SD IDCANCEL IDRETRY retry
    Abort
  closeit:
  FileClose $0
  free:
!macroend

Section "Install"
  !insertmacro CloseCheck
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  File /r "..\dist\win-unpacked\*.*"
  File "icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateShortCut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\AloPatra.exe"
  CreateShortCut "$DESKTOP\${APP}.lnk" "$INSTDIR\AloPatra.exe"

  ; Offer AloPatra for .pdf files (Windows lets only the user pick the default)
  WriteRegStr HKCU "Software\Classes\AloPatra.pdf" "" "PDF Document"
  WriteRegStr HKCU "Software\Classes\AloPatra.pdf\DefaultIcon" "" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "Software\Classes\AloPatra.pdf\shell\open\command" "" '"$INSTDIR\AloPatra.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "AloPatra.pdf" ""
  WriteRegStr HKCU "Software\AloPatra\Capabilities" "ApplicationName" "${APP}"
  WriteRegStr HKCU "Software\AloPatra\Capabilities" "ApplicationDescription" "PDF reader and editor"
  WriteRegStr HKCU "Software\AloPatra\Capabilities\FileAssociations" ".pdf" "AloPatra.pdf"
  WriteRegStr HKCU "Software\RegisteredApplications" "${APP}" "Software\AloPatra\Capabilities"

  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "Arnob"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
SectionEnd

Section "Uninstall"
  !insertmacro CloseCheck
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Classes\AloPatra.pdf"
  DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "AloPatra.pdf"
  DeleteRegValue HKCU "Software\RegisteredApplications" "${APP}"
  DeleteRegKey HKCU "Software\AloPatra"
  DeleteRegKey HKCU "${UNKEY}"
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
SectionEnd
