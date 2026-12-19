@echo off
cd /d "%~dp0"
call corepack pnpm install --frozen-lockfile
call corepack pnpm dist
echo.
echo Done: see the dist\ folder
pause
