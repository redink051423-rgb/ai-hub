@echo off
cd /d "%~dp0"
echo ========================================================
echo  Starting NocoBase Local Development Server
echo  URL:      http://localhost:13000/main/
echo  Account:  admin@nocobase.com
echo  Password: admin123
echo ========================================================
corepack pnpm dev
pause
