@echo off
cd /d "%~dp0"
if exist "release\Deadlock Planner 2.0-alpha.0\Deadlock Planner.exe" (
    start "" "release\Deadlock Planner 2.0-alpha.0\Deadlock Planner.exe"
) else (
    call npm start
)
