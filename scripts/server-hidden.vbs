' Runs the Kaytadan server without a window, so it cannot be closed by accident.
' Used by the task made in autostart.ps1. Arguments: pnpm.cmd, project folder, log file.
Option Explicit
Dim sh, q, a, code
q = Chr(34)
Set a = WScript.Arguments
If a.Count <> 3 Then WScript.Quit 2
Set sh = CreateObject("WScript.Shell")
' 0 = hidden window, True = wait, so the task shows as running while the server works
code = sh.Run("cmd.exe /c " & q & q & a(0) & q & " --dir " & q & a(1) & q & " run server >> " & q & a(2) & q & " 2>&1" & q, 0, True)
WScript.Quit code
