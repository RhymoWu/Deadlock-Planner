@echo off
cd /d "%~dp0"
if exist "release\Deadlock Planner 3.0-alpha.1\Deadlock Planner.exe" (
    start "" "release\Deadlock Planner 3.0-alpha.1\Deadlock Planner.exe"
) else if exist "release\Deadlock Planner main\Deadlock Planner.exe" (
    start "" "release\Deadlock Planner main\Deadlock Planner.exe"
) else (
    call npm start
)
