@echo off
chcp 65001 >nul
title 红旗LINK 网页版
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [错误] 未检测到 Node.js，请先安装 Node.js 18 或更高版本。
  echo.
  pause
  exit /b 1
)
node server.mjs
if errorlevel 1 pause