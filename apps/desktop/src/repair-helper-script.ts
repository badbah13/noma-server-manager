/**
 * Detached Windows helper for the "Fix app" repair. It runs outside the program folder so the
 * silent installer can replace program files. It waits for the Noma window process to exit,
 * runs the downloaded Setup exe, writes the result, and opens Noma again by itself.
 * It only removes the downloaded installer file in the repair staging folder. It never
 * receives or touches the user data folder.
 */
export const REPAIR_HELPER_SCRIPT = String.raw`param(
  [Parameter(Mandatory=$true)][int]$AppPid,
  [Parameter(Mandatory=$true)][string]$InstallerPath,
  [Parameter(Mandatory=$true)][string]$InstallDir,
  [Parameter(Mandatory=$true)][string]$AppExe,
  [Parameter(Mandatory=$true)][string]$StatusFile
)

$ErrorActionPreference = 'Stop'

function Write-RepairStatus {
  param([string]$Phase, [string]$Message, [string]$ErrorText = '')
  try {
    $payload = @{
      phase = $Phase
      message = $Message
      error = $ErrorText
      updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    }
    $json = $payload | ConvertTo-Json -Compress
    $tmp = "$StatusFile.tmp"
    [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $StatusFile -Force
  } catch {
  }
}

try {
  Write-RepairStatus -Phase 'installing' -Message 'Installing Noma Server Manager...'
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    $running = $false
    try {
      $proc = Get-Process -Id $AppPid -ErrorAction Stop
      if ($proc) { $running = $true }
    } catch {
      $running = $false
    }
    if (-not $running) { break }
    Start-Sleep -Milliseconds 300
  }
  Start-Sleep -Milliseconds 700
  $installerArgs = @('/S', '--updated', '/currentuser', ('/D=' + $InstallDir))
  $installer = Start-Process -FilePath $InstallerPath -ArgumentList $installerArgs -PassThru -Wait
  $code = $installer.ExitCode
  if ($code -ne 0) {
    throw "The installer exited with code $code."
  }
  if (-not (Test-Path -LiteralPath $AppExe)) {
    throw 'The installer finished but the Noma program file was not found.'
  }
  Write-RepairStatus -Phase 'restarting' -Message 'Starting Noma Server Manager...'
  Start-Process -FilePath $AppExe | Out-Null
  Start-Sleep -Milliseconds 500
  Write-RepairStatus -Phase 'done' -Message 'Fix app finished. Noma was repaired and your servers and settings are still here.'
} catch {
  $reason = $_.Exception.Message
  if (-not $reason) { $reason = 'The repair did not finish.' }
  Write-RepairStatus -Phase 'error' -Message 'The repair did not finish.' -ErrorText $reason
  try {
    if (Test-Path -LiteralPath $AppExe) { Start-Process -FilePath $AppExe | Out-Null }
  } catch {
  }
} finally {
  try { Remove-Item -LiteralPath $InstallerPath -Force -ErrorAction SilentlyContinue } catch {
  }
}
`;
