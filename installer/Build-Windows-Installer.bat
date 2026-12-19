@echo off
setlocal
set "ROOT=%~dp0.."
set "ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if not exist "%ISCC%" set "ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if not exist "%ISCC%" (
  echo Inno Setup 6 is required to compile the installer.
  echo Opening the official download page.
  start "" "https://jrsoftware.org/isdl.php"
  echo Install Inno Setup 6, then run this file again.
  pause
  exit /b 1
)
if not exist "%ROOT%\installer-output" mkdir "%ROOT%\installer-output"
"%ISCC%" "/DSourceRoot=%ROOT%" "/O%ROOT%\installer-output" "%ROOT%\installer\VibrantFreshTracker.iss"
if errorlevel 1 (
  echo Installer compilation failed. Review the Inno Setup compiler output above.
  pause
  exit /b 1
)
echo Installer created at: %ROOT%\installer-output\VibrantFreshTrackerSetup.exe
pause
