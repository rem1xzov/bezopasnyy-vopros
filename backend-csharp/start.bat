@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
title Безопасный вопрос — C#-бэкенд

rem Адрес сайта. Порт по умолчанию 3001, можно переопределить переменной PORT.
if defined PORT (
  set "APP_PORT=%PORT%"
) else (
  set "APP_PORT=3001"
)
set "APP_URL=http://127.0.0.1:%APP_PORT%/"

set "DOTNET_EXE="
for /f "delims=" %%i in ('where dotnet 2^>nul') do if not defined DOTNET_EXE set "DOTNET_EXE=%%i"
if not defined DOTNET_EXE if exist "%LOCALAPPDATA%\Microsoft\dotnet\dotnet.exe" set "DOTNET_EXE=%LOCALAPPDATA%\Microsoft\dotnet\dotnet.exe"
if not defined DOTNET_EXE (
  echo.
  echo [Ошибка] .NET SDK 8 не найден.
  echo Установите .NET 8 SDK с https://dotnet.microsoft.com и запустите start.bat снова.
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

rem Запускаем C#-бэкенд в отдельном окне. Файл .env в корне проекта подхватится сам.
set "PORT=%APP_PORT%"
start "" "%DOTNET_EXE%" run --project "backend-csharp\BezopasnyyVopros.Backend.csproj" -c Release

rem Ждём, пока сервер начнёт принимать подключения (первая сборка может занять время).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$end = (Get-Date).AddSeconds(60); while ((Get-Date) -lt $end) { try { $c = New-Object System.Net.Sockets.TcpClient; $c.Connect('127.0.0.1', %APP_PORT%); $c.Close(); exit 0 } catch { Start-Sleep -Milliseconds 400 } }; exit 1" >nul 2>nul
if errorlevel 1 (
  echo.
  echo [Ошибка] Сервер не запустился. Посмотрите сообщение в окне «Безопасный вопрос — C#-бэкенд».
  echo.
  pause
  exit /b 1
)

echo Сайт запущен: %APP_URL%
start "" "%APP_URL%"
exit /b 0
