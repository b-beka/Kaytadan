' Runs watchdog.ps1 without a window (otherwise PowerShell would flash every 3 minutes).
' Used by the "Kaytadan watchdog" task made in autostart.ps1. Argument: path to watchdog.ps1.
Option Explicit
Dim sh, q
q = Chr(34)
If WScript.Arguments.Count <> 1 Then WScript.Quit 2
Set sh = CreateObject("WScript.Shell")
WScript.Quit sh.Run("powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " & q & WScript.Arguments(0) & q, 0, True)
