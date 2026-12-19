@echo off
chcp 65001 >nul
title Economist Gemini Reader ^& Tutor
echo Starting Economist Gemini Reader on http://localhost:8765 ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8765 -OpenBrowser
pause
