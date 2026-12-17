@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Безопасный вопрос — запуск

rem Адрес сайта. Порт по умолчанию 3000, можно переопределить переменной PORT.
if defined PORT (
  set "APP_PORT=%PORT%"
) else (
  set "APP_PORT=3000"
)
set "APP_URL=http://127.0.0.1:%APP_PORT%/"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [Ошибка] Node.js не найден.
  echo Установите Node.js 20 или новее с https://nodejs.org и запустите start.bat снова.
  echo.
  pause
  exit /b 1
)

rem Если сервер уже работает, второй раз его не запускаем — просто открываем сайт.
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-NetTCPConnection -LocalPort %APP_PORT% -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" >nul 2>nul
if not errorlevel 1 (
  echo Сервер уже запущен: %APP_URL%
  start "" "%APP_URL%"
  exit /b 0
)

rem Запускаем сервер в отдельном окне. Если рядом лежит .env, он подхватится сам.
if exist ".env" (
  start "" cmd /k "chcp 65001 >nul & title Безопасный вопрос — сервер & node --env-file=.env server.mjs"
) else (
  start "" cmd /k "chcp 65001 >nul & title Безопасный вопрос — сервер & node server.mjs"
)

rem Ждём, пока сервер начнёт принимать подключения (до 12 секунд).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$end = (Get-Date).AddSeconds(12); while ((Get-Date) -lt $end) { try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect('127.0.0.1', %APP_PORT%); $c.Close(); exit 0 } catch { Start-Sleep -Milliseconds 250 } }; exit 1" >nul 2>nul
if errorlevel 1 (
  echo.
  echo [Ошибка] Сервер не запустился. Посмотрите сообщение в окне «Безопасный вопрос — сервер».
  echo.
  pause
  exit /b 1
)

echo Сайт запущен: %APP_URL%
start "" "%APP_URL%"
exit /b 0
