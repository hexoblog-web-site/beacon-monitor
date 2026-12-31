#!/usr/bin/env bash
#
# Beacon Monitor 一键安装脚本
#
# 用法一（推荐，一行）：
#   curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash
#   # GitHub 直连较慢时用 jsDelivr 镜像：
#   curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash
#
# 用法二（已克隆仓库）：
#   cd beacon-monitor && bash install.sh
#
# 可选环境变量：
#   ADMIN_PASSWORD=xxx                指定后台密码（默认随机生成，仅允许字母数字 ._@%+=:,/-）
#   HOST_PORT=8080                    指定宿主机端口（默认自动挑空闲端口）
#   INSTALL_DIR=/opt/beacon-monitor   一行模式下的安装目录
#   SKIP_DOCKER_INSTALL=1             缺少 Docker 时不自作主张安装
#   INSTALL_BUILD=1                   不使用预构建镜像，强制本地构建
#   GH_PROXY=https://ghfast.top/      代码下载加速前缀（GitHub 直连不通时使用）
#
set -euo pipefail

REPO_SLUG="hexoblog-web-site/beacon-monitor"
REPO_URL="https://github.com/${REPO_SLUG}.git"
BRANCH="main"
INSTALL_DIR="${INSTALL_DIR:-/opt/beacon-monitor}"

C_OK=$'\033[32m'; C_INFO=$'\033[36m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_DIM=$'\033[2m'; C_END=$'\033[0m'
info() { printf '%s\n' "${C_INFO}$*${C_END}"; }
ok()   { printf '%s\n' "${C_OK}$*${C_END}"; }
warn() { printf '%s\n' "${C_WARN}$*${C_END}"; }
die()  { printf '%s\n' "${C_ERR}$*${C_END}" >&2; exit 1; }
step() { printf '\n%s\n' "${C_INFO}▶ $*${C_END}"; }

# 带超时执行命令（优先用 coreutils timeout，没有就用后台+kill 兜底），防止网络卡死一直挂着
run_with_timeout() {
  local secs="$1"; shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "${secs}" "$@"
  else
    "$@" &
    local pid=$!
    ( sleep "${secs}" && kill -TERM "${pid}" 2>/dev/null ) &
    local watcher=$!
    wait "${pid}"
    local rc=$?
    kill "${watcher}" 2>/dev/null || true
    return "${rc}"
  fi
}

# 生成随机密码：用 || true 兜住 head 提前关闭管道导致的 SIGPIPE（pipefail 下会误杀脚本）
gen_password() {
  local p=""
  p="$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 12 || true)"
  if [ -z "${p}" ]; then
    p="$( (date +%s%N 2>/dev/null || date +%s) | cksum | tr -dc '0-9' | head -c 12 || true)"
  fi
  printf '%s' "${p}"
}

# 多源下载项目压缩包（GitHub 直连不通时自动换镜像）
download_source() {
  local target="$1"
  local urls=(
    "https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/heads/${BRANCH}"
  )
  if [ -n "${GH_PROXY:-}" ]; then
    urls+=("${GH_PROXY%/}/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz")
  fi
  urls+=(
    "https://ghfast.top/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz"
    "https://gh-proxy.com/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz"
  )
  local tmp u
  tmp="${TMPDIR:-/tmp}/beacon-monitor-src.$$.tar.gz"
  for u in "${urls[@]}"; do
    if curl -fsSL --connect-timeout 10 --max-time 120 -o "${tmp}" "${u}" 2>/dev/null \
      && tar tzf "${tmp}" >/dev/null 2>&1; then
      if tar xzf "${tmp}" -C "${target}" --strip-components=1 2>/dev/null; then
        rm -f "${tmp}"
        return 0
      fi
    fi
    info "下载源不可用，尝试下一个…"
  done
  rm -f "${tmp}"
  return 1
}

open_firewall() {
  local port="$1"
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
    ufw allow "${port}/tcp" >/dev/null 2>&1 && ok "ufw 已放行 ${port}/tcp" || true
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null 2>&1 \
      && firewall-cmd --reload >/dev/null 2>&1 \
      && ok "firewalld 已放行 ${port}/tcp" || true
  fi
}

command -v curl >/dev/null 2>&1 || die "缺少 curl，请先安装（apt install -y curl 或 yum install -y curl）后重试"

printf '\n%s\n' "🛢  Beacon Monitor 一键安装"
printf '%s\n' "────────────────────────────────────"

# ---------- 0. 判断运行环境 ----------
SELF="${BASH_SOURCE[0]:-}"
APP_DIR=""
if [ -n "${SELF}" ] && [ -f "${SELF}" ] && [ -f "$(dirname "${SELF}")/docker-compose.yml" ]; then
  APP_DIR="$(cd "$(dirname "${SELF}")" && pwd)"
  ok "检测到本地项目目录：${APP_DIR}"
else
  # curl | bash 模式：需要先拿到代码
  step "下载项目代码"
  TARGET="${INSTALL_DIR}"
  if ! mkdir -p "${TARGET}" 2>/dev/null; then
    TARGET="${HOME}/beacon-monitor"
    warn "无法写入 ${INSTALL_DIR}，改用 ${TARGET}"
    mkdir -p "${TARGET}"
  fi
  if [ -d "${TARGET}/.git" ]; then
    info "已有仓库，尝试更新…"
    run_with_timeout 45 git -C "${TARGET}" pull --ff-only >/dev/null 2>&1 || warn "更新失败，继续使用现有代码"
  elif [ -f "${TARGET}/docker-compose.yml" ]; then
    ok "检测到已有安装，沿用现有代码"
  elif [ -n "$(ls -A "${TARGET}" 2>/dev/null || true)" ]; then
    die "目录 ${TARGET} 非空且不是 Beacon Monitor 安装目录，请用 INSTALL_DIR 指定其它目录"
  elif command -v git >/dev/null 2>&1 && run_with_timeout 45 git clone --depth 1 "${REPO_URL}" "${TARGET}" >/dev/null 2>&1; then
    ok "代码已下载"
  else
    info "git 不可用或 GitHub 直连失败，尝试镜像源下载…"
    mkdir -p "${TARGET}"
    download_source "${TARGET}" \
      || die "代码下载失败，请检查网络，或手动下载：${REPO_URL}（也可用 GH_PROXY 指定加速前缀）"
  fi
  APP_DIR="${TARGET}"
  ok "代码已就绪：${APP_DIR}"
fi

cd "${APP_DIR}"

# ---------- 1. Docker 环境 ----------
step "检查 Docker 环境"
if ! command -v docker >/dev/null 2>&1; then
  if [ "${SKIP_DOCKER_INSTALL:-0}" = "1" ]; then
    die "未安装 Docker。请先执行：curl -fsSL https://get.docker.com | sh"
  fi
  if [ "$(id -u)" != "0" ]; then
    die "未安装 Docker 且当前不是 root。请用 root 执行，或先安装：curl -fsSL https://get.docker.com | sh"
  fi
  warn "未检测到 Docker，正在安装（约 1 分钟）…"
  if ! curl -fsSL https://get.docker.com | sh -s -- --mirror Aliyun >/dev/null 2>&1; then
    warn "镜像源安装失败，改用官方默认源重试…"
    curl -fsSL https://get.docker.com | sh >/dev/null 2>&1 || die "Docker 安装失败，请手动安装后重试"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
fi
docker info >/dev/null 2>&1 || die "Docker 已安装但未运行，请执行：systemctl enable --now docker"
ok "Docker $(docker -v | sed 's/Docker version //;s/,.*//')"

if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  die "缺少 Docker Compose，请升级 Docker 到 20.10+ 或安装 docker-compose-plugin"
fi

# ---------- 2. 生成配置 ----------
step "生成配置"
ENV_FILE="${APP_DIR}/.env"
if [ ! -f "${ENV_FILE}" ]; then
  PASSWORD="${ADMIN_PASSWORD:-}"
  if [ -n "${PASSWORD}" ]; then
    case "${PASSWORD}" in
      *[!A-Za-z0-9._@%+=:,/-]*)
        die "ADMIN_PASSWORD 只能包含字母、数字和 . _ @ % + = : , / - 等安全字符（不要含空格、引号、\$、#）"
        ;;
    esac
  else
    PASSWORD="$(gen_password)"
  fi
  cat >"${ENV_FILE}" <<EOF
# 由 install.sh 生成，修改后执行 docker compose up -d 生效
ADMIN_PASSWORD=${PASSWORD}
HOST_PORT=__PORT__
AUTO_DISCOVER=1
# 自动更新：1 开启（watchtower 每小时检查一次），0 关闭
AUTO_UPDATE=${AUTO_UPDATE:-1}
INSTALL_DIR=${APP_DIR}
DISCOVER_INTERVAL_MIN=10
TZ=Asia/Shanghai
SITE_TITLE=站点服务状态
SITE_DESCRIPTION=实时监控站点与各项服务的可用性
EOF
  chmod 600 "${ENV_FILE}" 2>/dev/null || true
  ok "已生成 .env（随机管理密码，权限 600）"
else
  PASSWORD="$(grep -E '^ADMIN_PASSWORD=' "${ENV_FILE}" | cut -d= -f2- || true)"
  ok "检测到已有 .env，沿用原配置"
fi

# 自动发现需要读取宿主机 nginx 反代配置：自动探测并补全 .env
if ! grep -q '^NGINX_CONF_DIR=' "${ENV_FILE}"; then
  for nginx_dir in /www/server/panel/vhost/nginx /etc/nginx/conf.d /etc/nginx/sites-enabled /usr/local/openresty/nginx/conf/conf.d /www/server/nginx/conf/vhost; do
    if [ -d "${nginx_dir}" ]; then
      printf '\n# 宿主机 nginx 站点配置目录（只读挂载进容器，用于识别公网域名反代的服务）\nNGINX_CONF_DIR=%s\n' "${nginx_dir}" >> "${ENV_FILE}"
      ok "已识别 nginx 配置目录：${nginx_dir}"
      break
    fi
  done
fi

# 端口：环境变量 > .env 已有值 > 自动挑选
PORT="${HOST_PORT:-$(grep -E '^HOST_PORT=' "${ENV_FILE}" | cut -d= -f2- || true)}"
port_busy() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1 && { exec 3>&-; return 0; }
  return 1
}
if [ -z "${PORT}" ] || [ "${PORT}" = "__PORT__" ]; then
  for candidate in 8080 8081 8090 18080 28080 38080; do
    if ! port_busy "${candidate}"; then PORT="${candidate}"; break; fi
  done
fi
[ -n "${PORT}" ] || die "没有找到可用端口，请用 HOST_PORT=xxxx 指定"
sed -i "s/^HOST_PORT=.*/HOST_PORT=${PORT}/" "${ENV_FILE}"
ok "使用端口：${PORT}"

mkdir -p "${APP_DIR}/data"

# ---------- 3. 启动主服务 ----------
AUTO_UPDATE="$(grep -E '^AUTO_UPDATE=' "${ENV_FILE}" | cut -d= -f2- || true)"
step "启动 Beacon Monitor"
# 优先用 CI 预构建镜像（快、不依赖本地编译）；拉不到再回退本地构建
if [ "${INSTALL_BUILD:-0}" != "1" ] && ${COMPOSE} pull --quiet beacon 2>/dev/null; then
  ok "已拉取预构建镜像"
  ${COMPOSE} up -d --no-build beacon
else
  warn "预构建镜像不可用，改为本地构建（约 1–3 分钟）…"
  ${COMPOSE} up -d --build beacon
fi

# ---------- 4. 等待就绪 ----------
step "等待服务就绪"
READY=0
for _ in $(seq 1 45); do
  if curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then READY=1; break; fi
  sleep 2
done
if [ "${READY}" != "1" ]; then
  warn "健康检查未通过，最近日志："
  ${COMPOSE} logs --tail=40 beacon || true
  exit 1
fi

# 自动更新容器单独启动：拉不到 watchtower 不影响主服务，自动关闭开关
if [ "${AUTO_UPDATE}" = "1" ]; then
  if ${COMPOSE} --profile auto-update up -d watchtower >/dev/null 2>&1; then
    ok "已开启自动更新（watchtower，默认每小时检查一次）"
  else
    warn "自动更新容器启动失败（可能 Docker Hub 不可达），已自动关闭自动更新，不影响使用；以后可执行 bash update.sh 手动更新"
    sed -i 's/^AUTO_UPDATE=.*/AUTO_UPDATE=0/' "${ENV_FILE}"
    AUTO_UPDATE=0
  fi
else
  ok "自动更新未开启，需要时执行 bash update.sh"
fi

open_firewall "${PORT}"

IP="$(curl -fsS --max-time 4 https://api.ipify.org 2>/dev/null || true)"
[ -n "${IP}" ] || IP="<服务器公网IP>"

printf '\n%s\n' "${C_OK}✅ 安装完成${C_END}"
printf '%s\n' "────────────────────────────────────"
printf '  状态页    http://%s:%s/\n' "${IP}" "${PORT}"
printf '  管理后台  http://%s:%s/admin\n' "${IP}" "${PORT}"
printf '  管理密码  %s\n' "${PASSWORD:-（见 .env 的 ADMIN_PASSWORD）}"
printf '  安装目录  %s\n' "${APP_DIR}"
printf '\n'
warn "1) 云服务器请在控制台「安全组 / 防火墙」放行 TCP ${PORT}（本机 ufw/firewalld 已自动尝试放行）"
warn "2) 自动发现在启动 6 秒后开始扫描宿主机上已运行的服务，无需手动添加监控项"
warn "3) SSH 断开后忘记密码：grep '^ADMIN_PASSWORD=' ${ENV_FILE}"
if [ "${AUTO_UPDATE}" = "1" ]; then
  warn "4) 以后仓库有新版本会自动更新（最多 1 小时），也可以在 ${APP_DIR} 执行 bash update.sh 立即更新"
else
  warn "4) 以后更新只需在 ${APP_DIR} 执行 bash update.sh"
fi
printf '%s\n' "${C_DIM}   查看日志：cd ${APP_DIR} && ${COMPOSE} logs -f beacon${C_END}"
printf '\n%s\n' "绑定域名（在 nginx 站点配置里加一段反代，再配 HTTPS 证书即可）："
printf '  location / {\n'
printf '    proxy_pass http://127.0.0.1:%s;\n' "${PORT}"
printf '    proxy_set_header Host $host;\n'
printf '    proxy_set_header X-Real-IP $remote_addr;\n'
printf '    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n'
printf '    proxy_set_header X-Forwarded-Proto $scheme;\n'
printf '  }\n\n'
