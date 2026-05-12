#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
#  UniOps Control Tower — Local Startup Script
#  Supports: macOS, Linux, Windows (WSL / Git Bash)
#  Requirements: Node.js 18+  (pnpm is installed automatically if missing)
# ─────────────────────────────────────────────────────────────────────────────

set -e

GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

BACKEND_PORT=3001
FRONTEND_PORT=5173
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="$ROOT_DIR/artifacts/server"
FRONTEND_DIR="$ROOT_DIR/artifacts/uniops"
LOG_DIR="$ROOT_DIR/logs"

echo ""
echo -e "${BLUE}╔══════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║      UniOps Control Tower                ║${NC}"
echo -e "${BLUE}╚══════════════════════════════════════════╝${NC}"
echo ""

# ── Cleanup on exit ──────────────────────────────────────────────────────────
cleanup() {
  echo ""
  echo -e "${YELLOW}Shutting down...${NC}"
  kill $BACKEND_PID 2>/dev/null || true
  kill $FRONTEND_PID 2>/dev/null || true
  echo -e "${GREEN}Stopped. Goodbye!${NC}"
  exit 0
}
trap cleanup SIGINT SIGTERM

mkdir -p "$LOG_DIR"

# ── Check Node.js ─────────────────────────────────────────────────────────────
echo -e "${BLUE}[1/4]${NC} Checking Node.js..."
if ! command -v node &>/dev/null; then
  echo -e "${RED}Node.js not found. Install from https://nodejs.org${NC}"
  exit 1
fi
echo -e "    Node.js $(node --version)"

# ── Ensure pnpm is available (auto-install if missing) ───────────────────────
if ! command -v pnpm &>/dev/null; then
  echo -e "${YELLOW}    pnpm not found — installing via npm...${NC}"
  npm install -g pnpm --silent
  echo -e "    pnpm $(pnpm --version) installed"
else
  echo -e "    pnpm $(pnpm --version)"
fi

# ── Install Backend Dependencies ──────────────────────────────────────────────
echo -e "${BLUE}[2/4]${NC} Installing backend dependencies..."
cd "$SERVER_DIR"
if [ ! -d node_modules ]; then
  npm install --silent 2>/dev/null || npm install 2>&1 | tail -3
fi

# Copy .env from example if missing
if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
fi
echo -e "    Backend ready"

# ── Install Frontend Dependencies ─────────────────────────────────────────────
echo -e "${BLUE}[3/4]${NC} Installing frontend dependencies..."
cd "$ROOT_DIR"
pnpm install --frozen-lockfile 2>/dev/null || pnpm install 2>&1 | tail -5
echo -e "    Frontend ready"

# ── Start Backend ─────────────────────────────────────────────────────────────
echo -e "${BLUE}[4/4]${NC} Starting services..."
cd "$SERVER_DIR"
SERVER_PORT=$BACKEND_PORT node src/index.js > "$LOG_DIR/backend.log" 2>&1 &
BACKEND_PID=$!

# Wait for backend
for i in {1..15}; do
  if curl -sf "http://localhost:$BACKEND_PORT/api/health" >/dev/null 2>&1; then
    echo -e "    Backend  →  http://localhost:$BACKEND_PORT"
    break
  fi
  if [ $i -eq 15 ]; then
    echo -e "${RED}Backend failed to start. Check logs/backend.log${NC}"
    cat "$LOG_DIR/backend.log" | tail -20
    exit 1
  fi
  sleep 1
done

# ── Start Frontend ────────────────────────────────────────────────────────────
cd "$ROOT_DIR"
PORT=$FRONTEND_PORT BASE_PATH=/ pnpm --filter @workspace/uniops run dev > "$LOG_DIR/frontend.log" 2>&1 &
FRONTEND_PID=$!

# Wait for frontend
for i in {1..30}; do
  if grep -q "ready in\|Local:" "$LOG_DIR/frontend.log" 2>/dev/null; then
    echo -e "    Frontend →  http://localhost:$FRONTEND_PORT"
    break
  fi
  if [ $i -eq 30 ]; then
    echo -e "${RED}Frontend failed to start. Check logs/frontend.log${NC}"
    cat "$LOG_DIR/frontend.log" | tail -20
    kill $BACKEND_PID 2>/dev/null || true
    exit 1
  fi
  sleep 1
done

# ── Ready! ────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}╔════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║  UniOps is running!                                    ║${NC}"
echo -e "${GREEN}╠════════════════════════════════════════════════════════╣${NC}"
echo -e "${GREEN}║                                                        ║${NC}"
echo -e "${GREEN}║  Dashboard  →  http://localhost:$FRONTEND_PORT             ║${NC}"
echo -e "${GREEN}║  API        →  http://localhost:$BACKEND_PORT              ║${NC}"
echo -e "${GREEN}║                                                        ║${NC}"
echo -e "${GREEN}║  Login with any email + password (6+ chars)            ║${NC}"
echo -e "${GREEN}║                                                        ║${NC}"
echo -e "${GREEN}║  Logs: ./logs/backend.log  ./logs/frontend.log         ║${NC}"
echo -e "${GREEN}║  Press Ctrl+C to stop                                  ║${NC}"
echo -e "${GREEN}╚════════════════════════════════════════════════════════╝${NC}"
echo ""

wait $BACKEND_PID $FRONTEND_PID
