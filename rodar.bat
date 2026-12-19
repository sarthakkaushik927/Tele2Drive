@echo off
cd /d "%~dp0"
if not exist node_modules\electron call corepack pnpm install --frozen-lockfile
call corepack pnpm start
