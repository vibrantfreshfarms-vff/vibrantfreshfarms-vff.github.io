@echo off
setlocal
cd /d "%~dp0"
if not exist backend\.env (
  echo First run: opening the setup wizard.
  call Setup-Windows.bat
)
if not exist backend\.env (
  echo Setup was not completed, so the backend was not started.
  pause
  exit /b 1
)
where py >nul 2>nul
if errorlevel 1 (
  echo Python Launcher (py) is missing. Reinstall Python 3.10+ from python.org.
  pause
  exit /b 1
)
py -3 backend\launch.py
echo.
echo Backend stopped. Press any key to close.
pause >nul
