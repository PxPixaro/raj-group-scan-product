@echo off
set "ROOT=%~dp0..\..\yolo-test"
set "HF_HOME=%ROOT%\hf"
set "TEMP=%ROOT%\tmp"
set "TMP=%ROOT%\tmp"
"%ROOT%\venv\Scripts\python.exe" -W ignore "%~dp0office_server.py"
pause
