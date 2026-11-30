@echo off
title Genz Mind Bot
cd /d "%~dp0"
echo.
echo   ============================================
echo    GENZ MIND BOT - starting server
echo    http://localhost:8080
echo   ============================================
echo.
node server/index.js
pause
