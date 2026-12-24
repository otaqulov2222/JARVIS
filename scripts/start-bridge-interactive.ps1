# Start JARVIS Bridge from the owner's normal unlocked Windows PowerShell (Default desktop).
# Preserves Vite on port 5173 and keeps ALLOW_WRITES=0 / GROQ_STT_ENABLED=false / FREE_ONLY=true.

$ErrorActionPreference = 'Stop'
$projectRoot = 'C:\Users\VAKSINA\Desktop\jarvis-main\jarvis-main'
Set-Location $projectRoot

Write-Host '=== Checking existing port 8787 owner ===' -ForegroundColor Cyan
$existing = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existing) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($existing.OwningProcess)" -ErrorAction SilentlyContinue
  if ($proc -and $proc.CommandLine -match 'bridge[\\/]server\.mjs') {
    Write-Host "Stopping verified JARVIS Bridge PID=$($proc.ProcessId) ($($proc.CommandLine))..." -ForegroundColor Yellow
    Stop-Process -Id $proc.ProcessId -Force
    Start-Sleep -Milliseconds 600
  } else {
    Write-Error "Port 8787 is occupied by an unrelated process (PID=$($existing.OwningProcess)): $($proc.CommandLine)"
    exit 1
  }
}

$env:JARVIS_ALLOW_WRITES = '0'
$env:GROQ_STT_ENABLED = 'false'
$env:JARVIS_FREE_ONLY = 'true'
$env:JARVIS_ALLOW_PAID_MODELS = 'false'
$env:JARVIS_AUTO_TOP_UP = 'false'

Write-Host '=== Starting JARVIS Bridge on Default interactive desktop ===' -ForegroundColor Green
node bridge/server.mjs
