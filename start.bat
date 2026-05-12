@echo off
setlocal enabledelayedexpansion
echo.
echo ╔══════════════════════════════════════════╗
echo ║      UniOps Control Tower                ║
echo ╚══════════════════════════════════════════╝
echo.

set BACKEND_PORT=3001
set FRONTEND_PORT=5173
set ROOT_DIR=%~dp0
set SERVER_DIR=%ROOT_DIR%artifacts\server
set FRONTEND_DIR=%ROOT_DIR%artifacts\uniops
set LOG_DIR=%ROOT_DIR%logs

mkdir %LOG_DIR% 2>nul

echo [1/4] Checking Node.js...
node --version >nul 2>&1
if errorlevel 1 (
    echo ERROR: Node.js not found. Install from https://nodejs.org
    pause & exit /b 1
)
echo     OK

echo [2/4] Ensuring pnpm is available...
where pnpm >nul 2>&1
if errorlevel 1 (
    echo     pnpm not found - installing via npm...
    npm install -g pnpm --silent
    if errorlevel 1 (
        echo ERROR: Failed to install pnpm. Run manually: npm install -g pnpm
        pause & exit /b 1
    )
    echo     pnpm installed
) else (
    echo     pnpm OK
)

echo [3/4] Installing dependencies...
cd /d %ROOT_DIR%
pnpm install --frozen-lockfile 2>nul || pnpm install
echo     Dependencies ready

cd /d %SERVER_DIR%
if not exist node_modules (
    npm install --silent 2>nul || npm install
)
if not exist .env (
    if exist .env.example copy .env.example .env >nul
)
echo     Backend dependencies ready

echo [4/4] Starting services...

cd /d %SERVER_DIR%
set SERVER_PORT=%BACKEND_PORT%
start /B cmd /C "node src/index.js > %LOG_DIR%\backend.log 2>&1"

timeout /t 3 /nobreak >nul
echo     Backend  -  http://localhost:%BACKEND_PORT%

cd /d %ROOT_DIR%
start /B cmd /C "set PORT=%FRONTEND_PORT%&& set BASE_PATH=/&& pnpm --filter @workspace/uniops run dev > %LOG_DIR%\frontend.log 2>&1"

timeout /t 8 /nobreak >nul
echo     Frontend -  http://localhost:%FRONTEND_PORT%

echo.
echo ╔══════════════════════════════════════════════════════╗
echo ║  UniOps is running!                                  ║
echo ╠══════════════════════════════════════════════════════╣
echo ║                                                      ║
echo ║  Dashboard  -  http://localhost:%FRONTEND_PORT%              ║
echo ║  API        -  http://localhost:%BACKEND_PORT%               ║
echo ║                                                      ║
echo ║  Login with any email + password (6+ chars)          ║
echo ║                                                      ║
echo ║  Logs: logs\backend.log  logs\frontend.log           ║
echo ║  Close this window to stop all services              ║
echo ╚══════════════════════════════════════════════════════╝
echo.
pause
