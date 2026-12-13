# Registers two Windows tasks: "Kaytadan server" starts the server when you log in,
# "Kaytadan watchdog" checks every 3 minutes and after waking from sleep that it answers, and restarts it if not.
# Run once in PowerShell from the project folder:   powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1
# Remove it later with:                               powershell -ExecutionPolicy Bypass -File scripts\autostart.ps1 -Remove
param([switch]$Remove)

# a failure must not be followed by the success message
$ErrorActionPreference = "Stop"

$TaskName = "Kaytadan server"
$WatchName = "Kaytadan watchdog"
$Root = Split-Path -Parent $PSScriptRoot

if ($Remove) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $WatchName -Confirm:$false -ErrorAction SilentlyContinue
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

  # watchdog: every 3 minutes, at logon and 30 s after waking from sleep
  $wAction = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B //Nologo `"$(Join-Path $PSScriptRoot 'watchdog-hidden.vbs')`" `"$(Join-Path $PSScriptRoot 'watchdog.ps1')`"" -WorkingDirectory $Root
  $every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 3)
  $logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $logon.Delay = "PT1M"
  $wakeClass = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace Root/Microsoft/Windows/TaskScheduler
  $wake = New-CimInstance -CimClass $wakeClass -ClientOnly
  $wake.Enabled = $true
  $wake.Delay = "PT30S"
  $wake.Subscription = '<QueryList><Query Id="0" Path="System"><Select Path="System">*[System[Provider[@Name=''Microsoft-Windows-Power-Troubleshooter''] and EventID=1]]</Select></Query></QueryList>'
  $wSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName $WatchName -Action $wAction -Trigger @($every, $logon, $wake) -Settings $wSettings -Description "Kaytadan: перезапускает сервер, если он не отвечает (после сна и сбоев)" -Force | Out-Null
} catch {
  Write-Host "Не получилось: $($_.Exception.Message)"
  Write-Host "Если доступ запрещён, запустите PowerShell от имени администратора."
  exit 1
}
Write-Host "Готово: сервер будет запускаться при входе в Windows, сторож проверяет его каждые 3 минуты и после сна."
Write-Host "Журналы: $log и $(Join-Path $Root 'apps\server\data\watchdog.log')"
Write-Host "Запустить сейчас:  Start-ScheduledTask -TaskName '$TaskName'"
