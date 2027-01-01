#!/usr/bin/env bash
#
# Beacon Monitor 升级脚本（裸机 + systemd，不依赖 Docker）
#
# 用法：
#   bash update.sh                     升级当前安装目录（拉取最新代码 → 装依赖 → 备份数据库 → 重启服务）
#   bash update.sh --dir /opt/beacon-monitor --service-name beacon-monitor
#   bash update.sh --no-backup         跳过数据库备份（不建议）
#
# 说明：
#   - 升级前会自动在线备份 SQLite（sqlite3 .backup 或 better-sqlite3 backup），保留最近 10 份到 <目录>/backups/
#   - 只更新代码与依赖，不动 .env 与 data/ 里的数据
#   - 重启后 /healthz 检查失败会自动回滚：git 安装回滚到升级前提交；非 git 安装回滚到升级前打包的代码备份
#   - UPDATE_SRC_URL=https://mirror/a.tar.gz  覆盖源码包下载地址（空格分隔多个，自建镜像/调试用）
#
set -euo pipefail

REPO_SLUG="hexoblog-web-site/beacon-monitor"
REPO_URL="https://github.com/${REPO_SLUG}.git"
BRANCH="${BRANCH:-main}"

C_BOLD=$'\033[1m'; C_GREEN=$'\033[32m'; C_INFO=$'\033[36m'; C_WARN=$'\033[33m'; C_ERR=$'\033[31m'
C_DIM=$'\033[2m'; C_END=$'\033[0m'
info() { printf '%s\n' "${C_INFO}$*${C_END}"; }
ok()   { printf '%s\n' "${C_GREEN}✓ $*${C_END}"; }
warn() { printf '%s\n' "${C_WARN}⚠ $*${C_END}"; }
die()  { printf '%s\n' "${C_ERR}✗ $*${C_END}" >&2; exit 1; }

usage() {
  sed -n '2,17p' "${BASH_SOURCE[0]:-/dev/stdin}" 2>/dev/null | sed 's/^# \{0,1\}//' || true
}

DIR_ARG=""; SERVICE_ARG=""; DO_BACKUP=1
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir) DIR_ARG="${2:-}"; [ "$#" -ge 2 ] || die "--dir 需要参数"; shift 2 ;;
    --dir=*) DIR_ARG="${1#*=}"; shift ;;
    --service-name) SERVICE_ARG="${2:-}"; [ "$#" -ge 2 ] || die "--service-name 需要参数"; shift 2 ;;
    --service-name=*) SERVICE_ARG="${1#*=}"; shift ;;
    --no-backup) DO_BACKUP=0; shift ;;
    --branch) BRANCH="${2:-}"; [ "$#" -ge 2 ] || die "--branch 需要参数"; shift 2 ;;
    --branch=*) BRANCH="${1#*=}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（用 --help 查看用法）" ;;
  esac
done

[ "$(id -u)" = "0" ] || die "请用 root 运行本脚本（需要重启 systemd 服务）"
command -v systemctl >/dev/null 2>&1 || die "需要 systemd（当前系统没有 systemctl）"
command -v curl >/dev/null 2>&1 || die "缺少 curl"

SELF="${BASH_SOURCE[0]:-}"
SELF_DIR=""
if [ -n "$SELF" ] && [ -f "$SELF" ]; then
  SELF_DIR="$(cd "$(dirname "$SELF")" 2>/dev/null && pwd || true)"
fi

env_get() { # $1=文件 $2=键 → 值（去掉 CR 与首尾引号）
  local v
  v="$(grep -E "^$2=" "$1" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '\r' || true)"
  v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  printf '%s' "$v"
}

if [ -n "$DIR_ARG" ]; then APP_DIR="$DIR_ARG"
elif [ -n "${INSTALL_DIR:-}" ]; then APP_DIR="${INSTALL_DIR}"
elif [ -n "$SELF_DIR" ] && [ -f "${SELF_DIR}/server/index.js" ]; then APP_DIR="$SELF_DIR"
else APP_DIR="/opt/beacon-monitor"; fi

[ -d "$APP_DIR" ] && [ -f "${APP_DIR}/server/index.js" ] || die "安装目录无效：${APP_DIR}（用 --dir 指定）"
[ -f "${APP_DIR}/.env" ] || die "找不到 ${APP_DIR}/.env，请确认这是用 install.sh 安装的目录"

ENV_FILE="${APP_DIR}/.env"
PORT_NUM="${PORT:-$(env_get "$ENV_FILE" PORT)}"
PORT_NUM="${PORT_NUM:-8081}"
SERVICE_NAME="${SERVICE_ARG:-$(env_get "$ENV_FILE" SERVICE_NAME)}"
SERVICE_NAME="${SERVICE_NAME:-beacon-monitor}"

if [ ! -f "/etc/systemd/system/${SERVICE_NAME}.service" ]; then
  die "找不到 systemd 服务：${SERVICE_NAME}.service（用 --service-name 指定，或先运行 install.sh）"
fi

NODE_BIN="$(command -v node 2>/dev/null || true)"
[ -n "$NODE_BIN" ] || NODE_BIN="/usr/local/bin/node"
[ -x "$NODE_BIN" ] || NODE_BIN="/opt/beacon-node/bin/node"
[ -x "$NODE_BIN" ] || die "找不到 node"
NPM_BIN="$(command -v npm 2>/dev/null || true)"
[ -n "$NPM_BIN" ] || NPM_BIN="$(dirname "$NODE_BIN")/npm"
[ -x "$NPM_BIN" ] || die "找不到 npm"

LOG_FILE="${APP_DIR}/update.log"
: >"${LOG_FILE}" 2>/dev/null || LOG_FILE="/tmp/beacon-update.log"
START_SECONDS=$SECONDS

version_of() {
  curl -fsS --max-time 5 "http://127.0.0.1:${PORT_NUM}/api/version" 2>/dev/null \
    | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' | head -n 1 || true
}
wait_health() {
  local tries="${1:-40}" i
  for i in $(seq 1 "$tries"); do
    if curl -fsS --max-time 2 "http://127.0.0.1:${PORT_NUM}/healthz" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

prune_backups() {
  local dir="$1"
  { ls -1t "${dir}"/beacon-monitor-*.db 2>/dev/null | tail -n +11 | while IFS= read -r f; do rm -f "$f" || true; done; } || true
  { ls -1t "${dir}"/code-*.tar.gz 2>/dev/null | tail -n +4 | while IFS= read -r f; do rm -f "$f" || true; done; } || true
  return 0
}

backup_db() {
  local db_file="${APP_DIR}/data/beacon-monitor.db"
  [ -f "$db_file" ] || { info "尚未生成数据库文件，跳过备份"; return 0; }
  local bdir="${APP_DIR}/backups"
  mkdir -p "$bdir"
  chmod 700 "$bdir" 2>/dev/null || true
  local out="${bdir}/beacon-monitor-$(date +%Y%m%d-%H%M%S).db"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$db_file" ".backup '${out}'" >>"${LOG_FILE}" 2>&1 || warn "数据库备份失败（sqlite3），继续升级"
  else
    "$NODE_BIN" -e '
      const Database = require(process.argv[1] + "/node_modules/better-sqlite3");
      const db = new Database(process.argv[2]);
      db.backup(process.argv[3]).then(() => { try { db.close(); } catch (e) {} process.exit(0); })
        .catch((e) => { console.error(e.message); process.exit(1); });
    ' "$APP_DIR" "$db_file" "$out" >>"${LOG_FILE}" 2>&1 || warn "数据库备份失败，继续升级"
  fi
  if [ -s "$out" ]; then
    ok "已备份数据库：${out}"
    prune_backups "$bdir"
  else
    rm -f "$out" 2>/dev/null || true
    warn "数据库备份未生成文件，继续升级"
  fi
}

install_deps() {
  info "安装运行依赖（npm ci --omit=dev）…"
  if (cd "$APP_DIR" && "$NPM_BIN" ci --omit=dev --no-audit --no-fund >>"${LOG_FILE}" 2>&1); then
    ok "依赖安装完成"; return 0
  fi
  warn "默认源失败，换 npmmirror 重试…"
  if (cd "$APP_DIR" && "$NPM_BIN" ci --omit=dev --no-audit --no-fund \
      --registry="${NPM_REGISTRY:-https://registry.npmmirror.com}" >>"${LOG_FILE}" 2>&1); then
    ok "依赖安装完成（镜像源）"; return 0
  fi
  die "依赖安装失败，请查看日志：${LOG_FILE}"
}

CODE_BAK=""
# 非 git 安装：升级前把当前代码打包，失败时解回去
backup_code() {
  local bdir="${APP_DIR}/backups"
  mkdir -p "$bdir"
  chmod 700 "$bdir" 2>/dev/null || true
  local out="${bdir}/code-$(date +%Y%m%d-%H%M%S).tar.gz"
  if tar -czf "$out" -C "$APP_DIR"       --exclude=./node_modules --exclude=./data --exclude=./backups       --exclude=./.env --exclude='./.env.bak.*' --exclude=./certs --exclude='./*.log' . >>"${LOG_FILE}" 2>&1; then
    CODE_BAK="$out"
    ok "已备份当前代码：${out}"
    prune_backups "$bdir"
  else
    rm -f "$out" 2>/dev/null || true
    CODE_BAK=""
    warn "代码备份失败，将无法自动回滚"
  fi
}

restore_code() {
  [ -n "${CODE_BAK:-}" ] && [ -f "$CODE_BAK" ] || return 1
  local tmp=""
  tmp="$(mktemp -d /tmp/beacon-restore.XXXXXX)" || return 1
  if ! tar -xzf "$CODE_BAK" -C "$tmp" >>"${LOG_FILE}" 2>&1; then
    rm -rf "$tmp"; return 1
  fi
  find "$APP_DIR" -mindepth 1 -maxdepth 1     ! -name data ! -name backups ! -name certs ! -name node_modules ! -name .env \
    ! -name '.env.bak.*' ! -name '*.log' -exec rm -rf {} + >>"${LOG_FILE}" 2>&1 || true
  if ! (cd "$tmp" && tar -cf - .) | (cd "$APP_DIR" && tar -xf -) >>"${LOG_FILE}" 2>&1; then
    rm -rf "$tmp"; return 1
  fi
  rm -rf "$tmp"
  return 0
}

# 下载源码包并覆盖到安装目录（保留 .env / data / backups / certs / node_modules / 日志）
fetch_and_overlay_source() {
  local tmp_tar="" tmp_dir="" src_top=""
  tmp_tar="$(mktemp /tmp/beacon-src.XXXXXX.tar.gz)"
  local ok_dl=0 u urls=()
  if [ -n "${UPDATE_SRC_URL:-}" ]; then
    # 调试 / 自建镜像：用空格分隔的自定义源码包地址覆盖默认 GitHub 源
    read -r -a urls <<<"${UPDATE_SRC_URL}"
  else
    # 先解析最新提交 SHA，按 SHA 下载源码包，避免 CDN 缓存的分支包落后一两个提交
    local head_sha=""
    if command -v git >/dev/null 2>&1; then
      head_sha="$(git ls-remote "https://github.com/${REPO_SLUG}.git" "refs/heads/${BRANCH}" 2>/dev/null | awk 'NR==1{print $1}' || true)"
    fi
    if [ -z "$head_sha" ]; then
      head_sha="$(curl -fsSL --max-time 20 "https://api.github.com/repos/${REPO_SLUG}/commits/${BRANCH}" 2>/dev/null | sed -n 's/.*"sha"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' | head -n 1 || true)"
    fi
    if [ -n "$head_sha" ]; then
      urls=("https://codeload.github.com/${REPO_SLUG}/tar.gz/${head_sha}"
            "https://ghfast.top/https://github.com/${REPO_SLUG}/archive/${head_sha}.tar.gz"
            "https://gh-proxy.com/https://github.com/${REPO_SLUG}/archive/${head_sha}.tar.gz")
    else
      urls=()
    fi
    urls+=("https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/heads/${BRANCH}"
           "https://ghfast.top/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz"
           "https://gh-proxy.com/https://github.com/${REPO_SLUG}/archive/refs/heads/${BRANCH}.tar.gz")
  fi
  for u in "${urls[@]}"; do
    if curl -fsSL --max-time 90 "$u" -o "$tmp_tar" >>"${LOG_FILE}" 2>&1 && [ -s "$tmp_tar" ]; then ok_dl=1; break; fi
  done
  [ "$ok_dl" = "1" ] || { rm -f "$tmp_tar"; return 1; }
  tmp_dir="$(mktemp -d /tmp/beacon-src.XXXXXX)" || { rm -f "$tmp_tar"; return 1; }
  tar -xzf "$tmp_tar" -C "$tmp_dir" >>"${LOG_FILE}" 2>&1 || { rm -rf "$tmp_dir" "$tmp_tar"; return 1; }
  src_top="$(find "$tmp_dir" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [ -z "$src_top" ]; then rm -rf "$tmp_dir" "$tmp_tar"; return 1; fi
  if ! (cd "$src_top" && tar -cf - --exclude=.git .) | (cd "$APP_DIR" && tar -xf -) >>"${LOG_FILE}" 2>&1; then
    rm -rf "$tmp_dir" "$tmp_tar"; return 1
  fi
  rm -rf "$tmp_dir" "$tmp_tar"
  return 0
}

restart_and_check() {
  systemctl restart "${SERVICE_NAME}.service" >>"${LOG_FILE}" 2>&1 || return 1
  wait_health 60
}

BEFORE_VERSION="$(version_of)"
BEFORE_COMMIT=""
if [ -d "${APP_DIR}/.git" ] && command -v git >/dev/null 2>&1; then
  BEFORE_COMMIT="$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null || true)"
fi

info "${C_BOLD}Beacon Monitor 升级${C_END}  目录：${APP_DIR}  服务：${SERVICE_NAME}  端口：${PORT_NUM}  当前版本：${BEFORE_VERSION:-未知}"

# ---------- 1. 备份数据库 ----------
if [ "$DO_BACKUP" = "1" ]; then
  info "→ 备份数据库"
  backup_db
fi

# ---------- 2. 更新源码 ----------
info "→ 获取最新代码"
if [ -d "${APP_DIR}/.git" ] && command -v git >/dev/null 2>&1; then
  if git -C "$APP_DIR" fetch --depth 1 origin "$BRANCH" >>"${LOG_FILE}" 2>&1 \
      && git -C "$APP_DIR" reset --hard FETCH_HEAD >>"${LOG_FILE}" 2>&1; then
    ok "代码已更新到 origin/${BRANCH}"
  else
    warn "git 拉取失败，尝试直接下载源码包…"
    if fetch_and_overlay_source; then
      ok "代码已更新（源码包）"
    else
      die "代码下载失败（可稍后重试）"
    fi
  fi
else
  warn "目录不是 git 仓库，改为下载源码包更新"
  backup_code
  if fetch_and_overlay_source; then
    ok "代码已更新（源码包）"
  else
    if [ -n "$CODE_BAK" ] && [ -f "$CODE_BAK" ]; then
      warn "源码下载失败，恢复升级前代码…"
      restore_code || true
    fi
    die "代码下载失败（可稍后重试）；已恢复升级前代码"
  fi
fi

# ---------- 3. 安装依赖 ----------
info "→ 安装依赖"
install_deps

# ---------- 4. 重启并检查 ----------
info "→ 重启服务"
if restart_and_check; then
  AFTER_VERSION="$(version_of)"
  TOTAL=$(( SECONDS - START_SECONDS ))
  printf '\n'
  if [ -n "$BEFORE_VERSION" ] && [ "$BEFORE_VERSION" = "$AFTER_VERSION" ]; then
    ok "已是最新版本（v${AFTER_VERSION}），服务运行正常（耗时 ${TOTAL}s）"
  else
    ok "升级完成：${BEFORE_VERSION:-未知} → ${AFTER_VERSION:-未知}（耗时 ${TOTAL}s）"
  fi
  printf '  状态页  http://127.0.0.1:%s/\n' "$PORT_NUM"
  printf '  日志    journalctl -u %s -f\n' "$SERVICE_NAME"
  exit 0
fi

# ---------- 5. 失败回滚 ----------
warn "健康检查未通过，最近日志："
journalctl -u "$SERVICE_NAME" -n 30 --no-pager 2>/dev/null | tail -n 20 || true
if [ -n "$BEFORE_COMMIT" ] && [ -d "${APP_DIR}/.git" ]; then
  warn "尝试回滚到升级前提交 ${BEFORE_COMMIT:0:8}…"
  if git -C "$APP_DIR" reset --hard "$BEFORE_COMMIT" >>"${LOG_FILE}" 2>&1 \
      && (cd "$APP_DIR" && "$NPM_BIN" ci --omit=dev --no-audit --no-fund >>"${LOG_FILE}" 2>&1 || \
          (cd "$APP_DIR" && "$NPM_BIN" ci --omit=dev --no-audit --no-fund --registry="${NPM_REGISTRY:-https://registry.npmmirror.com}" >>"${LOG_FILE}" 2>&1)) \
      && restart_and_check; then
    die "升级失败，已自动回滚到升级前版本；请查看日志：${LOG_FILE}"
  fi
elif [ -n "${CODE_BAK:-}" ] && [ -f "$CODE_BAK" ]; then
  warn "尝试从代码备份回滚（${CODE_BAK}）…"
  if restore_code && install_deps && restart_and_check; then
    die "升级失败，已从代码备份回滚到升级前版本；请查看日志：${LOG_FILE}"
  fi
fi
die "升级失败，服务未能通过健康检查；请查看：journalctl -u ${SERVICE_NAME} -n 100 --no-pager"
