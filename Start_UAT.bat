@echo off
setlocal
chcp 65001 >nul
title TTRPGSiteZone - UAT
pushd "%~dp0"
if errorlevel 1 exit /b 1

if not exist ".venv\Scripts\python.exe" (
    echo Не найден Python проекта: .venv\Scripts\python.exe
    echo Поместите этот файл в корень TTRPGSiteZone.
    pause
    popd
    exit /b 1
)

set "PYTHONIOENCODING=utf-8"
echo Запуск тестового стенда UAT...
echo Адрес после запуска: http://127.0.0.1:5500/
echo Для остановки нажмите Ctrl+C и дождитесь завершения.
echo.
".venv\Scripts\python.exe" "scripts\local_uat.py" serve
set "UAT_EXIT_CODE=%ERRORLEVEL%"

if not "%UAT_EXIT_CODE%"=="0" (
    echo.
    echo Не удалось запустить UAT. Причина указана выше.
    pause
)

popd
exit /b %UAT_EXIT_CODE%
