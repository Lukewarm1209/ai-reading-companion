@echo off
chcp 65001 >nul
REM Legacy entry point kept for compatibility; delegates to the unified manager.
title AI Reading Companion
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0manage-reader.ps1" %*
if errorlevel 1 pause
