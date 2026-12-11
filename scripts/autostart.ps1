# Registers a Windows task that starts the Kaytadan server when you log in.
# Run once in PowerShell from the project folder:   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1
# Remove it later with:                               powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Remove
param([switch]$Remove)

# a failure must not be followed by the success message
$ErrorActionPreference = "Stop"

$TaskName = "Kaytadan server"
$Root = Split-Path -Parent $PSScriptRoot

if ($Remove) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Автозапуск удалён."
  exit 0
}

# cmd.exe cannot run pnpm.ps1, so take the .cmd launcher
$pnpm = (Get-Command pnpm.cmd -ErrorAction Stop).Source
$log = Join-Path $Root "apps\server\data\server.log"
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

# no window: closing it by accident would stop the server; the log is next to the database
$hidden = Join-Path $PSScriptRoot "server-hidden.vbs"
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B //Nologo `"$hidden`" `"$pnpm`" `"$Root`" `"$log`"" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 3650)

try {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Description "Kaytadan: сайт и сервер на порту 3000" -Force | Out-Null
} catch {
  Write-Host "Не получилось: $($_.Exception.Message)"
  Write-Host "Если доступ запрещён, запустите PowerShell от имени администратора."
  exit 1
}
Write-Host "Готово: сервер будет запускаться при входе в Windows. Журнал: $log"
Write-Host "Запустить сейчас:  Start-ScheduledTask -TaskName '$TaskName'"
