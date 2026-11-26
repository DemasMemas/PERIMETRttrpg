@echo off
setlocal
chcp 65001 >nul
title Периметр — примерочная
set "PYTHONIOENCODING=utf-8"
set "preview_python=%~dp0.venv\Scripts\python.exe"
if not exist "%preview_python%" (
    echo Не найден Python проекта. Запустите примерочную через /static/belt-preview.html на адресе игры.
    pause
    exit /b 1
)
"%preview_python%" "%~dp0scripts\preview_equipment.py" %*
if errorlevel 1 pause
