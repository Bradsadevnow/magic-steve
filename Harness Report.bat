@echo off
setlocal
cd /d "%~dp0"

rem The harness report (tools/harness-report.mjs): what the recorded games say is wrong with the harness.
rem Double-click it for this machine's games and every imported run, in the latest two environments.
rem Drop a run zip from the laptop (Run Setup's Export), or a folder of games, onto this file to import it first;
rem imports go to data\magic\imports and never mix with this machine's games.
rem The report is written to data\magic\harness-report.md and opened in Notepad. Game folders are only read.

node tools\harness-report.mjs %* --out data\magic\harness-report.md --json data\magic\harness-report.json
if errorlevel 1 (
  echo.
  echo The report could not be made. The message above says why.
  pause
  exit /b 1
)
start "" notepad "data\magic\harness-report.md"
