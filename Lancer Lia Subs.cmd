@echo off
setlocal
cd /d "%~dp0"
rem Lia Subs - lance l'application installée (ou la version portable / les sources en repli).
set "APP=%LOCALAPPDATA%\Programs\Lia Subs\Lia Subs.exe"
if exist "%APP%" (
  start "" "%APP%"
  exit /b 0
)
if exist "release\win-unpacked\Lia Subs.exe" (
  start "" "release\win-unpacked\Lia Subs.exe"
  exit /b 0
)
if exist "release\Lia-Subs-1.0.0-portable.exe" (
  start "" "release\Lia-Subs-1.0.0-portable.exe"
  exit /b 0
)
rem Repli de développement : lancement depuis les sources.
if not exist "dist\main\main.cjs" (
  echo Construction de Lia Subs...
  call npm run build
  if errorlevel 1 (
    echo La construction a echoue.
    pause
    exit /b 1
  )
)
start "" "node_modules\electron\dist\electron.exe" .
endlocal
