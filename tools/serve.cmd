@echo off
rem Local dev server for ng2026: http://127.0.0.1:8080/
cd /d "%~dp0.."
python -m http.server 8080 --bind 127.0.0.1
