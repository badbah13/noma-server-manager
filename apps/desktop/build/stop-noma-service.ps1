param(
  [string]$DaemonJson = ''
)

# Stops the local Noma service before the uninstaller deletes Noma's own folders. It reads the
# service address and token from daemon.json, asks the service to shut down cleanly so running
# Minecraft servers stop in order, and waits for the service process to exit.
$ErrorActionPreference = 'SilentlyContinue'

if (-not $DaemonJson -or -not (Test-Path -LiteralPath $DaemonJson)) {
  exit 0
}

try {
  $info = Get-Content -LiteralPath $DaemonJson -Raw | ConvertFrom-Json
  if (-not $info -or -not $info.url -or -not $info.token) {
    exit 0
  }
  try {
    Invoke-RestMethod -Method Post -Uri ($info.url + '/api/daemon/shutdown') -Headers @{ Authorization = ('Bearer ' + $info.token) } -TimeoutSec 5 | Out-Null
  } catch {
  }
  $servicePid = 0
  try { $servicePid = [int]$info.pid } catch { $servicePid = 0 }
  if ($servicePid -gt 0) {
    $deadline = (Get-Date).AddSeconds(45)
    while ((Get-Date) -lt $deadline) {
      try {
        Get-Process -Id $servicePid -ErrorAction Stop | Out-Null
      } catch {
        break
      }
      Start-Sleep -Milliseconds 300
    }
    try { Stop-Process -Id $servicePid -Force -ErrorAction Stop } catch {
    }
  }
} catch {
}

exit 0
