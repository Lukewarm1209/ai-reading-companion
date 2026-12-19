' Silent launcher for AI Reading Companion.
' Runs PowerShell completely hidden (window style 0) with zero console flash.
Option Explicit

Dim fso, shell, scriptDir, managerPath, argList, i, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
managerPath = fso.BuildPath(scriptDir, "manage-reader.ps1")

argList = ""
If WScript.Arguments.Count > 0 Then
    For i = 0 To WScript.Arguments.Count - 1
        argList = argList & " " & Chr(34) & WScript.Arguments(i) & Chr(34)
    Next
Else
    argList = " -Action launch"
End If

cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & managerPath & Chr(34) & argList
shell.Run cmd, 0, False
