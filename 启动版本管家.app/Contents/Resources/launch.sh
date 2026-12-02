#!/bin/bash
# HTML 版本管家 - 一键启动脚本（由「启动版本管家.app」调用）
# 用户双击图标即可：自动找项目、启动本地服务、打开浏览器。

CONTENTS="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT_HOME="$(cd "$CONTENTS/../.." && pwd)"
STATE_DIR="$HOME/Library/Application Support/HtmlVersionManager"

# 双击启动时系统给的 PATH 很短，补上常见位置，避免子进程找不到 node/npm
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"

DEFAULT_PORT=8778
PORT_CANDIDATES="8778 8779 8780 8781 8782"
STARTED_PORT=""

say_alert() {
  /usr/bin/osascript -e "display alert \"$1\" message \"$2\" as warning buttons {\"好\"} default button 1" >/dev/null 2>&1
}
say_notify() {
  /usr/bin/osascript -e "display notification \"$2\" with title \"$1\"" >/dev/null 2>&1
}
port_alive() {
  /usr/bin/curl -fsS -m 1 "http://127.0.0.1:$1/api/health" >/dev/null 2>&1
}
port_busy() {
  /usr/sbin/lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

find_node() {
  local c p
  c="$(command -v node 2>/dev/null)"
  [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return 0; }
  for p in /usr/local/bin/node /opt/homebrew/bin/node /usr/bin/node; do
    [ -x "$p" ] && { echo "$p"; return 0; }
  done
  for p in "$HOME"/.volta/bin/node "$HOME"/.nvm/versions/node/*/bin/node \
           "$HOME"/.workbuddy/binaries/node/versions/*/bin/node; do
    [ -x "$p" ] && { echo "$p"; return 0; }
  done
  return 1
}

resolve_project() {
  local saved="$STATE_DIR/project-path.txt" p i=0

  if [ -f "$PROJECT_HOME/server.js" ]; then echo "$PROJECT_HOME"; return 0; fi

  if [ -f "$saved" ]; then
    p="$(cat "$saved" 2>/dev/null)"
    if [ -n "$p" ] && [ -f "$p/server.js" ]; then echo "$p"; return 0; fi
  fi

  for p in "$HOME/Downloads/html-version-manager" \
           "$HOME/Downloads/分类/企业项目/需求整理/html-version-manager" \
           "$HOME/Desktop/html-version-manager" \
           "$HOME/Documents/html-version-manager"; do
    if [ -f "$p/server.js" ]; then echo "$p"; return 0; fi
  done

  while [ $i -lt 3 ]; do
    i=$((i + 1))
    p="$(/usr/bin/osascript -e 'POSIX path of (choose folder with prompt "请选择 html-version-manager 文件夹（里面能看到 server.js 文件）")' 2>/dev/null)"
    [ -z "$p" ] && return 1
    p="${p%/}"
    if [ -f "$p/server.js" ]; then
      mkdir -p "$STATE_DIR" 2>/dev/null
      printf '%s' "$p" > "$saved" 2>/dev/null
      echo "$p"; return 0
    fi
    say_alert "这个文件夹不对" "里面没有 server.js。请重新选择 html-version-manager 文件夹。"
  done
  return 1
}

stop_server() {
  local pids p
  for p in 8778 8779 8780 8781 8782; do
    pids="$(/usr/sbin/lsof -ti tcp:"$p" -sTCP:LISTEN 2>/dev/null)"
    [ -n "$pids" ] && kill $pids 2>/dev/null
  done
  sleep 0.6
}

start_on_port() {
  local port="$1" pid i=0
  HVM_PORT="$port" nohup "$NODE_BIN" "$PROJECT/server.js" >>"$LOG" 2>&1 &
  pid=$!
  while [ $i -lt 50 ]; do
    if port_alive "$port"; then STARTED_PORT="$port"; return 0; fi
    kill -0 "$pid" 2>/dev/null || return 1
    sleep 0.2
    i=$((i + 1))
  done
  kill "$pid" 2>/dev/null
  return 1
}

# ================= 主流程 =================

PROJECT="$(resolve_project)"
[ -z "$PROJECT" ] && exit 1
cd "$PROJECT" || exit 1

if port_alive "$DEFAULT_PORT"; then
  CHOICE="$(/usr/bin/osascript -e 'display dialog "版本管家已经在运行了。" buttons {"停止服务", "打开网页"} default button "打开网页" with title "HTML 版本管家" with icon note' 2>/dev/null)"
  case "$CHOICE" in
    *停止*)
      stop_server
      say_notify "HTML 版本管家" "服务已停止，可以安全关闭窗口"
      ;;
    *)
      /usr/bin/open "http://127.0.0.1:$DEFAULT_PORT/"
      ;;
  esac
  exit 0
fi

NODE_BIN="$(find_node)"
if [ -z "$NODE_BIN" ]; then
  say_alert "缺少 Node.js" "这台电脑还没装 Node.js，版本管家需要它才能运行。

点「好」会打开下载页，下载 macOS 安装包，一路下一步装完，再双击本图标即可。"
  /usr/bin/open "https://nodejs.org/zh-cn/download"
  exit 1
fi

mkdir -p "$PROJECT/data"
LOG="$PROJECT/data/server.log"
echo "==== $(date '+%Y-%m-%d %H:%M:%S') 启动 ====" >> "$LOG"

OK=0
for p in $PORT_CANDIDATES; do
  # 端口占着但健康检查不通：多半是上次没退干净的旧进程，先清掉再试
  if port_busy "$p" && ! port_alive "$p"; then
    OLD="$(/usr/sbin/lsof -ti tcp:"$p" -sTCP:LISTEN 2>/dev/null)"
    [ -n "$OLD" ] && kill $OLD 2>/dev/null
    sleep 0.4
  fi
  if start_on_port "$p"; then OK=1; break; fi
done

if [ "$OK" != "1" ]; then
  TAIL="$(tail -n 6 "$LOG" 2>/dev/null)"
  say_alert "启动失败" "没能启动本地服务。

原因（最后几行日志）：
$TAIL

日志文件：$LOG"
  exit 1
fi

/usr/bin/open "http://127.0.0.1:$STARTED_PORT/"
say_notify "HTML 版本管家" "已启动：http://127.0.0.1:$STARTED_PORT/"
exit 0
