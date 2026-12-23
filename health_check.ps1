# =========================================================================
# Krikbuzz Live - System Health Checker (inspired by E:\SOA_S52\SDP_48)
# =========================================================================

function Test-PortOpen ($port) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $asyncResult = $client.BeginConnect('127.0.0.1', [int]$port, $null, $null)
        if ($asyncResult.AsyncWaitHandle.WaitOne(1000, $false)) {
            $client.EndConnect($asyncResult)
            $client.Close()
            return $true
        }
        $client.Close()
    } catch {
        return $false
    }
    return $false
}

Write-Host "`n=========================================================================" -ForegroundColor Cyan
Write-Host "                 KRIKBUZZ LIVE - SYSTEM HEALTH STATUS                    " -ForegroundColor Cyan
Write-Host "=========================================================================" -ForegroundColor Cyan

$services = @(
    @{ Name = "PostgreSQL Database";  Port = 5432; Url = "localhost:5432 (krikbuzz_live)" },
    @{ Name = "Redis Pub/Sub Bus";    Port = 6379; Url = "localhost:6379" },
    @{ Name = "Krikbuzz API + WS #1"; Port = 4000; Url = "http://localhost:4000/api/health" },
    @{ Name = "Krikbuzz API + WS #2"; Port = 4001; Url = "http://localhost:4001/api/health (2-instance mode)" },
    @{ Name = "Next.js Web (Thread)"; Port = 3000; Url = "http://localhost:3000" }
)

foreach ($s in $services) {
    $isOpen = Test-PortOpen $s.Port
    $status = if ($isOpen) { "[ONLINE] " } else { "[OFFLINE]" }
    $color  = if ($isOpen) { "Green" } else { "DarkGray" }
    Write-Host ("{0,-24} | Port {1,-5} | {2} | {3}" -f $s.Name, $s.Port, $status, $s.Url) -ForegroundColor $color
}

Write-Host "`n--- API Contract Health Check ---" -ForegroundColor Yellow
try {
    $health = Invoke-RestMethod -Uri "http://localhost:4000/api/health" -TimeoutSec 3 -ErrorAction Stop
    Write-Host ("  GET /api/health -> " + ($health | ConvertTo-Json -Compress)) -ForegroundColor Green
} catch {
    Write-Host "  GET /api/health unreachable: $($_.Exception.Message)" -ForegroundColor Gray
}
Write-Host "=========================================================================`n" -ForegroundColor Cyan
