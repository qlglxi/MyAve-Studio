@echo off
setlocal
"%~dp0runtime\python.exe" -X utf8 -B "%~dp0launch.py" desktop
if errorlevel 1 pause
