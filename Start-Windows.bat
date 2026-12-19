@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (py -3 backend\launch.py) else (python backend\launch.py)
echo.
echo Backend stopped. Press any key to close.
pause >nul
