#!/usr/bin/env bash
#
# Beacon Monitor 一键安装脚本（裸机 + systemd，不依赖 Docker）
#
# 一行安装（交互式，只问域名和密码两件事）：
#   curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash
#   # GitHub 访问慢时可换 jsDelivr 镜像（分支缓存可能延迟几分钟，建议以 raw 为准）：
#   curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash
#
# 已克隆仓库时直接执行：
#   bash install.sh
#
# 可选参数（也支持 --key=value 写法）：
#   --domain <域名>       要绑定的域名（先在域名商加 A 记录指向本机公网 IP；留空则先用 http://IP:端口）
#   --email <邮箱>        ACME 证书注册邮箱（默认 admin@<域名>）
#   --password <密码>     指定后台密码（至少 8 位，只能含字母数字与 ._@%+=:,/-）
#   --random-password     自动生成随机密码（默认）
#   --port <端口>         后台内部监听端口（默认自动挑空闲端口）
#   --site-title <名称>   状态页标题（默认「站点服务状态」）
#   --dir <目录>          安装目录（默认 /opt/beacon-monitor）
#   --service-name <名>   systemd 服务名（默认 beacon-monitor）
#   --no-cert             只配 HTTP 反代，不申请 HTTPS 证书
#   --force-cert          强制重新签发证书（默认已有证书则复用）
#   --yes, -y             不询问，全部使用默认值/参数（适合自动化）
#   --uninstall           卸载（停服务、删 systemd unit、删 nginx 站点配置；保留安装目录与数据）
#   --purge-data          配合 --uninstall：连安装目录（含 data/ 与备份）一起删除
#   -h, --help            显示帮助
#
# 可选环境变量：
#   ADMIN_PASSWORD=xxx          同 --password
#   NODE_VERSION=v22.23.4       没有 Node 20+ 时安装的版本
#   WAIT_DNS_SECONDS=180        等待域名解析生效的最长秒数
#   NPM_REGISTRY=...            npm 镜像源（默认失败时自动换 npmmirror）
#   ACME_HOME=/root/.acme.sh    acme.sh 目录（默认探测 ~/.acme.sh，没有则在 [1/6] 自动安装）
#   ACME_WEBROOT=/var/www/beacon-acme   HTTP-01 文件验证目录
#   SKIP_NGINX=1 / NGINX_RELOAD=0 / SKIP_CERT=1 / SKIP_ACME=1 / SKIP_SOURCE_UPDATE=1   调试用
#   NGINX_BIN=... / NGINX_CONF=... / NGINX_SITE_DIR=...                  覆盖 nginx 自动探测
#   GH_PROXY=https://ghfast.top/         代码下载加速前缀
#
set -euo pipefail

REPO_SLUG="hexoblog-web-site/beacon-monitor"
REPO_URL="https://github.com/${REPO_SLUG}.git"
BRANCH="main"
NODE_VERSION="${NODE_VERSION:-v22.23.4}"
ACME_WEBROOT="${ACME_WEBROOT:-/var/www/beacon-acme}"
WAIT_DNS_SECONDS="${WAIT_DNS_SECONDS:-180}"

C_BOLD=$'\033[1m'; C_GREEN=$'\033[32m'; C_INFO=$'\033[36m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'
C_DIM=$'\033[2m'; C_END=$'\033[0m'
LOG_FILE=""

usage() {
  sed -n '2,40p' "${BASH_SOURCE[0]:-/dev/stdin}" 2>/dev/null | sed 's/^# \{0,1\}//' || true
}

_say() {
  printf '%s\n' "$*"
  if [ -n "${LOG_FILE:-}" ]; then
    printf '%s\n' "$*" | sed -E 's/\x1b\[[0-9;]*m//g' >>"${LOG_FILE}" 2>/dev/null || true
  fi
}
info() { _say "${C_INFO}$*${C_END}"; }
ok()   { _say "${C_GREEN}✓ $*${C_END}"; }
warn() { _say "${C_WARN}⚠ $*${C_END}"; }
die()  { _say "${C_ERR}✗ $*${C_END}"; exit 1; }

# ---------- 参数 ----------
DOMAIN=""; EMAIL=""; PASSWORD_INIT="${ADMIN_PASSWORD:-}"; PORT_ARG=""; YES=0
NO_CERT=0; FORCE_CERT=0; RANDOM_ONLY=0; SITE_TITLE_ARG=""; DIR_ARG=""; SERVICE_ARG=""
UNINSTALL=0; PURGE_DATA=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; [ "$#" -ge 2 ] || die "--domain 需要参数"; shift 2 ;;
    --domain=*) DOMAIN="${1#*=}"; shift ;;
    --email) EMAIL="${2:-}"; [ "$#" -ge 2 ] || die "--email 需要参数"; shift 2 ;;
    --email=*) EMAIL="${1#*=}"; shift ;;
    --password) PASSWORD_INIT="${2:-}"; [ "$#" -ge 2 ] || die "--password 需要参数"; shift 2 ;;
    --password=*) PASSWORD_INIT="${1#*=}"; shift ;;
    --random-password) PASSWORD_INIT=""; RANDOM_ONLY=1; shift ;;
    --port) PORT_ARG="${2:-}"; [ "$#" -ge 2 ] || die "--port 需要参数"; shift 2 ;;
    --port=*) PORT_ARG="${1#*=}"; shift ;;
    --site-title) SITE_TITLE_ARG="${2:-}"; [ "$#" -ge 2 ] || die "--site-title 需要参数"; shift 2 ;;
    --site-title=*) SITE_TITLE_ARG="${1#*=}"; shift ;;
    --dir) DIR_ARG="${2:-}"; [ "$#" -ge 2 ] || die "--dir 需要参数"; shift 2 ;;
    --dir=*) DIR_ARG="${1#*=}"; shift ;;
    --service-name) SERVICE_ARG="${2:-}"; [ "$#" -ge 2 ] || die "--service-name 需要参数"; shift 2 ;;
    --service-name=*) SERVICE_ARG="${1#*=}"; shift ;;
    --no-cert) NO_CERT=1; shift ;;
    --force-cert) FORCE_CERT=1; shift ;;
    --yes|-y) YES=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge-data) PURGE_DATA=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（用 --help 查看用法）" ;;
  esac
done

# ---------- 基础环境 ----------
[ "$(id -u)" = "0" ] || die "请用 root 运行本脚本（sudo -i 后再执行，或用 root 登录）"
if ! command -v curl >/dev/null 2>&1; then
  # 精简系统可能没装 curl：先尝试用系统包管理器补上，失败再退出
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl >/dev/null 2>&1 || true
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q curl >/dev/null 2>&1 || true
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q curl >/dev/null 2>&1 || true
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache curl >/dev/null 2>&1 || true
  fi
  command -v curl >/dev/null 2>&1 || die "缺少 curl 且自动安装失败，请先安装：apt install -y curl 或 yum install -y curl"
fi
command -v systemctl >/dev/null 2>&1 || die "需要 systemd（当前系统没有 systemctl）"

OS_NAME="$(uname -s)"
if [ -f /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_NAME="${PRETTY_NAME:-$OS_NAME}"
fi
ARCH="$(uname -m)"
PKG=""
if command -v apt-get >/dev/null 2>&1; then PKG="apt"
elif command -v dnf >/dev/null 2>&1; then PKG="dnf"
elif command -v yum >/dev/null 2>&1; then PKG="yum"
elif command -v apk >/dev/null 2>&1; then PKG="apk"
fi

# 安装目录：--dir > INSTALL_DIR > 脚本所在仓库 > /opt/beacon-monitor
SELF="${BASH_SOURCE[0]:-}"
SELF_DIR=""
if [ -n "$SELF" ] && [ -f "$SELF" ]; then
  SELF_DIR="$(cd "$(dirname "$SELF")" 2>/dev/null && pwd || true)"
fi
if [ -n "$DIR_ARG" ]; then APP_DIR="$DIR_ARG"
elif [ -n "${INSTALL_DIR:-}" ]; then APP_DIR="${INSTALL_DIR}"
elif [ -n "$SELF_DIR" ] && [ -f "${SELF_DIR}/server/index.js" ]; then APP_DIR="$SELF_DIR"
else APP_DIR="/opt/beacon-monitor"; fi

SERVICE_NAME="${SERVICE_ARG:-${SERVICE_NAME:-beacon-monitor}}"

# 日志文件
mkdir -p "$APP_DIR" 2>/dev/null || true
if [ -d "$APP_DIR" ] && [ -w "$APP_DIR" ]; then LOG_FILE="${APP_DIR}/install.log"; else LOG_FILE="/tmp/beacon-install.log"; fi
: >"${LOG_FILE}" 2>/dev/null || true

START_SECONDS=$SECONDS

# 终端交互：curl | bash 时 stdin 是管道，必须从 /dev/tty 读
TTY=0
if [ "$YES" != "1" ] && [ -c /dev/tty ]; then
  if exec 3<>/dev/tty 2>/dev/null; then TTY=1; fi
fi

ask() { # $1=提示 $2=默认值 → stdout
  local prompt="$1" def="${2:-}" ans=""
  if [ "$YES" = "1" ] || [ "$TTY" != "1" ]; then printf '%s' "$def"; return 0; fi
  printf '%s' "$prompt" >&3
  ans=""
  IFS= read -r ans <&3 || ans=""
  [ -n "$ans" ] || ans="$def"
  printf '%s' "$ans"
}

ask_secret() { # $1=提示 → stdout（不回显）
  local prompt="$1" ans=""
  if [ "$TTY" != "1" ]; then printf ''; return 0; fi
  printf '%s' "$prompt" >&3
  IFS= read -rs ans <&3 || ans=""
  printf '\n' >&3
  printf '%s' "$ans"
}

valid_domain() {
  printf '%s' "$1" | grep -Eq '^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$'
}
valid_email() {
  printf '%s' "$1" | grep -Eq '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
}
valid_password() {
  [ "${#1}" -ge 8 ] || return 1
  [ -z "$(printf '%s' "$1" | tr -d 'A-Za-z0-9._@%+=:,/-')" ]
}
gen_password() {
  local p=""
  p="$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 16 || true)"
  if [ "${#p}" -lt 12 ]; then
    p="$( (date +%s%N 2>/dev/null || date +%s) | cksum | tr -dc '0-9' | head -c 16 || true)"
    p="${p}$( (date +%s%N 2>/dev/null || date +%s) | cksum | tr -dc '0-9' | head -c 8 || true)"
  fi
  printf '%s' "${p:0:16}"
}
valid_port() {
  printf '%s' "$1" | grep -Eq '^[0-9]+$' && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

pkg_install() {
  [ "$#" -gt 0 ] || return 0
  case "$PKG" in
    apt) DEBIAN_FRONTEND=noninteractive apt-get update -qq >>"${LOG_FILE}" 2>&1 || true
         DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >>"${LOG_FILE}" 2>&1 ;;
    dnf) dnf install -y -q "$@" >>"${LOG_FILE}" 2>&1 ;;
    yum) yum install -y -q "$@" >>"${LOG_FILE}" 2>&1 ;;
    apk) apk add --no-cache "$@" >>"${LOG_FILE}" 2>&1 ;;
    *) return 1 ;;
  esac
}

open_firewall() {
  local port="$1"
  if command -v ufw >/dev/null 2>&1 && [ -n "$(ufw status 2>/dev/null | grep 'Status: active' || true)" ]; then
    ufw allow "${port}/tcp" >/dev/null 2>&1 && ok "ufw 已放行 ${port}/tcp" || true
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && [ "$(firewall-cmd --state 2>/dev/null || true)" = "running" ]; then
    firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null 2>&1 \
      && firewall-cmd --reload >/dev/null 2>&1 \
      && ok "firewalld 已放行 ${port}/tcp" || true
  fi
}

detect_public_ip() {
  PUBLIC_IP=""
  local u ip
  for u in https://api.ipify.org https://ifconfig.me/ip https://ip.sb https://4.ipw.cn; do
    ip="$(curl -fsS --max-time 5 "$u" 2>/dev/null | tr -d '[:space:]' || true)"
    if printf '%s' "$ip" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then PUBLIC_IP="$ip"; return 0; fi
  done
  ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  if printf '%s' "$ip" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then PUBLIC_IP="$ip"; return 0; fi
  PUBLIC_IP="<服务器公网IP>"
  return 1
}

# ---------- nginx 探测与操作 ----------
NGINX_BIN="${NGINX_BIN:-}"
NGINX_CONF="${NGINX_CONF:-}"
NGINX_SITE_DIR="${NGINX_SITE_DIR:-}"

detect_nginx() {
  local cmd="" b="" c="" d=""
  if [ -z "$NGINX_BIN" ]; then
    cmd="$(ps -eo args 2>/dev/null | grep 'nginx: master process' | grep -v grep | head -1 || true)"
    if [ -n "$cmd" ]; then
      b="$(printf '%s' "$cmd" | awk '{for(i=1;i<=NF;i++) if($i ~ /^\/.*nginx$/) {print $i; exit}}')"
      c="$(printf '%s' "$cmd" | awk '{for(i=1;i<=NF;i++) if($i=="-c") {print $(i+1); exit}}')"
      [ -n "$b" ] && NGINX_BIN="$b"
      [ -n "$NGINX_CONF" ] || NGINX_CONF="$c"
    fi
    if [ -z "$NGINX_BIN" ] && command -v nginx >/dev/null 2>&1; then
      NGINX_BIN="$(command -v nginx)"
    fi
  fi
  if [ -z "$NGINX_SITE_DIR" ] && [ -n "$NGINX_BIN" ]; then
    case "$NGINX_BIN" in
      /www/server/nginx/*)
        for d in /www/server/panel/vhost/nginx /www/server/nginx/conf/vhost; do
          if [ -d "$d" ]; then NGINX_SITE_DIR="$d"; break; fi
        done ;;
      /opt/1panel/*|*/1panel/*)
        for d in /opt/1panel/apps/openresty/openresty/conf/conf.d /opt/1panel/www/conf.d; do
          if [ -d "$d" ]; then NGINX_SITE_DIR="$d"; break; fi
        done ;;
    esac
    if [ -z "$NGINX_SITE_DIR" ]; then
      for d in /etc/nginx/sites-enabled /etc/nginx/conf.d /www/server/panel/vhost/nginx /usr/local/nginx/conf/vhost; do
        if [ -d "$d" ]; then NGINX_SITE_DIR="$d"; break; fi
      done
    fi
  fi
}

nginx_test() {
  if [ -n "$NGINX_CONF" ]; then "$NGINX_BIN" -c "$NGINX_CONF" -t; else "$NGINX_BIN" -t; fi
}
nginx_reload() {
  if [ -n "$NGINX_CONF" ]; then "$NGINX_BIN" -c "$NGINX_CONF" -s reload; else "$NGINX_BIN" -s reload; fi
}
nginx_master_running() {
  local out=""
  out="$(ps -eo args 2>/dev/null | grep '[n]ginx: master process' || true)"
  [ -n "$out" ]
}
ensure_nginx_running() {
  if nginx_master_running; then return 0; fi
  info "nginx 未运行，正在启动…"
  if command -v systemctl >/dev/null 2>&1 && systemctl cat nginx.service >/dev/null 2>&1; then
    systemctl start nginx >>"${LOG_FILE}" 2>&1 || true
    sleep 1
  fi
  if nginx_master_running; then return 0; fi
  if [ -n "$NGINX_BIN" ]; then "$NGINX_BIN" >>"${LOG_FILE}" 2>&1 || true; sleep 1; fi
  nginx_master_running
}
# RHEL / CentOS 系默认 SELinux Enforcing，不改这个布尔值 nginx 反代到 127.0.0.1 会 502
ensure_selinux_nginx() {
  command -v getenforce >/dev/null 2>&1 || return 0
  [ "$(getenforce 2>/dev/null || true)" = "Enforcing" ] || return 0
  command -v setsebool >/dev/null 2>&1 || return 0
  if [ "$(getsebool httpd_can_network_connect 2>/dev/null | awk '{print $NF}')" != "on" ]; then
    if setsebool -P httpd_can_network_connect 1 >>"${LOG_FILE}" 2>&1; then
      ok "SELinux 已放行 nginx 反代到本机端口（httpd_can_network_connect）"
    else
      warn "SELinux 未放行 httpd_can_network_connect，反代可能 502；可手动执行：setsebool -P httpd_can_network_connect 1"
    fi
  fi
}
nginx_apply() {
  if ! nginx_test >>"${LOG_FILE}" 2>&1; then
    warn "nginx 配置校验失败："
    nginx_test 2>&1 | tail -n 6 || true
    return 1
  fi
  ensure_selinux_nginx
  if [ "${NGINX_RELOAD:-1}" = "0" ]; then info "（NGINX_RELOAD=0，跳过 reload）"; return 0; fi
  ensure_nginx_running || { warn "nginx 未能启动"; return 1; }
  if ! nginx_reload >>"${LOG_FILE}" 2>&1; then warn "nginx reload 失败"; return 1; fi
  return 0
}
nginx_ver_ge_1251() {
  local v=""
  v="$("$NGINX_BIN" -v 2>&1 | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p' | head -1 || true)"
  [ -n "$v" ] || return 1
  awk -v v="$v" 'BEGIN { n=split(v, a, "."); if (n<3) exit 1; if (a[1]>1 || (a[1]==1 && (a[2]>25 || (a[2]==25 && a[3]>=1)))) exit 0; exit 1 }'
}

# ---------- Node ----------
NODE_BIN=""
install_node() {
  local narch tmp dir ver_pkg u okd=0
  case "$ARCH" in
    x86_64|amd64) narch="x64" ;;
    aarch64|arm64) narch="arm64" ;;
    *) die "不支持的 CPU 架构：$ARCH" ;;
  esac
  ver_pkg="node-${NODE_VERSION}-linux-${narch}.tar.gz"
  tmp="/tmp/${ver_pkg}"
  dir="/opt/beacon-node"
  mkdir -p "$dir"
  info "下载 Node ${NODE_VERSION}（${narch}）…"
  local base sums want got
  for base in "https://cdn.npmmirror.com/binaries/node/${NODE_VERSION}" "https://nodejs.org/dist/${NODE_VERSION}"; do
    if curl -fL --connect-timeout 10 --max-time 300 -o "$tmp" "${base}/${ver_pkg}" >>"${LOG_FILE}" 2>&1; then
      # 同源下载官方 SHASUMS256.txt 校验完整性；校验和文件拿不到时仅警告（不误伤离线镜像）
      sums="/tmp/beacon-node-SHASUMS256.txt"
      want=""
      if curl -fsSL --connect-timeout 10 --max-time 30 -o "$sums" "${base}/SHASUMS256.txt" >>"${LOG_FILE}" 2>&1; then
        want="$(awk -v f="$ver_pkg" '$2 == f { print $1; exit }' "$sums" | tr 'A-F' 'a-f' || true)"
      fi
      rm -f "$sums"
      if [ -n "$want" ]; then
        if command -v sha256sum >/dev/null 2>&1; then
          got="$(sha256sum "$tmp" | awk '{print $1}')"
        elif command -v openssl >/dev/null 2>&1; then
          got="$(openssl dgst -sha256 "$tmp" | awk '{print $NF}')"
        else
          got=""
        fi
        if [ -n "$got" ] && [ "$got" != "$want" ]; then
          warn "Node 安装包 SHA256 校验失败（${base}），已丢弃并尝试下一个源"
          rm -f "$tmp"
          continue
        fi
        [ -n "$got" ] && ok "Node 安装包 SHA256 校验通过"
      else
        warn "未取到 Node SHASUMS256.txt，跳过完整性校验（${base}）"
      fi
      okd=1; break
    fi
  done
  [ "$okd" = "1" ] || die "Node 下载失败（可设置 NODE_VERSION 或检查网络）"
  tar -xzf "$tmp" -C "$dir" --strip-components=1 >>"${LOG_FILE}" 2>&1 || die "Node 解压失败"
  rm -f "$tmp"
  ln -sf "${dir}/bin/node" /usr/local/bin/node
  ln -sf "${dir}/bin/npm" /usr/local/bin/npm
  ln -sf "${dir}/bin/npx" /usr/local/bin/npx
  hash -r 2>/dev/null || true
  ok "Node $(/usr/local/bin/node -v) 已安装到 ${dir}"
}

ensure_node() {
  local cur="" major=""
  if command -v node >/dev/null 2>&1; then
    cur="$(node -v 2>/dev/null || true)"
    major="$(printf '%s' "$cur" | sed 's/^v//; s/\..*//')"
    if [ -n "$major" ] && [ "$major" -ge 20 ] 2>/dev/null; then
      NODE_BIN="$(command -v node)"
      ok "已安装 Node ${cur}（${NODE_BIN}）"
      return 0
    fi
    warn "现有 Node ${cur:-未知} 低于 20，将另装 Node ${NODE_VERSION}"
  fi
  install_node
  NODE_BIN="/usr/local/bin/node"
}

# ---------- 源码 ----------
download_source() {
  local target="$1" tmp u
  local urls=("https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/heads/${BRANCH}")
  if [ -n "${GH_PROXY:-}" ]; then
    urls+=("${GH_PROXY%/}/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz")
  fi
  urls+=(
    "https://ghfast.top/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz"
    "https://gh-proxy.com/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz"
  )
  tmp="${TMPDIR:-/tmp}/beacon-monitor-src.$$.tar.gz"
  for u in "${urls[@]}"; do
    if curl -fsSL --connect-timeout 10 --max-time 120 -o "${tmp}" "${u}" 2>>"${LOG_FILE}" \
      && tar tzf "${tmp}" >/dev/null 2>&1; then
      if tar xzf "${tmp}" -C "${target}" --strip-components=1 2>>"${LOG_FILE}"; then
        rm -f "${tmp}"
        return 0
      fi
    fi
    info "下载源不可用，尝试下一个…"
  done
  rm -f "${tmp}"
  return 1
}

prepare_app_dir() {
  if [ -n "$SELF_DIR" ] && [ -f "${SELF_DIR}/server/index.js" ]; then
    if [ "$SELF_DIR" = "$APP_DIR" ]; then
      ok "使用本地代码：${APP_DIR}"
    else
      mkdir -p "$APP_DIR"
      info "复制代码到 ${APP_DIR}"
      (cd "$SELF_DIR" && tar -cf - --exclude=node_modules --exclude=data --exclude=.git .) | (cd "$APP_DIR" && tar -xf -)
      ok "代码已复制"
    fi
    if [ -d "${APP_DIR}/.git" ] && command -v git >/dev/null 2>&1 && [ "${SKIP_SOURCE_UPDATE:-0}" != "1" ]; then
      git -C "$APP_DIR" pull --ff-only >>"${LOG_FILE}" 2>&1 || warn "git pull 失败，继续使用现有代码"
    fi
    return 0
  fi

  if [ -f "${APP_DIR}/server/index.js" ]; then
    ok "检测到已有安装：${APP_DIR}"
    if [ -d "${APP_DIR}/.git" ] && command -v git >/dev/null 2>&1 && [ "${SKIP_SOURCE_UPDATE:-0}" != "1" ]; then
      git -C "$APP_DIR" pull --ff-only >>"${LOG_FILE}" 2>&1 || warn "git pull 失败，继续使用现有代码"
    fi
    return 0
  fi

  # 安装日志 install.log / update.log 在进入本函数前已创建，不算「非空」
  if [ -n "$(ls -A "$APP_DIR" 2>/dev/null | grep -vxE 'install\.log|update\.log' || true)" ]; then
    die "目录 ${APP_DIR} 非空且不是 Beacon Monitor 安装目录，请用 --dir 指定其它目录"
  fi
  mkdir -p "$APP_DIR"
  # git clone 要求目标目录为空：先克隆到临时目录，再拷入（保留 .git）
  local tmp_clone=""
  tmp_clone="$(mktemp -d /tmp/beacon-clone.XXXXXX 2>/dev/null || true)"
  if [ -n "$tmp_clone" ] && command -v git >/dev/null 2>&1 \
      && git clone --depth 1 "$REPO_URL" "$tmp_clone" >>"${LOG_FILE}" 2>&1; then
    (cd "$tmp_clone" && tar -cf - .) | (cd "$APP_DIR" && tar -xf -) >>"${LOG_FILE}" 2>&1 \
      || { rm -rf "$tmp_clone"; die "代码复制到 ${APP_DIR} 失败"; }
    rm -rf "$tmp_clone"
    ok "代码已下载（git）"
  else
    [ -n "$tmp_clone" ] && rm -rf "$tmp_clone"
    info "git 不可用或 GitHub 直连失败，尝试镜像下载…"
    download_source "$APP_DIR" || die "代码下载失败，请检查网络"
    ok "代码已下载（镜像）"
  fi
}

install_deps() {
  local npm_bin=""
  npm_bin="$(command -v npm 2>/dev/null || true)"
  [ -n "$npm_bin" ] || npm_bin="/usr/local/bin/npm"
  [ -x "$npm_bin" ] || die "找不到 npm（Node 安装异常）"
  info "安装运行依赖（npm ci --omit=dev）…"
  if (cd "$APP_DIR" && "$npm_bin" ci --omit=dev --no-audit --no-fund >>"${LOG_FILE}" 2>&1); then
    ok "依赖安装完成"
    return 0
  fi
  warn "默认源安装失败，换镜像源重试…"
  if (cd "$APP_DIR" && "$npm_bin" ci --omit=dev --no-audit --no-fund \
      --registry="${NPM_REGISTRY:-https://registry.npmmirror.com}" >>"${LOG_FILE}" 2>&1); then
    ok "依赖安装完成（镜像源）"
    return 0
  fi
  warn "安装编译工具后重试（better-sqlite3 可能需要本地编译）…"
  if [ "$PKG" = "apt" ]; then
    pkg_install build-essential python3 make g++ || true
  else
    pkg_install gcc-c++ make python3 || true
  fi
  (cd "$APP_DIR" && "$npm_bin" ci --omit=dev --no-audit --no-fund >>"${LOG_FILE}" 2>&1) \
    || die "依赖安装失败，请查看日志：${LOG_FILE}"
  ok "依赖安装完成"
}

# ---------- 数据库备份 ----------
prune_backups() {
  local dir="$1"
  { ls -1t "${dir}"/beacon-monitor-*.db 2>/dev/null | tail -n +11 | while IFS= read -r f; do
    rm -f "$f" || true
  done; } || true
  # nginx 站点配置备份只留最近 5 份
  { ls -1t "${dir}"/nginx-*.conf.* 2>/dev/null | tail -n +6 | while IFS= read -r f; do
    rm -f "$f" || true
  done; } || true
  return 0
}

backup_db() {
  local db_file="${APP_DIR}/data/beacon-monitor.db"
  [ -f "$db_file" ] || return 0
  local bdir="${APP_DIR}/backups"
  mkdir -p "$bdir"
  chmod 700 "$bdir" 2>/dev/null || true
  local out="${bdir}/beacon-monitor-$(date +%Y%m%d-%H%M%S).db"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$db_file" ".backup '${out}'" >>"${LOG_FILE}" 2>&1 || warn "数据库备份失败（sqlite3），继续安装"
  else
    "${NODE_BIN:-node}" -e '
      const Database = require(process.argv[1] + "/node_modules/better-sqlite3");
      const db = new Database(process.argv[2]);
      db.backup(process.argv[3]).then(() => { try { db.close(); } catch (e) {} process.exit(0); })
        .catch((e) => { console.error(e.message); process.exit(1); });
    ' "$APP_DIR" "$db_file" "$out" >>"${LOG_FILE}" 2>&1 || warn "数据库备份失败，继续安装"
  fi
  if [ -f "$out" ]; then
    ok "已备份数据库：${out}"
    prune_backups "$bdir"
  fi
}

# ---------- .env 与 systemd ----------
env_set() {
  local f="$1" k="$2" v="$3"
  if grep -qE "^${k}=" "$f" 2>/dev/null; then
    sed -i "s|^${k}=.*|${k}=${v}|" "$f"
  else
    printf '%s=%s\n' "$k" "$v" >>"$f"
  fi
}

setup_env() {
  local env_file="${APP_DIR}/.env"
  mkdir -p "${APP_DIR}/data"
  chmod 700 "${APP_DIR}/data" "${APP_DIR}/backups" 2>/dev/null || true
  local acme_extra="" bt_extra=""
  local default_acme="${HOME:-/root}/.acme.sh"
  if [ "${ACME_READY:-0}" = "1" ] && [ -n "${ACME_HOME:-}" ] && [ "$ACME_HOME" != "$default_acme" ]; then
    acme_extra="$ACME_HOME"
  fi
  if [ -n "${BT_PANEL_DIR:-}" ]; then bt_extra="$BT_PANEL_DIR"; fi
  if [ -f "$env_file" ]; then
    cp -f "$env_file" "${APP_DIR}/.env.bak.$(date +%Y%m%d%H%M%S)" 2>/dev/null || true
    if [ -n "${PASSWORD:-}" ]; then env_set "$env_file" ADMIN_PASSWORD "$PASSWORD"; fi
    env_set "$env_file" PORT "$PORT_NUM"
    env_set "$env_file" DATA_DIR "${APP_DIR}/data"
    env_set "$env_file" INSTALL_DIR "$APP_DIR"
    env_set "$env_file" SERVICE_NAME "$SERVICE_NAME"
    env_set "$env_file" HOST_GATEWAY "127.0.0.1"
    if [ -n "${NGINX_SITE_DIR:-}" ]; then env_set "$env_file" NGINX_HOST_DIR "$NGINX_SITE_DIR"; fi
    if [ -n "$acme_extra" ]; then env_set "$env_file" ACME_HOME "$acme_extra"; fi
    if [ -n "$bt_extra" ]; then env_set "$env_file" BT_PANEL_DIR "$bt_extra"; fi
    ok "沿用已有 .env 并同步关键配置"
  else
    cat >"$env_file" <<EOF
# 由 install.sh 生成（$(date '+%F %T')）；修改后执行 systemctl restart ${SERVICE_NAME} 生效
ADMIN_PASSWORD=${PASSWORD}
PORT=${PORT_NUM}
HOST=0.0.0.0
DATA_DIR=${APP_DIR}/data
INSTALL_DIR=${APP_DIR}
SERVICE_NAME=${SERVICE_NAME}
TZ=Asia/Shanghai
NODE_ENV=production
AUTO_DISCOVER=1
DISCOVER_INTERVAL_MIN=10
DISCOVER_GROUP=自动发现
HOST_GATEWAY=127.0.0.1
SITE_TITLE=${SITE_TITLE_VALUE}
SITE_DESCRIPTION=实时监控站点与各项服务的可用性
GITHUB_REPO=hexoblog-web-site/beacon-monitor
EOF
    if [ -n "${NGINX_SITE_DIR:-}" ]; then printf 'NGINX_HOST_DIR=%s\n' "$NGINX_SITE_DIR" >>"$env_file"; fi
    if [ -n "$acme_extra" ]; then printf 'ACME_HOME=%s\n' "$acme_extra" >>"$env_file"; fi
    if [ -n "$bt_extra" ]; then printf 'BT_PANEL_DIR=%s\n' "$bt_extra" >>"$env_file"; fi
    chmod 600 "$env_file" 2>/dev/null || true
    ok "已生成 .env（权限 600）"
  fi
}

install_service() {
  local unit="/etc/systemd/system/${SERVICE_NAME}.service"
  cat >"$unit" <<EOF
[Unit]
Description=Beacon Monitor (self-hosted uptime monitor)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
Environment=NODE_ENV=production
ExecStart=${NODE_BIN} server/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  chmod 644 "$unit"
  systemctl daemon-reload >>"${LOG_FILE}" 2>&1 || die "systemctl daemon-reload 失败"
  systemctl enable "${SERVICE_NAME}.service" >>"${LOG_FILE}" 2>&1 || true
  if ! systemctl restart "${SERVICE_NAME}.service" >>"${LOG_FILE}" 2>&1; then
    warn "服务启动命令失败，最近日志："
    journalctl -u "$SERVICE_NAME" -n 20 --no-pager 2>/dev/null | tail -n 15 || true
    die "请查看日志：journalctl -u ${SERVICE_NAME} -n 50"
  fi
  ok "systemd 服务已启动：${SERVICE_NAME}.service"
}

wait_health() {
  local port="$1" tries="${2:-40}" i
  for i in $(seq 1 "$tries"); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${port}/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

bind_loopback_only() {
  local before="$LISTEN_HOST"
  env_set "${APP_DIR}/.env" HOST "127.0.0.1"
  systemctl restart "${SERVICE_NAME}.service" >>"${LOG_FILE}" 2>&1 || true
  if wait_health "$PORT_NUM" 20; then
    LISTEN_HOST="127.0.0.1"
    ok "后台已收紧为仅本机监听（127.0.0.1:${PORT_NUM}，对外走 nginx）"
  else
    warn "重启后健康检查未通过，恢复监听设置"
    env_set "${APP_DIR}/.env" HOST "$before"
    systemctl restart "${SERVICE_NAME}.service" >>"${LOG_FILE}" 2>&1 || true
  fi
}

# ---------- 域名解析 ----------
dns_ips() {
  local host="$1" out=""
  if command -v getent >/dev/null 2>&1; then
    out="$(getent ahostsv4 "$host" 2>/dev/null | awk '{print $1}' | sort -u || true)"
  fi
  if [ -z "$out" ]; then
    out="$(curl -fsS --max-time 5 "https://dns.alidns.com/resolve?name=${host}&type=A" 2>/dev/null \
      | grep -oE '"data":"[0-9.]+"' | sed 's/.*:"//; s/"//' | sort -u || true)"
  fi
  if [ -z "$out" ]; then
    out="$(curl -fsS --max-time 5 "https://dns.google/resolve?name=${host}&type=A" 2>/dev/null \
      | grep -oE '"data": *"[0-9.]+"' | sed 's/.*"\([0-9.]*\)"/\1/' | sort -u || true)"
  fi
  printf '%s\n' "$out" | sed '/^$/d'
}

wait_dns() {
  local host="$1" ip="$2" limit="$WAIT_DNS_SECONDS" waited=0 got=""
  while :; do
    got="$(dns_ips "$host" | tr '\n' ' ' || true)"
    if printf '%s\n' "$got" | tr ' ' '\n' | grep -Fxq "$ip"; then
      ok "域名 ${host} 已解析到本机（${got% }）"
      return 0
    fi
    if [ "$waited" -ge "$limit" ]; then
      warn "等待超时：${host} 当前解析为 [${got% }]，不是本机 ${ip}"
      return 1
    fi
    if [ "$waited" = "0" ]; then
      info "正在等待域名解析生效（每 5 秒检查一次，最多 $(( limit / 60 )) 分钟）…"
    elif [ $(( waited % 30 )) = "0" ]; then
      info "  仍在等待：${host} → A 记录 ${ip}（当前：${got% }）"
    fi
    sleep 5
    waited=$(( waited + 5 ))
  done
}

# ---------- nginx 站点配置 ----------
CERT_DIR=""
write_http_only_conf() {
  cat <<EOF
# Beacon Monitor 自动生成（install.sh）—— ${DOMAIN}
server {
    listen 80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root ${ACME_WEBROOT}; }
    location / { return 301 https://\$host\$request_uri; }
}
EOF
}

write_http_proxy_conf() {
  cat <<EOF
# Beacon Monitor 自动生成（install.sh）—— ${DOMAIN}
server {
    listen 80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root ${ACME_WEBROOT}; }
    location / {
        proxy_pass http://127.0.0.1:${PORT_NUM};
        proxy_cache off;
        proxy_no_cache 1;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}
EOF
}

write_https_conf() {
  local listen_443="    listen 443 ssl;"
  local h2_line="    http2 on;"
  if ! nginx_ver_ge_1251; then
    listen_443="    listen 443 ssl http2;"
    h2_line=""
  fi
  cat <<EOF
# Beacon Monitor 自动生成（install.sh）—— ${DOMAIN}
server {
    listen 80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root ${ACME_WEBROOT}; }
    location / { return 301 https://\$host\$request_uri; }
}
server {
${listen_443}
${h2_line}
    server_name ${DOMAIN};
    ssl_certificate     ${CERT_DIR}/fullchain.pem;
    ssl_certificate_key ${CERT_DIR}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;
    # 只对本域名强制 HTTPS 一年；不加 includeSubDomains / preload，避免影响同主域其它子站
    add_header Strict-Transport-Security "max-age=31536000" always;
    client_max_body_size 32m;
    location /.well-known/acme-challenge/ { root ${ACME_WEBROOT}; }
    location / {
        proxy_pass http://127.0.0.1:${PORT_NUM};
        proxy_cache off;
        proxy_no_cache 1;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}
EOF
}

nginx_conf_backup() {
  local target="$1" bdir="${APP_DIR}/backups" prev=""
  mkdir -p "$bdir"
  chmod 700 "$bdir" 2>/dev/null || true
  if [ -f "$target" ]; then
    prev="${bdir}/nginx-${DOMAIN}.conf.$(date +%Y%m%d%H%M%S)"
    if cp -f "$target" "$prev" 2>/dev/null; then
      prune_backups "$bdir"
      info "已存在 ${target}，原配置已备份到 ${prev}"
    else
      prev=""
    fi
  fi
  printf '%s' "$prev"
}
nginx_conf_restore() {
  if [ -n "${2:-}" ] && [ -f "$2" ]; then cp -f "$2" "$1"; else rm -f "$1"; fi
}
LAST_BAK=""
apply_proxy_conf() { # $1 = 输出配置的函数名
  local target="${NGINX_SITE_DIR}/${DOMAIN}.conf" prev=""
  prev="$(nginx_conf_backup "$target")"
  "$1" >"$target" || { warn "写入 ${target} 失败"; return 1; }
  if ! nginx_apply; then
    nginx_conf_restore "$target" "$prev"
    nginx_test >>"${LOG_FILE}" 2>&1 || true
    return 1
  fi
  LAST_BAK="$prev"
  return 0
}

# ---------- acme.sh ----------
ACME_HOME_ENV="${ACME_HOME:-}"   # 显式指定时只认该目录，不做常见位置回退
ACME_HOME="${ACME_HOME:-${HOME:-/root}/.acme.sh}"
ACME_SH="${ACME_HOME}/acme.sh"
ACME_FRESH=0
ACME_READY=0
# 按顺序探测常见安装位置，找到后统一 ACME_HOME / ACME_SH
acme_find() {
  local cand="" cands=()
  if [ -n "$ACME_HOME_ENV" ]; then
    cands=("$ACME_HOME_ENV")
  else
    cands=("$ACME_HOME" "${HOME:-/root}/.acme.sh" "/root/.acme.sh" "/usr/local/share/acme.sh" "/opt/acme.sh")
  fi
  for cand in "${cands[@]}"; do
    if [ -n "$cand" ] && [ -x "${cand}/acme.sh" ]; then
      ACME_HOME="$cand"; ACME_SH="${cand}/acme.sh"; return 0
    fi
  done
  return 1
}
# 必选检查项：有则跳过（不动已有配置 / cron / 默认 CA），没有则拉取安装
ensure_acme() {
  if [ "$ACME_READY" = "1" ]; then return 0; fi
  if [ "${SKIP_ACME:-0}" = "1" ]; then
    info "SKIP_ACME=1，跳过 acme.sh 检查"
    return 1
  fi
  if acme_find; then
    ACME_READY=1
    ok "检测到 acme.sh：${ACME_HOME}（跳过安装）"
    return 0
  fi
  info "未检测到 acme.sh，正在拉取安装…"
  local acme_email="${EMAIL:-}"
  case "$acme_email" in *@*.*) : ;; *) acme_email="" ;; esac
  local home_before="$ACME_HOME"
  local default_home="${HOME:-/root}/.acme.sh"
  # 没有 crontab 时 acme.sh 会拒绝安装（除非 --nocron）；先尝试装上 cron，装不上再降级
  local no_cron=0
  if ! command -v crontab >/dev/null 2>&1; then
    case "$PKG" in
      apt) pkg_install cron >>"${LOG_FILE}" 2>&1 || true ;;
      dnf|yum) pkg_install cronie >>"${LOG_FILE}" 2>&1 || true ;;
    esac
  fi
  if ! command -v crontab >/dev/null 2>&1; then
    no_cron=1
    warn "系统没有 crontab，acme.sh 将以 --nocron 安装；自动续期需装好 cron 后手动补："
    warn "  ${ACME_HOME}/acme.sh --install-cronjob --home ${ACME_HOME}"
  fi
  # 1) 默认目录 & 有 crontab & 有邮箱：优先官方 get.acme.sh（带 email 参数）
  if [ "$ACME_HOME" = "$default_home" ] && [ "$no_cron" = "0" ] && [ -n "$acme_email" ]; then
    curl -fsSL --max-time 60 https://get.acme.sh 2>>"${LOG_FILE}" | sh -s "email=${acme_email}" >>"${LOG_FILE}" 2>&1 || true
    ACME_HOME="$home_before"
    ACME_SH="${ACME_HOME}/acme.sh"
  fi
  # 2) 兜底：直接下载官方源码包安装（不依赖 git / crontab / 邮箱，可装到任意 ACME_HOME）
  if ! acme_find; then
    info "下载 acme.sh 源码包安装到 ${ACME_HOME}…"
    local acme_tar=""
    acme_tar="$(mktemp /tmp/beacon-acme.XXXXXX.tar.gz 2>/dev/null || true)"
    local acme_dir="" u ok_dl=0
    if [ -n "$acme_tar" ]; then
      for u in "https://codeload.github.com/acmesh-official/acme.sh/tar.gz/refs/heads/master" \
               "https://ghfast.top/https://github.com/acmesh-official/acme.sh/archive/refs/heads/master.tar.gz" \
               "https://gh-proxy.com/https://github.com/acmesh-official/acme.sh/archive/refs/heads/master.tar.gz" \
               "https://github.com/acmesh-official/acme.sh/archive/refs/heads/master.tar.gz"; do
        if curl -fsSL --max-time 90 "$u" -o "$acme_tar" >>"${LOG_FILE}" 2>&1 && [ -s "$acme_tar" ]; then ok_dl=1; break; fi
      done
    fi
    if [ "$ok_dl" = "1" ]; then
      acme_dir="$(mktemp -d /tmp/beacon-acme.XXXXXX 2>/dev/null || true)"
      if [ -n "$acme_dir" ] && tar -xzf "$acme_tar" -C "$acme_dir" --strip-components=1 >>"${LOG_FILE}" 2>&1; then
        local inst_args=(--install --home "$ACME_HOME" --noprofile)
        if [ -n "$acme_email" ]; then inst_args+=(--accountemail "$acme_email"); fi
        if [ "$no_cron" = "1" ]; then inst_args+=(--nocron); fi
        (cd "$acme_dir" && ./acme.sh "${inst_args[@]}" >>"${LOG_FILE}" 2>&1 </dev/null) || true
      fi
    fi
    if [ -n "$acme_tar" ]; then rm -f "$acme_tar"; fi
    if [ -n "$acme_dir" ]; then rm -rf "$acme_dir"; fi
    ACME_HOME="$home_before"
    ACME_SH="${ACME_HOME}/acme.sh"
  fi
  if ! acme_find; then
    warn "acme.sh 安装失败（不影响监控本身；证书步骤会跳过，可手动安装后重跑本脚本）"
    return 1
  fi
  ACME_FRESH=1
  ACME_READY=1
  "$ACME_SH" --home "$ACME_HOME" --set-default-ca --server letsencrypt >>"${LOG_FILE}" 2>&1 || true
  ok "acme.sh 安装完成：${ACME_HOME}"
  return 0
}

acme_issue() {
  mkdir -p "$ACME_WEBROOT"
  chmod 755 "$ACME_WEBROOT" 2>/dev/null || true
  info "向 Let's Encrypt 申请证书（HTTP-01 文件验证）…"
  local acct_args=()
  case "${EMAIL:-}" in *@*.*) acct_args=(--accountemail "$EMAIL") ;; esac
  if "$ACME_SH" --home "$ACME_HOME" --issue -d "$DOMAIN" -w "$ACME_WEBROOT" --keylength ec-256 "${acct_args[@]}" >>"${LOG_FILE}" 2>&1; then
    ok "证书签发成功"
    return 0
  fi
  if [ -f "${ACME_HOME}/${DOMAIN}_ecc/${DOMAIN}.cer" ]; then
    ok "已有有效证书，跳过重新签发"
    return 0
  fi
  warn "证书申请失败，最近日志："
  tail -n 12 "${LOG_FILE}" 2>/dev/null | sed 's/^/    /' || true
  return 1
}

acme_install_cert() {
  CERT_DIR="${APP_DIR}/certs/${DOMAIN}"
  mkdir -p "$CERT_DIR"
  chmod 700 "$CERT_DIR" 2>/dev/null || true
  local reload_cmd=""
  if [ -n "$NGINX_CONF" ]; then
    reload_cmd="${NGINX_BIN} -c ${NGINX_CONF} -t && ${NGINX_BIN} -c ${NGINX_CONF} -s reload"
  else
    reload_cmd="${NGINX_BIN} -t && ${NGINX_BIN} -s reload"
  fi
  if ! "$ACME_SH" --home "$ACME_HOME" --install-cert -d "$DOMAIN" --ecc \
    --fullchain-file "${CERT_DIR}/fullchain.pem" --key-file "${CERT_DIR}/privkey.pem" \
    --reloadcmd "$reload_cmd" >>"${LOG_FILE}" 2>&1; then
    warn "证书安装失败"
    return 1
  fi
  if [ ! -f "${CERT_DIR}/fullchain.pem" ] || [ ! -f "${CERT_DIR}/privkey.pem" ]; then
    warn "证书文件未生成：${CERT_DIR}"
    return 1
  fi
  chmod 644 "${CERT_DIR}/fullchain.pem" 2>/dev/null || true
  chmod 600 "${CERT_DIR}/privkey.pem" 2>/dev/null || true
  ok "证书已安装到 ${CERT_DIR}"
  return 0
}

# =====================================================================
#  安装前预检 / 卸载
# =====================================================================
preflight_checks() {
  local avail_kb=""
  avail_kb="$(df -Pk "$(dirname "$APP_DIR")" 2>/dev/null | awk 'NR==2 {print $4}' || true)"
  if [ -n "$avail_kb" ] && [ "$avail_kb" -lt 512000 ] 2>/dev/null; then
    warn "磁盘剩余空间不足 500MB（约 $((avail_kb / 1024)) MB），安装可能失败"
  fi
  if ! command -v tar >/dev/null 2>&1; then
    warn "未找到 tar，解压源码包可能失败"
  fi
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v openssl >/dev/null 2>&1; then
    warn "未找到 sha256sum / openssl，将无法校验 Node 安装包"
  fi
}

env_get() { # $1=文件 $2=键 → 值
  local v=""
  v="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r' || true)"
  v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  printf '%s' "$v"
}

do_uninstall() {
  local env_file="${APP_DIR}/.env" state_file="${APP_DIR}/.install-state"
  local u_domain="" u_service="${SERVICE_ARG:-}"
  if [ -f "$state_file" ]; then
    u_domain="$(env_get "$state_file" DOMAIN)"
  fi
  if [ -z "$u_service" ] && [ -f "$env_file" ]; then
    u_service="$(env_get "$env_file" SERVICE_NAME)"
  fi
  [ -n "$u_service" ] || u_service="beacon-monitor"

  printf '卸载说明：服务 %s  目录 %s%s\n' "$u_service" "$APP_DIR" "$( [ "$PURGE_DATA" = "1" ] && printf '（连数据一起删除）' || printf '（保留数据）')"
  if [ "$YES" != "1" ]; then
    [ "$TTY" = "1" ] || die "非交互模式卸载请加 --yes"
    local ans=""
    ans="$(ask "确认卸载 Beacon Monitor？(y/n) " "n")"
    case "$ans" in y|Y|yes|YES) ;; *) printf '已取消卸载\n'; exit 0 ;; esac
  fi

  # 1) 停服务、删 unit
  if [ -f "/etc/systemd/system/${u_service}.service" ]; then
    systemctl disable --now "${u_service}.service" >>"${LOG_FILE}" 2>&1 || true
    rm -f "/etc/systemd/system/${u_service}.service"
    systemctl daemon-reload >>"${LOG_FILE}" 2>&1 || true
    ok "已停止并移除服务：${u_service}.service"
  else
    info "未找到服务 ${u_service}.service，跳过"
  fi

  # 2) 删 nginx 站点配置
  if [ -n "$u_domain" ]; then
    detect_nginx
    if [ -n "$NGINX_SITE_DIR" ] && [ -f "${NGINX_SITE_DIR}/${u_domain}.conf" ]; then
      rm -f "${NGINX_SITE_DIR}/${u_domain}.conf"
      if nginx_test >>"${LOG_FILE}" 2>&1; then
        if [ "${NGINX_RELOAD:-1}" != "0" ]; then nginx_reload >>"${LOG_FILE}" 2>&1 || warn "nginx reload 失败，请手动检查"; fi
        ok "已删除 nginx 站点配置：${NGINX_SITE_DIR}/${u_domain}.conf"
      else
        warn "删除后 nginx 配置校验失败，请检查 ${NGINX_SITE_DIR}"
      fi
    else
      info "未找到 nginx 站点配置（域名：${u_domain}），跳过"
    fi
    if [ -d "${APP_DIR}/certs/${u_domain}" ]; then
      rm -rf "${APP_DIR}/certs/${u_domain}"
      ok "已删除本机证书副本：${APP_DIR}/certs/${u_domain}（acme.sh 中的证书保留）"
    fi
  fi

  # 3) 安装目录
  if [ "$PURGE_DATA" = "1" ]; then
    case "$APP_DIR" in
      ""|"/"|"/opt"|"/usr"|"/etc"|"/var"|"/root"|"/home")
        die "拒绝删除危险目录：${APP_DIR}" ;;
    esac
    if [ -f "${APP_DIR}/server/index.js" ] || [ -f "$env_file" ]; then
      rm -rf "$APP_DIR"
      LOG_FILE=""
      ok "已删除安装目录（含 data/ 与 backups/）：${APP_DIR}"
    else
      warn "目录 ${APP_DIR} 看起来不是 Beacon 安装目录，未删除"
    fi
  else
    info "安装目录与数据保留：${APP_DIR}（彻底删除加 --purge-data）"
    if [ -n "$u_domain" ]; then
      local u_acme="${ACME_HOME:-}"
      [ -n "$u_acme" ] || u_acme="$(env_get "$env_file" ACME_HOME)"
      [ -n "$u_acme" ] || u_acme="/root/.acme.sh"
      info "如需一并删除 acme.sh 里该域名的证书：${u_acme}/acme.sh --remove -d ${u_domain} --ecc"
    fi
  fi

  ok "卸载完成"
  exit 0
}

# =====================================================================
#  开始安装
# =====================================================================
if [ "$UNINSTALL" = "1" ]; then
  printf '\n%s\n' "${C_BOLD}  ┌────────────────────────────────────────────┐${C_END}"
  printf '%s\n' "${C_BOLD}  │           Beacon Monitor 卸载向导          │${C_END}"
  printf '%s\n' "${C_BOLD}  └────────────────────────────────────────────┘${C_END}"
else
  printf '\n%s\n' "${C_BOLD}  ┌────────────────────────────────────────────┐${C_END}"
  printf '%s\n' "${C_BOLD}  │           Beacon Monitor 安装向导          │${C_END}"
  printf '%s\n' "${C_BOLD}  └────────────────────────────────────────────┘${C_END}"
fi
printf '  系统：%s %s\n' "$OS_NAME" "$ARCH"

detect_public_ip || true
detect_nginx
printf '  公网 IP：%s\n' "$PUBLIC_IP"
if [ -n "$NGINX_BIN" ]; then
  printf '  nginx：%s（站点目录：%s）\n' "$NGINX_BIN" "${NGINX_SITE_DIR:-未找到}"
else
  printf '  nginx：未检测到\n'
fi
printf '  安装目录：%s\n' "$APP_DIR"

if [ "$UNINSTALL" = "1" ]; then
  do_uninstall
fi
preflight_checks

# 读取上次安装留下的域名（补证书/重跑时沿用）
if [ -f "${APP_DIR}/.install-state" ]; then
  _v="$(grep -E '^DOMAIN=' "${APP_DIR}/.install-state" 2>/dev/null | head -1 | cut -d= -f2- || true)"
  [ -n "$DOMAIN" ] || DOMAIN="$_v"
  _v="$(grep -E '^EMAIL=' "${APP_DIR}/.install-state" 2>/dev/null | head -1 | cut -d= -f2- || true)"
  [ -n "$EMAIL" ] || EMAIL="$_v"
fi

# 总确认（宝塔风格：只问一句 y/n）
if [ "$YES" != "1" ] && [ "$TTY" = "1" ]; then
  printf '\n'
  _ans="$(ask "是否确定安装 Beacon Monitor？(y/n) " "n")"
  case "$_ans" in
    y|Y|yes|YES) ;;
    *) printf '已取消安装\n'; exit 0 ;;
  esac
fi

# 问 1：绑定域名
if [ -n "$DOMAIN" ]; then
  valid_domain "$DOMAIN" || die "域名格式不正确：$DOMAIN"
else
  if [ "$YES" != "1" ] && [ "$TTY" = "1" ]; then
    while :; do
      _ans="$(ask "请输入要绑定的域名（留空暂不绑定，回车跳过）：" "")"
      _ans="$(printf '%s' "$_ans" | tr -d '[:space:]' | tr 'A-Z' 'a-z')"
      if [ -z "$_ans" ]; then DOMAIN=""; break; fi
      if valid_domain "$_ans"; then DOMAIN="$_ans"; break; fi
      printf '%s\n' "${C_WARN}  域名格式不正确，请输入形如 monitor.example.com 的域名，或直接回车跳过${C_END}" >&3
    done
  fi
fi
if [ -n "$DOMAIN" ]; then
  printf '已绑定域名：%s\n' "$DOMAIN"
  if [ -z "$EMAIL" ]; then EMAIL="admin@${DOMAIN}"; fi
  printf '  请到域名商把 %s 的 A 记录指向 %s\n' "$DOMAIN" "$PUBLIC_IP"
else
  printf '未填写域名：安装后将通过 http://%s:<端口> 访问，稍后可重跑本脚本补绑域名\n' "$PUBLIC_IP"
fi

# 问 2：后台密码（自动生成 / 自定义）
EXISTING_PW=""
if [ -f "${APP_DIR}/.env" ]; then
  EXISTING_PW="$(grep -E '^ADMIN_PASSWORD=' "${APP_DIR}/.env" 2>/dev/null | head -1 | cut -d= -f2- || true)"
fi
PASSWORD=""
if [ "$RANDOM_ONLY" = "1" ]; then
  PASSWORD="$(gen_password)"
elif [ -n "$PASSWORD_INIT" ]; then
  valid_password "$PASSWORD_INIT" || die "密码不符合要求：至少 8 位，只能包含字母、数字和 . _ @ % + = : , / -"
  PASSWORD="$PASSWORD_INIT"
elif [ -n "$EXISTING_PW" ]; then
  PASSWORD="$EXISTING_PW"
  info "沿用已有后台密码"
elif [ "$YES" = "1" ] || [ "$TTY" != "1" ]; then
  PASSWORD="$(gen_password)"
else
  _mode="$(ask "后台密码：[1] 自动生成随机密码（推荐）  [2] 自定义密码  [1]: " "1")"
  if [ "$_mode" = "2" ]; then
    while :; do
      _p1="$(ask_secret "请输入后台密码（至少 8 位，字母数字及 ._@%+=:,/-）：")"
      if ! valid_password "$_p1"; then
        printf '%s\n' "${C_WARN}  密码不符合要求，请重新输入${C_END}" >&3
        continue
      fi
      _p2="$(ask_secret "请再输入一次确认：")"
      if [ "$_p1" != "$_p2" ]; then
        printf '%s\n' "${C_WARN}  两次输入不一致，请重新输入${C_END}" >&3
        continue
      fi
      PASSWORD="$_p1"
      break
    done
  else
    PASSWORD="$(gen_password)"
    printf '已自动生成随机密码（安装完成后会显示）\n'
  fi
fi

# 站点标题 / 端口
SITE_TITLE_VALUE="$SITE_TITLE_ARG"
if [ -z "$SITE_TITLE_VALUE" ] && [ -f "${APP_DIR}/.env" ]; then
  SITE_TITLE_VALUE="$(grep -E '^SITE_TITLE=' "${APP_DIR}/.env" 2>/dev/null | head -1 | cut -d= -f2- || true)"
fi
[ -n "$SITE_TITLE_VALUE" ] || SITE_TITLE_VALUE="站点服务状态"

existing_port=""
if [ -f "${APP_DIR}/.env" ]; then
  existing_port="$(grep -E '^PORT=' "${APP_DIR}/.env" 2>/dev/null | head -1 | cut -d= -f2- || true)"
fi
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }
if [ -n "$PORT_ARG" ]; then
  PORT_NUM="$PORT_ARG"
elif [ -n "$existing_port" ]; then
  PORT_NUM="$existing_port"
else
  PORT_NUM=""
  for _c in 8081 8080 8090 18080 28080 38080; do
    if ! port_busy "$_c"; then PORT_NUM="$_c"; break; fi
  done
fi
[ -n "$PORT_NUM" ] || die "没有找到可用端口，请用 --port 指定"
valid_port "$PORT_NUM" || die "端口不正确：$PORT_NUM"

CERT_DIR="${APP_DIR}/certs/${DOMAIN:-default}"
STEP_T0=$SECONDS
step_start() { STEP_T0=$SECONDS; printf '\n%s\n' "${C_BOLD}${C_INFO}[$1/6] $2${C_END}"; }
step_done() { ok "$1（$(( SECONDS - STEP_T0 ))s）"; }

# ---------- [1/6] 运行环境 ----------
step_start 1 "检查运行环境（Node 20+ 与 acme.sh）"
ensure_node
ensure_acme || true
step_done "运行环境就绪"

# ---------- [2/6] 源码与依赖 ----------
step_start 2 "下载源码并安装依赖"
prepare_app_dir
install_deps
step_done "代码与依赖就绪"

# ---------- [3/6] 配置与服务 ----------
step_start 3 "写入配置并启动 systemd 服务"
backup_db
LISTEN_HOST="0.0.0.0"
setup_env
install_service
if ! wait_health "$PORT_NUM" 45; then
  warn "健康检查未通过，最近日志："
  journalctl -u "$SERVICE_NAME" -n 25 --no-pager 2>/dev/null | tail -n 20 || true
  die "服务启动失败，请检查：journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
fi
step_done "服务已启动（端口 ${PORT_NUM}）"

# ---------- [4/6] 域名解析 ----------
step_start 4 "等待域名解析生效"
DNS_OK=0
if [ -z "$DOMAIN" ]; then
  info "未填写域名，跳过"
elif [ "$NO_CERT" = "1" ]; then
  info "已指定 --no-cert，跳过等待（请自行确认 ${DOMAIN} 的 A 记录指向 ${PUBLIC_IP}）"
else
  if wait_dns "$DOMAIN" "$PUBLIC_IP"; then DNS_OK=1; fi
fi
step_done "域名检查完成"

# ---------- [5/6] nginx ----------
step_start 5 "配置 nginx 反向代理"
NGINX_READY=0
HTTP_STAGE_DONE=0
HTTP_STAGE_WROTE=0
HTTP_STAGE_BAK=""
CERT_PREEXIST=0
if [ -z "$DOMAIN" ]; then
  info "未填写域名，跳过 nginx 配置"
elif [ "${SKIP_NGINX:-0}" = "1" ]; then
  warn "SKIP_NGINX=1，跳过 nginx 配置"
else
  if [ -z "$NGINX_BIN" ]; then
    info "未检测到 nginx，正在安装…"
    pkg_install nginx || warn "nginx 安装失败"
    detect_nginx
  fi
  # 系统包安装的 nginx 默认可能未启动（部分云镜像屏蔽了自动启动）
  [ -n "$NGINX_BIN" ] && ensure_nginx_running || true
  if [ -z "$NGINX_BIN" ] || [ -z "$NGINX_SITE_DIR" ]; then
    warn "没有可用的 nginx 或站点配置目录，跳过域名配置；请使用 http://${PUBLIC_IP}:${PORT_NUM}/"
  elif [ "$NO_CERT" = "1" ]; then
    mkdir -p "$ACME_WEBROOT"
    chmod 755 "$ACME_WEBROOT" 2>/dev/null || true
    if apply_proxy_conf write_http_proxy_conf; then
      NGINX_READY=1
      ok "已写入 ${NGINX_SITE_DIR}/${DOMAIN}.conf（HTTP 反代）"
    else
      warn "nginx 配置未生效，已回滚"
    fi
  elif [ "$DNS_OK" = "1" ]; then
    mkdir -p "$ACME_WEBROOT"
    chmod 755 "$ACME_WEBROOT" 2>/dev/null || true
    # 已有证书文件且不强制重签：跳过 80 端口验证配置，避免重跑时 HTTPS 站点短暂中断
    if [ "$FORCE_CERT" != "1" ] && [ -f "${CERT_DIR}/fullchain.pem" ] && [ -f "${CERT_DIR}/privkey.pem" ]; then
      CERT_PREEXIST=1
      HTTP_STAGE_DONE=1
      info "已存在证书文件，跳过 80 端口验证配置"
    elif apply_proxy_conf write_http_only_conf; then
      HTTP_STAGE_DONE=1
      HTTP_STAGE_WROTE=1
      HTTP_STAGE_BAK="$LAST_BAK"
      ok "已写入 80 端口验证配置（${NGINX_SITE_DIR}/${DOMAIN}.conf）"
    else
      warn "nginx 配置未生效，已回滚"
    fi
  else
    warn "域名解析尚未指向本机，先跳过 nginx / 证书配置；解析生效后重跑本脚本：bash ${APP_DIR}/install.sh"
  fi
fi
step_done "nginx 配置完成"

# ---------- [6/6] 证书 ----------
step_start 6 "申请 HTTPS 证书"
HTTPS_OK=0
if [ "$NO_CERT" = "1" ]; then
  info "已指定 --no-cert，跳过证书申请"
elif [ -z "$DOMAIN" ] || [ "$HTTP_STAGE_DONE" != "1" ]; then
  info "跳过（没有可用的域名 / nginx 配置）"
elif [ "${SKIP_CERT:-0}" = "1" ]; then
  warn "SKIP_CERT=1，跳过证书申请"
else
  if ! ensure_acme; then
    warn "acme.sh 不可用，跳过 HTTPS（可手动安装 acme.sh 后重跑本脚本补证书）"
  else
    CERT_READY=0
    if [ "$FORCE_CERT" != "1" ] && [ -f "${CERT_DIR}/fullchain.pem" ] && [ -f "${CERT_DIR}/privkey.pem" ]; then
      info "已有证书文件，跳过签发（需要重新签发请加 --force-cert）"
      CERT_READY=1
    elif acme_issue; then
      if acme_install_cert; then CERT_READY=1; else warn "证书安装失败"; fi
    else
      warn "证书申请失败，请检查域名解析 / 80 端口 / acme.sh 日志"
    fi
    if [ "$CERT_READY" = "1" ]; then
      if apply_proxy_conf write_https_conf; then
        HTTPS_OK=1
        ok "HTTPS 已就绪：https://${DOMAIN}"
      else
        warn "HTTPS 的 nginx 配置未生效，已回滚到 80 端口验证配置"
      fi
    fi
  fi
fi

# 证书没建成：把 80 端口验证配置回滚掉，避免半成品站点对外
if [ "$NO_CERT" != "1" ] && [ "$HTTPS_OK" != "1" ] && [ "$HTTP_STAGE_WROTE" = "1" ]; then
  nginx_conf_restore "${NGINX_SITE_DIR}/${DOMAIN}.conf" "${HTTP_STAGE_BAK:-}"
  nginx_apply >/dev/null 2>&1 || true
  info "已回滚 80 端口验证配置（证书未就绪前不暴露半成品站点）"
fi
step_done "证书步骤完成"

# 对外访问成立后，后台收紧为只监听 127.0.0.1（经 nginx 访问）
if [ "$HTTPS_OK" = "1" ] || { [ "$NO_CERT" = "1" ] && [ "$NGINX_READY" = "1" ]; }; then
  bind_loopback_only
  if [ "$HTTPS_OK" = "1" ]; then
    open_firewall 80
    open_firewall 443
  elif [ "$NO_CERT" = "1" ]; then
    open_firewall 80
  fi
fi

# 保存状态（重跑时沿用域名 / 邮箱）
cat >"${APP_DIR}/.install-state" <<EOF
DOMAIN=${DOMAIN}
EMAIL=${EMAIL}
EOF
chmod 600 "${APP_DIR}/.install-state" 2>/dev/null || true

# ---------- 结束输出 ----------
if [ "$HTTPS_OK" = "1" ]; then
  ACCESS_URL="https://${DOMAIN}/"
  ADMIN_URL="https://${DOMAIN}/admin"
elif [ "$NO_CERT" = "1" ] && [ "$NGINX_READY" = "1" ]; then
  ACCESS_URL="http://${DOMAIN}/"
  ADMIN_URL="http://${DOMAIN}/admin"
else
  ACCESS_URL="http://${PUBLIC_IP}:${PORT_NUM}/"
  ADMIN_URL="http://${PUBLIC_IP}:${PORT_NUM}/admin"
  open_firewall "$PORT_NUM" || true
fi

TOTAL=$(( SECONDS - START_SECONDS ))
printf '\n'
printf '%s\n' "${C_GREEN}  ╔════════════════════════════════════════════╗${C_END}"
printf '%s\n' "${C_GREEN}  ║            Beacon Monitor 安装成功         ║${C_END}"
printf '%s\n' "${C_GREEN}  ╚════════════════════════════════════════════╝${C_END}"
printf '    访问地址：%s\n' "$ACCESS_URL"
printf '    管理后台：%s\n' "$ADMIN_URL"
if [ "$LISTEN_HOST" = "127.0.0.1" ]; then
  printf '    内网地址：http://127.0.0.1:%s/（仅本机 + nginx 反代访问）\n' "$PORT_NUM"
else
  printf '    内网地址：http://127.0.0.1:%s/\n' "$PORT_NUM"
fi
printf '    后台密码：%s\n' "$PASSWORD"
printf '    数据目录：%s/data\n' "$APP_DIR"
printf '    安装日志：%s\n' "$LOG_FILE"
printf '    总耗时：%s 分 %s 秒\n' "$(( TOTAL / 60 ))" "$(( TOTAL % 60 ))"
printf '\n'
if [ -n "$DOMAIN" ] && [ "$HTTPS_OK" != "1" ] && [ "$NO_CERT" != "1" ]; then
  warn "域名还没解析好或证书未签发：解析生效后重跑 bash ${APP_DIR}/install.sh 即可自动补证书"
fi
if [ -n "$DOMAIN" ]; then
  warn "云服务器请在控制台「安全组 / 防火墙」确认已放行 TCP 80 和 443"
fi
warn "以后更新：bash ${APP_DIR}/update.sh    查看日志：journalctl -u ${SERVICE_NAME} -f"
warn "忘记密码：grep '^ADMIN_PASSWORD=' ${APP_DIR}/.env"
_ad_switch="$(env_get "${APP_DIR}/.env" AUTO_DISCOVER)"
_ad_min="$(env_get "${APP_DIR}/.env" DISCOVER_INTERVAL_MIN)"
if [ "$_ad_switch" = "0" ]; then
  printf '%s\n' "${C_DIM}    自动发现已关闭（AUTO_DISCOVER=0），可在 ${APP_DIR}/.env 中开启${C_END}"
else
  printf '%s\n' "${C_DIM}    自动发现已开启：会读取本机 nginx 站点 + ss 监听端口，每 ${_ad_min:-10} 分钟扫描一次${C_END}"
fi
printf '\n'
