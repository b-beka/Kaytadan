# Kaytadan watchdog: checks that the server answers and restarts it if it doesn't.
# Runs every 3 minutes, at logon and right after the laptop wakes up (task made in autostart.ps1).
# Writes to apps\server\data\watchdog.log only when something is wrong.
$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $PSScriptRoot
$Log = Join-Path $Root "apps\server\data\watchdog.log"
$Task = "Kaytadan server"
$Health = "http://127.0.0.1:3000/api/health"

function Write-Log($msg) {
  if ((Test-Path $Log) -and (Get-Item $Log).Length -gt 1MB) { Move-Item $Log "$Log.old" -Force }
  Add-Content -Path $Log -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $msg" -Encoding UTF8
}
function Test-Server {
  try { (Invoke-WebRequest $Health -UseBasicParsing -TimeoutSec 20).StatusCode -eq 200 } catch { $false }
}
function Get-ServerNode {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'env-file-if-exists=\.env.*src[\\/]main\.ts' }
}

# one watchdog at a time (wake-up and the 3-minute timer can fire together)
$mutex = New-Object System.Threading.Mutex($false, "KaytadanWatchdog")
if (-not $mutex.WaitOne(0)) { exit 0 }
try {
  if (Test-Server) { exit 0 }

  # a server that is still starting gets two minutes
  $node = @(Get-ServerNode)
  $young = $node | Where-Object { $_.CreationDate -gt (Get-Date).AddMinutes(-2) }
  if ($young) { exit 0 }

  # more chances: when memory runs low Windows moves the server to disk and it answers
  # only after a minute or so; it recovers by itself, so restart only after ~2.5 minutes of silence
  for ($k = 0; $k -lt 3; $k++) {
    Start-Sleep 30
    if (Test-Server) { exit 0 }
  }

  Write-Log "server does not answer (processes: $($node.Count)) - restarting"
  Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
  # stopping the task leaves node running, so stop it by its command line
  foreach ($p in @(Get-ServerNode)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 15 -and (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }

  $ok = $false
  for ($try = 1; $try -le 4 -and -not $ok; $try++) {
    # wait until the old task instance is really gone, otherwise the start is ignored
    for ($i = 0; $i -lt 20 -and (Get-ScheduledTask -TaskName $Task).State -eq "Running" -and -not (Get-ServerNode); $i++) { Start-Sleep 1 }
    if (-not (Get-ServerNode)) { Start-ScheduledTask -TaskName $Task }
    $started = $false
    for ($i = 0; $i -lt 20 -and -not $started; $i++) { Start-Sleep 1; $started = [bool](Get-ServerNode) }
    if (-not $started) {
      Write-Log "try ${try}: server process did not appear (task: $((Get-ScheduledTask -TaskName $Task).State))"
      Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
      continue
    }
    for ($i = 0; $i -lt 30 -and -not $ok; $i++) { Start-Sleep 2; $ok = Test-Server }
    if (-not $ok) {
      Write-Log "try ${try}: process started but does not answer"
      Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
      foreach ($p in @(Get-ServerNode)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
      Start-Sleep 3
    }
  }
  if ($ok) { Write-Log "restarted, server answers" } else { Write-Log "restart failed - see server.log" }
} finally {
  $mutex.ReleaseMutex()
}
