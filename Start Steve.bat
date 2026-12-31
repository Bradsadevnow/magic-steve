@echo off
setlocal
cd /d "%~dp0"

rem Starts Magic Steve's server, or restarts it if it's already running.
rem Exit codes from the PowerShell step: 0 = fresh start, 10 = restarted, 1 = failed.
rem Only a fresh start opens the cockpit; an open tab reconnects on its own after a restart.
rem He runs on port 3740, beside the main Steve on 3737, and thinks with GPT (STEVE_BRAIN=openai, since
rem 2026-12-15: it played best in decision replays and its daily free tokens cover the games). His background
rem jobs follow the cockpit's Chat brain choice (2026-12-20). Set STEVE_BRAIN=local before starting to use the model loaded in Unsloth Studio instead,
rem or STEVE_JOBS_BRAIN=local to keep only the jobs there.
rem The OpenAI key for pictures and web search comes from the main repo's .env.local, then this
rem folder's own .env.local if there is one.
rem It also starts the XMage server (the rules engine, port 17171) if it isn't running or starting yet,
rem in its own minimized window, logging to xmage-server.log beside the launchers. It takes about a minute
rem to be ready; Magic Steve doesn't wait for it. Close that window to stop it.
rem The door for ChatGPT and Claude on the web opens from New game when one of them takes a chair, not from here.

if not defined MAGIC_LAUNCHERS set "MAGIC_LAUNCHERS=C:/Users/bradl/dev"
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 17171 -State Listen -ErrorAction SilentlyContinue) { exit 0 }; if (Get-CimInstance Win32_Process -Filter \"Name='bash.exe'\" | Where-Object { $_.CommandLine -like '*run-xmage-server*' }) { exit 0 }; exit 1"
if errorlevel 1 (
  if exist "%MAGIC_LAUNCHERS%/run-xmage-server.sh" (
    echo Starting the XMage server...
    start "XMage server" /min "C:\Program Files\Git\bin\bash.exe" -c "bash '%MAGIC_LAUNCHERS%/run-xmage-server.sh' > '%MAGIC_LAUNCHERS%/xmage-server.log' 2>&1"
  ) else (
    echo No XMage launcher in %MAGIC_LAUNCHERS%; start the XMage server yourself.
  )
) else (
  echo The XMage server is already running.
)

echo Starting Magic Steve...
powershell -NoProfile -Command "$dir = '%~dp0'; $restarted = $false; $env:PORT = '3740'; if (-not $env:STEVE_BRAIN) { $env:STEVE_BRAIN = 'openai' }; $listen = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3740 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($listen) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $listen.OwningProcess); if ($p.Name -ne 'node.exe' -or ($p.CommandLine -notlike '*server/index.mjs*' -and $p.CommandLine -notlike '*server\index.mjs*')) { Write-Host 'Port 3740 is in use by another program. Steve was not restarted.'; exit 1 }; Write-Host 'Magic Steve is already running. Restarting...'; Stop-Process -Id $p.ProcessId -Force; for ($i = 0; $i -lt 50 -and (Get-NetTCPConnection -LocalPort 3740 -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 100 }; $restarted = $true }; Start-Process -FilePath 'node' -ArgumentList '--env-file-if-exists=../../.env.local', '--env-file-if-exists=.env.local', 'server/index.mjs' -WorkingDirectory $dir; for ($i = 0; $i -lt 150; $i++) { if (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3740 -State Listen -ErrorAction SilentlyContinue) { if ($restarted) { exit 10 } else { exit 0 } }; Start-Sleep -Milliseconds 100 }; Write-Host 'Steve did not start within 15 seconds.'; exit 1"

if errorlevel 10 (
  echo Steve restarted. Open tabs will reconnect.
  timeout /t 3 >nul 2>&1
  exit /b 0
)
if errorlevel 1 (
  echo Could not start Steve.
  timeout /t 5 >nul
  exit /b 1
)

start "" "http://127.0.0.1:3740/controls"
exit /b 0
