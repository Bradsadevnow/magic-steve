@echo off
setlocal
cd /d "%~dp0"

rem Starts Magic Steve's server, or restarts it if it's already running.
rem Exit codes from the PowerShell step: 0 = fresh start, 10 = restarted, 1 = failed.
rem Only a fresh start opens the cockpit; an open tab reconnects on its own after a restart.
rem He runs on port 3740, beside the main Steve on 3737, and thinks with the model loaded in
rem Unsloth Studio (STEVE_BRAIN=local). Set STEVE_JOBS_BRAIN=openai to give his background jobs to GPT.
rem The OpenAI key for pictures and web search comes from the main repo's .env.local, then this
rem folder's own .env.local if there is one.

echo Starting Magic Steve...
powershell -NoProfile -Command "$dir = '%~dp0'; $restarted = $false; $env:PORT = '3740'; if (-not $env:STEVE_BRAIN) { $env:STEVE_BRAIN = 'local' }; $listen = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3740 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($listen) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $listen.OwningProcess); if ($p.Name -ne 'node.exe' -or $p.CommandLine -notlike '*server/index.mjs*') { Write-Host 'Port 3740 is in use by another program. Steve was not restarted.'; exit 1 }; Write-Host 'Magic Steve is already running. Restarting...'; Stop-Process -Id $p.ProcessId -Force; for ($i = 0; $i -lt 50 -and (Get-NetTCPConnection -LocalPort 3740 -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 100 }; $restarted = $true }; Start-Process -FilePath 'node' -ArgumentList '--env-file-if-exists=../../.env.local', '--env-file-if-exists=.env.local', 'server/index.mjs' -WorkingDirectory $dir; for ($i = 0; $i -lt 150; $i++) { if (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3740 -State Listen -ErrorAction SilentlyContinue) { if ($restarted) { exit 10 } else { exit 0 } }; Start-Sleep -Milliseconds 100 }; Write-Host 'Steve did not start within 15 seconds.'; exit 1"

if errorlevel 10 (
  echo Steve restarted. Open tabs will reconnect.
  exit /b 0
)
if errorlevel 1 (
  echo Could not start Steve.
  timeout /t 5 >nul
  exit /b 1
)

start "" "http://127.0.0.1:3740/controls"
