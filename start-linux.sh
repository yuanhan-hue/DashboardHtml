#!/usr/bin/env bash
# HTML 版本库 · Linux 启动脚本
# 用法：双击（文件管理器里选「作为程序运行」）或终端执行 ./start-linux.sh

set -u

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

say() { printf '%s\n' "$*"; }
fail() {
  say ""
  say "启动失败：$1"
  say ""
  say "可以把这个看一遍：data/server.log"
  printf '%s\n' "按回车关闭窗口…"
  read -r _ || true
  exit 1
}

# ---------- 1. 找 node ----------
find_node() {
  if command -v node >/dev/null 2>&1; then command -v node; return 0; fi
  local p
  for p in /usr/local/bin/node /usr/bin/node /snap/bin/node \
           "$HOME"/.nvm/versions/node/*/bin/node \
           "$HOME"/.volta/bin/node; do
    [ -x "$p" ] && { printf '%s' "$p"; return 0; }
  done
  return 1
}

NODE_BIN="$(find_node)" || {
  say "没有找到 Node.js（需要 16 或更高版本）。"
  say ""
  say "安装方法之一："
  say "  Ubuntu / Debian : sudo apt install nodejs npm"
  say "  Fedora          : sudo dnf install nodejs npm"
  say "  或用 nvm        : https://github.com/nvm-sh/nvm"
  say ""
  say "装完重新运行本脚本。"
  printf '%s\n' "按回车关闭窗口…"
  read -r _ || true
  exit 1
}
export PATH="$(dirname "$NODE_BIN"):$PATH"

say "Node.js: $("$NODE_BIN" -v)  ($NODE_BIN)"
say "项目目录: $DIR"

# ---------- 2. 端口 ----------
port_alive() {
  curl -fsS -m 2 "http://127.0.0.1:$1/api/health" >/dev/null 2>&1
}
port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1 && return 0
  return 1
}

OPEN_URL=""
for PORT in 8778 8779 8780 8781 8782; do
  if port_alive "$PORT"; then
    say "服务已经在运行：http://127.0.0.1:$PORT/"
    OPEN_URL="http://127.0.0.1:$PORT/"
    break
  fi
  if port_busy "$PORT"; then
    say "端口 $PORT 被其他程序占用，试下一个…"
    continue
  fi

  mkdir -p data
  HVM_PORT="$PORT" nohup "$NODE_BIN" server.js >>data/server.log 2>&1 &
  PID=$!

  for _ in $(seq 1 40); do
    sleep 0.25
    if port_alive "$PORT"; then
      say "已启动：http://127.0.0.1:$PORT/  (PID $PID)"
      OPEN_URL="http://127.0.0.1:$PORT/"
      break
    fi
    kill -0 "$PID" 2>/dev/null || break
  done

  [ -n "$OPEN_URL" ] && break
  say "端口 $PORT 启动没成功，试下一个…"
done

[ -n "$OPEN_URL" ] || fail "8778-8782 都没能起来，日志见 data/server.log"

# ---------- 3. 打开浏览器 ----------
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$OPEN_URL" >/dev/null 2>&1 &
elif command -v sensible-browser >/dev/null 2>&1; then
  sensible-browser "$OPEN_URL" >/dev/null 2>&1 &
else
  say "请手动在浏览器打开：$OPEN_URL"
fi

say ""
say "服务在后台运行，关闭本窗口不影响使用。"
say "要停止服务：pkill -f 'html-version-manager/server.js'"
