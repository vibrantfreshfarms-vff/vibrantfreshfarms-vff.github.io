@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
  echo Python 3.10 or newer is required.
  echo Opening the official Python downloads page. Install it with the Python Launcher and Tkinter enabled, then run this file again.
  start "" "https://www.python.org/downloads/windows/"
  pause
  exit /b 1
)
py -3 -c "import tkinter" >nul 2>nul
if errorlevel 1 (
  echo Python was found but Tkinter is missing. Reinstall Python from python.org and include Tcl/Tk support.
  start "" "https://www.python.org/downloads/windows/"
  pause
  exit /b 1
)
where tailscale >nul 2>nul
if errorlevel 1 (
  if not exist "%ProgramFiles%\Tailscale\tailscale.exe" (
    echo Tailscale is not installed yet. Install it and sign in before starting the public backend.
    start "" "https://tailscale.com/download"
    echo You can continue to configure the local database in the wizard, then install Tailscale before pressing Launch.
    pause
  )
)
py -3 backend\setup_wizard.py
if errorlevel 1 pause
