@echo off
cd /d "%~dp0"
if not exist .venv ( py -3 -m venv .venv || goto :fail )
.venv\Scripts\python -m pip install --quiet -r requirements.txt || goto :fail
if not exist .env ( copy .env.example .env >nul & echo Edit .env, then run this file again. & pause & exit /b 1 )
.venv\Scripts\python -m jpsigma_mt5
:fail
pause
