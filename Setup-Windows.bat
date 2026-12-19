@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (py -3 backend\setup_wizard.py) else (python backend\setup_wizard.py)
if errorlevel 1 pause
