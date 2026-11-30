@echo off
rem Opens the Timing Checker page in the browser. Leave this window open while checking.
cd /d "%~dp0"
where py >nul 2>nul && (py -3 tools\timing_checker\server.py & goto :eof)
python tools\timing_checker\server.py
pause
