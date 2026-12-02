#!/bin/bash
# 备用启动方式：双击本文件，终端会自动执行启动流程并打开浏览器。
# 正常情况下请双击「启动版本管家.app」，那个更省事。
cd "$(dirname "$0")" || exit 1

LAUNCH="启动版本管家.app/Contents/Resources/launch.sh"

if [ -f "$LAUNCH" ]; then
  bash "$LAUNCH"
  exit $?
fi

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js，正在打开下载页…"
  open "https://nodejs.org/zh-cn/download"
  read -r -p "安装完成后按回车退出…"
  exit 1
fi

node server.js &
sleep 2
open "http://127.0.0.1:8778/"
echo "服务已启动，关闭此窗口会停止服务。"
wait
