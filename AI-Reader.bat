@echo off
chcp 65001 >nul
REM Unified double-click launcher and lifecycle manager for AI Reading Companion.
REM Starts both the local Reader server and standalone Antigravity CLI backend.
title AI Reading Companion - Launcher
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0manage-reader.ps1" %*
if errorlevel 1 pause
