# =========================================================================
# Krikbuzz Live - Local Development Launcher (Windows PowerShell)
# Uses embedded PostgreSQL (PGlite) by default if DATABASE_URL is unset,
# OR connects to Docker PostgreSQL + Redis when .env is configured.
# =========================================================================

$root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Starting Krikbuzz Live backend (port 4000)..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root\server'; npm.cmd run dev"

Write-Host "Starting Krikbuzz Live Next.js frontend (port 3000)..." -ForegroundColor Cyan
Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$root\web'; npm.cmd run dev"

Write-Host "`nRun .\health_check.ps1 in a few seconds to verify ports 4000 and 3000." -ForegroundColor Green
