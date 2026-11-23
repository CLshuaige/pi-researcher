#!/bin/bash
set -e
cd /app

# 首次运行：把 Linux 版依赖装进 named volume（宿主机的 Windows node_modules 被卷屏蔽）
if [ ! -d web/node_modules/vite ]; then
  echo "[pin] 首次启动：安装依赖（约几分钟，仅一次）..."
  node scripts/setup.mjs || echo "[pin] setup.mjs 有报错，继续手动补装"
  CLI=package/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
  node "$CLI" install --local --approve ./package
  for s in "npm:pi-subagents@0.84.0" "npm:pi-ask-user@0.17.0" "npm:pi-web-access@0.45.0" \
           "npm:@duskmoon/pi-academic-search@0.1.1" "npm:pi-arxivist@0.1.7"; do
    node "$CLI" install --local --approve "$s"
  done
  mkdir -p .pi/agent
  [ -f .pi/agent/models.json ] || cp package/config/models.json .pi/agent/models.json
  echo "[pin] 依赖安装完成"
fi

# 纯后端模式：不托管前端页面，前端独立部署（跨域时设 API_ALLOWED_ORIGINS 白名单）
exec npm --prefix web start
