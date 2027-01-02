# Beacon Monitor

**一条命令装好的站点可用性监控 + 状态页。自动发现服务器上已经在跑的服务，不用手工加监控项。**

[![License: MIT](https://img.shields.io/badge/License-MIT-4f46e5.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](package.json)

```bash
curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash
```

装完会打印访问地址、管理后台（`/admin`）和随机密码；安装时填了域名，就连 nginx 反代和 HTTPS 证书一起配好。**不依赖 Docker**：直接裸装 + systemd，和宝塔 / 1Panel / acme.sh 同机共存。

> GitHub 访问慢的机器可以换成 jsDelivr 镜像（分支缓存可能延迟几分钟，建议以 raw 为准）：`curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash`

挂到博客上也只要一行（统一出口，状态灯 / 点赞 / 流量 / 友链 / 朋友圈都从这一个脚本按需装配）：

```html
<script src="https://你的状态页域名/beacon.js" defer></script>
```

![状态页](docs/preview-status.png)

---

## 目录

- [为什么用它](#为什么用它)
- [安装：宝塔风格向导](#安装宝塔风格向导)
- [自动发现：为什么不用手配](#自动发现为什么不用手配)
- [绑定域名与 HTTPS](#绑定域名与-https)
- [接入到你的博客](#接入到你的博客)
- [四个博客功能](#四个博客功能)
- [点赞：互动计数](#点赞互动计数)
- [流量概览：站点访问、搜索词与关键词词库](#流量概览站点访问搜索词与关键词词库)
- [友链与朋友圈](#友链与朋友圈)
- [配置项](#配置项)
- [通知](#通知)
- [证书到期](#证书到期)
- [内容自动化](#内容自动化收录提交运营周报)
- [从 Glue 迁移](#从-glue-迁移)
- [升级与运维](#升级与运维)
- [常见问题](#常见问题)
- [本地开发](#本地开发)
- [安全说明](#安全说明)
- [License](#license)

## 为什么用它

|  | Beacon Monitor | Uptime Kuma | 哪吒监控 |
| --- | --- | --- | --- |
| 安装 | 一行命令，交互只问域名和密码；自动装 Node、systemd、nginx、HTTPS 证书 | 手动 compose + 逐个加监控 | 服务端 + 被控端 agent |
| 运行方式 | 裸机 + systemd，单进程，约 60–80 MB | 容器 | 服务端 + agent |
| 新增监控项 | **自动扫本机 nginx 站点与监听端口并收录** | 手工填写 | 手工填写 |
| 界面形态 | 分组状态页（灯塔 / HeoStatus 风格） | 列表 + 状态页 | 面板 + 状态页 |
| 适合 | 个人博客、小站，一台机器几个服务 | 通用监控 | 服务器运维 |

适合：**一台服务器 + 几个自建服务（博客、图床、API、面板）**，想要一个像 `lighthouse.zhheo.com` 那样的状态页，又不想挨个配监控项。

## 安装：宝塔风格向导

复制到服务器 SSH 窗口回车（root 用户），一路回车即可：

```bash
curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash
```

> GitHub 访问慢的机器也可换 jsDelivr 镜像（分支缓存可能延迟几分钟）：`curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash`

向导只问两件事：

```
  ┌────────────────────────────────────────────┐
  │           Beacon Monitor 安装向导          │
  └────────────────────────────────────────────┘
  系统：Ubuntu 24.04 x86_64
  公网 IP：1.2.3.4
  nginx：/www/server/nginx/sbin/nginx（站点目录：/www/server/panel/vhost/nginx）
  安装目录：/opt/beacon-monitor

是否确定安装 Beacon Monitor？(y/n) n
请输入要绑定的域名（留空暂不绑定，回车跳过）：
后台密码：[1] 自动生成随机密码（推荐）  [2] 自定义密码  [1]:
```

- **域名**可以留空：先用 `http://服务器IP:端口` 访问，以后想绑域名重跑一次脚本即可（会记住上次填的域名补证书）
- **密码**默认自动生成 12 位随机密码，装完显示在终端里，也会写进 `.env`

之后是 6 步进度，每步带耗时：

| 步骤 | 做什么 |
| --- | --- |
| `[1/6]` 运行环境 | 检测 Node 20+，没有则下载官方二进制包到 `/opt/beacon-node`（国内自动走 npmmirror 镜像，并用同源 `SHASUMS256.txt` 校验 SHA256）；**必选检查 acme.sh**：已有（`~/.acme.sh`、`/root/.acme.sh` 等）直接跳过，没有则用 `get.acme.sh` / `git clone` 拉到本机供后续签发与续签使用 |
| `[2/6]` 源码与依赖 | 拉取代码到安装目录（git / 源码包 / 镜像），`npm ci --omit=dev` |
| `[3/6]` 配置与服务 | 写入 `.env`（权限 600）、生成 systemd 服务 `beacon-monitor.service` 并启动，等待 `/healthz` |
| `[4/6]` 域名解析 | 轮询 A 记录是否指向本机公网 IP（最长 180 秒，可用 `WAIT_DNS_SECONDS` 调整） |
| `[5/6]` nginx | 自动探测宝塔 / 1Panel / 系统 nginx 的站点目录，先写 80 端口 HTTP-01 验证配置，`nginx -t` 通过才 reload，失败自动回滚 |
| `[6/6]` 证书 | 用上一步准备好的 acme.sh 签发 ECC 证书（HTTP-01 文件验证），装到 `<安装目录>/certs/<域名>/`，写入 HTTPS 配置，失败回滚 80 验证配置 |

全部成功后：后台自动收紧为只监听 `127.0.0.1`（对外只走 nginx），自动尝试放行 ufw / firewalld 的 80、443，最后打印：

```
  ╔════════════════════════════════════════════╗
  ║            Beacon Monitor 安装成功         ║
  ╚════════════════════════════════════════════╝
    访问地址：https://monitor.example.com/
    管理后台：https://monitor.example.com/admin
    内网地址：http://127.0.0.1:8081/（仅本机 + nginx 反代访问）
    后台密码：xxxxxxxxxxxx
    数据目录：/opt/beacon-monitor/data
    安装日志：/opt/beacon-monitor/install.log
    总耗时：0 分 42 秒
```

**域名还没解析好？** 没关系：第 4 步等不到解析会跳过 nginx 和证书，先用 IP 访问；等 A 记录生效后再执行一次 `bash /opt/beacon-monitor/install.sh`，会沿用已有密码、数据和域名，只补 nginx 与证书。

### 非交互安装 / 自定义参数

```bash
# 指定域名、密码、端口
curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash -s -- \
  --domain monitor.example.com --password 'My-Passw0rd' --port 8081

# 全自动，全部用默认值（随机密码，不绑域名）
curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash -s -- --yes

# 只配 HTTP 反代，不申请证书（比如域名在 Cloudflare 开了小黄云代理）
bash install.sh --domain monitor.example.com --no-cert
```

| 参数 | 说明 |
| --- | --- |
| `--domain <域名>` | 要绑定的域名；留空则先用 `http://IP:端口` |
| `--email <邮箱>` | ACME 注册邮箱，默认 `admin@<域名>` |
| `--password <密码>` | 指定后台密码（至少 8 位，只能含字母数字与 `._@%+=:,/-`） |
| `--random-password` | 强制自动生成随机密码（默认） |
| `--port <端口>` | 内部监听端口，默认依次挑空闲的 8081 / 8080 / 8090 / 18080… |
| `--site-title <名称>` | 状态页标题（后台也能改） |
| `--dir <目录>` | 安装目录，默认 `/opt/beacon-monitor` |
| `--service-name <名>` | systemd 服务名，默认 `beacon-monitor` |
| `--no-cert` | 只写 HTTP 反代，不申请证书 |
| `--force-cert` | 强制重新签发（默认已有证书文件则复用） |
| `--yes`, `-y` | 不询问，全用默认值或上面参数 |
| `--uninstall` | 卸载：停服务、删 systemd unit、删 nginx 站点配置与证书副本，保留安装目录与数据 |
| `--purge-data` | 配合 `--uninstall`：连安装目录（含 `data/` 与备份）一起删除 |
| `-h`, `--help` | 显示帮助 |

环境变量：`ADMIN_PASSWORD`（同 `--password`）、`NODE_VERSION`（默认 `v22.23.4`）、`WAIT_DNS_SECONDS`（默认 180）、`ACME_HOME`（默认探测 `~/.acme.sh`）、`ACME_WEBROOT`（HTTP-01 验证目录，默认 `/var/www/beacon-acme`）、`GH_PROXY`（代码下载加速前缀）；调试用 `SKIP_NGINX=1`、`NGINX_RELOAD=0`、`SKIP_CERT=1`、`SKIP_ACME=1`、`SKIP_SOURCE_UPDATE=1`、`NGINX_BIN`、`NGINX_CONF`、`NGINX_SITE_DIR`。

### 手动部署（想改代码）

```bash
git clone https://github.com/hexoblog-web-site/beacon-monitor.git /opt/beacon-monitor
cd /opt/beacon-monitor && bash install.sh
```

`install.sh` 会识别脚本所在目录里已有的源码并直接使用（可 `git pull` 更新），不会重复下载。

## 自动发现：为什么不用手配

启动 6 秒后开始第一轮扫描，之后每 10 分钟一次。发现新的 Web 服务就**自动建监控项**，分组「自动发现」。

```
        ┌──────────────────────────────────────┐
        │ ① 读本机 nginx 站点配置               │ 反代域名 / 静态站 → 公网 URL
每 10   │ ② ss -ltnp 扫本机所有监听端口         │ 只留本机能访问的非系统端口
分钟 ──▶└─────────────────┬────────────────────┘
                          ▼
              ┌────────────────────────┐
              │ ③ HTTP 验证 2xx / 3xx   │ 用页面 <title> 当名字
              └───────────┬────────────┘
                          ▼
            自动建监控项（分组：自动发现，间隔 120s）
```

| 探测路径 | 能发现什么 | 说明 |
| --- | --- | --- |
| nginx 站点识别 | 宝塔 / 1Panel / 系统 nginx 里配的反向代理站（`proxy_pass` 到本机端口，如 twikoo）和静态站（`root` / `alias`，纯 301 跳转块不算） | 自动探测 `/www/server/panel/vhost/nginx`、`/etc/nginx/sites-enabled`、`/etc/nginx/conf.d`、1Panel 等目录，`NGINX_HOST_DIR` 可手动指定 |
| 本机端口探测 | 直接监听端口上的 Nginx、Hexo、Node、Grafana 等；`ss -ltnp` 过滤数据库、SSH、面板等非 HTTP 服务 | `ss` 不可用时退回内置常见端口表；`HOST_GATEWAY` 默认 `127.0.0.1` |

内置兜底探测端口：`80 443 3000 4000 4321 5000 5173 7860 8000 8008 8080 8081 8088 8090 8443 8888 9000 9090 2368 5001 8501 10086`
自定义：`.env` 里 `DISCOVER_PORTS=8080,9000,12345`。

几条规则，避免它「自作聪明」：

- **只新增**，从不修改、停用或删除你手工建的监控项
- 同一 URL 只收录一次；已存在的地址直接跳过
- 后台删掉一个自动项 → 该地址进忽略名单，**不会再被扫出来**
- 只收录 HTTP 能正常响应（2xx/3xx）的地址，不会把数据库、SSH 端口塞进列表
- 同一端口既有 nginx 反代域名又是监听端口时，**优先用公网域名**，不再用 `127.0.0.1` 重复试
- 反代指向后台自己端口的域名会跳过，不会把后台加进监控
- 已有的 nginx 站点包含 80 / 443，端口扫描自动跳过这两个端口
- 完全关闭：`AUTO_DISCOVER=0`；只想关掉 nginx 站点识别：`.env` 里把 `NGINX_HOST_DIR` 指到一个不存在的目录
- 新装默认**不预置**任何示例监控（需要初始化可直接用 `SEED_MONITORS='[{"name":"博客","url":"https://example.com/"}]'` 指定）
- 本机端口收录的监控（`http://127.0.0.1:xxxx`）在后台正常显示地址，**公开状态页与公开接口只显示「本机内网服务」**，不暴露内网地址

## 绑定域名与 HTTPS

`install.sh` 已经把这些做完了：nginx 站点配置写在 nginx 的站点目录（宝塔为 `/www/server/panel/vhost/nginx/<域名>.conf`），证书用 acme.sh 以 HTTP-01 文件验证签发（webroot `/var/www/beacon-acme`），装到 `<安装目录>/certs/<域名>/` 并自动续期，续期后自动 reload nginx。

需要手动配置时，等价写法如下（端口按 `.env` 的 `PORT` 改）：

```nginx
server {
    listen 80;
    server_name status.example.com;

    location / {
        proxy_pass http://127.0.0.1:8081;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
nginx -t && systemctl reload nginx
apt install -y certbot python3-certbot-nginx && certbot --nginx -d status.example.com
```

接上 nginx 后建议让后台只监听本机（`install.sh` 已自动做）：

```dotenv
HOST=127.0.0.1
```

改完执行 `systemctl restart beacon-monitor`。

> 用宝塔面板手动加站点时，反向代理目标填 `http://127.0.0.1:<PORT>`，SSL 在「网站 → SSL」里申请即可；之后后台「证书 → 一键续签」也会走宝塔或 acme.sh 中实际管理该证书的那一个。

## 接入到你的博客

先说结论：**博客一行代码都不用改，监控是「服务器主动去访问博客」**。Beacon Monitor 每隔 60–120 秒自己发一个 GET 请求，看你的博客还活着没有。博客不需要装插件、不需要埋 JS、不需要对外开放额外接口。

```
Beacon Monitor（你的服务器）  ──GET https://www.manimblog.cn/──▶  博客
        │                                                        │
        └──────────  记录状态码 / 延迟 / 结果  ◀─────────────────┘
```

只要满足两个条件，监控就能跑起来：

1. 博客公网可访问，且从监控服务器能连通（同机部署时甚至可以监控 `http://127.0.0.1:4000`）
2. **没有被防火墙 / CC 防护拦掉**：宝塔、1Panel、Cloudflare 的 Bot Fight Mode、阿里云 WAF 之类可能把监控请求当爬虫。把监控服务器 IP 加白，或放行 UA `BeaconMonitor/1.0`

然后把「状态页」挂到博客上。**最省事的方式只要一行**：

### 1. 一行 script（推荐）

```html
<script src="https://status.manimblog.cn/beacon.js" defer></script>
```

**统一出口**：`beacon.js` 只做调度——按页面里的元素自动装配状态灯（独立的 `/status-widget.js`）、点赞、流量、友链、朋友圈，没有对应元素就不下载对应模块；贴到哪就渲染在哪（状态灯在脚本原位置）。只想展示状态灯、不要其他能力时加 `data-no-engage data-no-traffic` 即可；也可以单独引 `/status-widget.js` 只渲染状态灯。

> 旧脚本名 `/status.js`、`/s.js`、`/api/status.js`、`/b.js`、`/api/beacon.js` 仍指向 `beacon.js`；`/status-widget.js` 指向独立状态灯渲染器，之前单独引它只显示状态灯的站点不用改；经 `beacon.js` 接入的站点，状态灯参数（`data-href` / `data-monitor` / `data-size` / `data-text-*` 等）会原样透传给 `status-widget.js`。

- 状态灯的判定、文案、tooltip、跳转地址、刷新频率**全部由程序下发**（`/api/summary.json` 的 `level / text / tooltip / href / refreshInterval`），改文案 / 刷新频率在后台「站点设置 → 状态灯展示」，不用改主题、不用重新部署博客
- 颜色跟随博客正文，**浅色/深色主题都自动适配**，不用写 CSS；主题给 `a` 加的下划线 / hover 变色会被压掉
- 粘在页脚就出现在页脚；粘在 `<head>`（主题的「自定义头部代码」）会等页面就绪后自动挂到 `footer` / `body` 末尾
- 加载时先显示「正在检测」，首次请求失败退成「状态未知」，不会一直卡在检测中
- 轮询间隔听接口的 `refreshInterval`；失败指数退避（60→120→240 秒，封顶 10 分钟）并保留上一次结果；后台标签页暂停、回前台立即刷新
- 全部正常是绿点、有异常变红点、响应慢变黄点、维护蓝点，语义等级由程序给（`ok / warn / danger / maintenance / unknown`）
- 统一入口 `beacon.js` 约 5 KB（纯调度加载器），状态灯 `status-widget.js` 约 11 KB（含内联样式，默认按需加载），其余模块按需加载，无依赖，`defer` 粘贴即可

![浅色主题下的效果](docs/preview-dot-light.png)
![深色主题下的效果](docs/preview-dot-dark.png)

统一入口的可选开关（状态灯相关参数）：

| 属性 | 作用 |
| --- | --- |
| `data-no-status` | 不装配状态灯（只要流量 / 点赞时） |
| `data-no-engage` | 不装配点赞与浏览上报 |
| `data-no-traffic` | 不装配流量统计 |
| `data-href="https://..."` | 状态灯点击后跳转的地址，默认用接口给的 `href`（状态页首页） |
| `data-monitor="1"` | 只反映某个监控项，ID 在后台列表看 |
| `data-text-ok="全站正常"` | 自定义正常时的文案，优先于接口文案（还有 `data-text-slow` / `data-text-down` / `data-text-pending` / `data-text-unknown`，`down` 可用 `{n}` 代表异常项数；通常不用写，后台可改） |
| `data-size="13"` | 文字字号（px，10–20），不填默认 12，可对齐页脚字号 |
| `data-target="self"` | 在当前页打开状态页（默认新标签页） |
| `data-base="https://..."` | 状态页挂在反向代理子目录时，手动指定根地址 |

想让圆点出现在页脚的指定位置，也可以在目标处放一个空标签，脚本会优先填进去：

```html
<span data-beacon-status></span>
<script src="https://status.manimblog.cn/beacon.js" defer></script>
```

### 2. 一张图片（完全不用 JS）

Markdown、邮件、任何不能跑脚本的地方都能用：

```html
<a href="https://status.manimblog.cn/"><img src="https://status.manimblog.cn/dot.svg" alt="所有业务正常"></a>
```

- 纯 SVG，30 秒缓存，零 JS、零布局抖动
- 圆点按状态变色，文字跟着变（「所有业务正常」/「2 项服务异常」/「部分服务较慢」）
- 只看单项：`?monitor=1`；自定义文案 `?text=...`；深色页脚可加 `?color=%239aa4b2`

需要「标签 + 值」那种盾牌样式，把 `dot.svg` 换成 `badge.svg?label=服务状态`。

### 3. 整块嵌入（iframe）

```html
<iframe src="https://status.manimblog.cn/?embed=1" loading="lazy"
  style="width:100%;height:460px;border:0;border-radius:12px"></iframe>
```

`?embed=1` 会隐藏页头页脚，只留状态横幅 + 分组卡片 + 心跳条，适合「关于」页或独立状态页。

![嵌入模式](docs/preview-embed.png)

### 4. 自己写组件（走 JSON）

公开接口带 CORS，想完全自定义样式就读这个，比 `/api/status` 轻得多：

```html
<script>
  fetch('https://status.manimblog.cn/api/summary.json')
    .then((r) => r.json())
    .then((d) => {
      document.getElementById('my-status').textContent = d.text; // 所有业务正常
    });
</script>
```

```json
{
  "apiVersion": 1,
  "total": 3, "up": 3, "down": 0, "slow": 0, "maintenance": 0,
  "state": "ok",
  "level": "ok",
  "text": "所有业务正常",
  "tooltip": "所有业务正常 · 更新于 13:28",
  "href": "https://status.manimblog.cn/",
  "refreshInterval": 60,
  "title": "站点服务状态",
  "updatedAt": 1794720000000
}
```

- `level`：语义等级 `ok / warn / danger / maintenance / unknown`，客户端自己映射颜色
- `text` / `tooltip` / `href` / `refreshInterval`：展示契约，后台「站点设置 → 状态灯展示」可改文案与间隔，客户端不用改
- `state` 取值：`ok` / `slow` / `down` / `unknown`（兼容旧组件）。加 `?monitor=1` 只看单项。

需要更细的数据（每个监控项的延迟、可用率、心跳）再用 `/api/status`：

```json
{
  "site": { "title": "站点服务状态", "description": "..." },
  "summary": { "total": 3, "up": 3, "down": 0, "unknown": 0 },
  "groups": [
    {
      "name": "站点",
      "up": 2,
      "total": 2,
      "monitors": [
        {
          "id": 1, "name": "博客首页", "url": "https://www.manimblog.cn/",
          "status": "up", "latency": 880, "statusCode": 200,
          "uptime24h": 98.35, "certDays": 87,
          "heartbeat": [{ "ts": 1794720000000, "ok": true, "code": 200, "latency": 874 }]
        }
      ]
    }
  ],
  "updatedAt": 1794720000000
}
```

`status` 取值：`up` 正常 / `slow` 较慢 / `down` 异常 / `pending` 等待首次检测。

### Hexo 放哪里

| 位置 | 做法 |
| --- | --- |
| 页脚（最像截图的位置） | 主题 footer 片段：Butterfly 是 `themes/butterfly/layout/includes/footer.pug`，NexT 是 `layout/_partials/footer.swig`，把那一行 `<script>` 贴在备案号后面 |
| 导航菜单 | `_config.yml` 或主题配置的 `menu` 里加 `服务状态: https://status.manimblog.cn/` |
| 独立页面 | `hexo new page status`，页面里贴 iframe |

后台「博客接入 → 状态展示」标签页可以直接复制这三段代码，域名会自动填成你当前的访问地址（流量统计、点赞互动、友情链接、朋友动态的接入代码也都在「博客接入」对应标签页里）：

![后台接入面板](docs/preview-embed-code.png)

### 三个容易踩的坑

1. **HTTPS 混合内容**：博客是 `https://`，状态页就必须也是 `https://`，否则脚本和图片会被浏览器拦掉。给 `status.manimblog.cn` 配证书（见上一节）。
2. **CDN 缓存**：状态页套了 CDN 的话，对 `/api/*`、`/beacon.js`、`/*.svg` 排除缓存或设短 TTL（响应已带 `Cache-Control: max-age=30~600`；旧名 `/status.js`、`/status-widget.js` 同理）。
3. **监控被当成爬虫**：Cloudflare 的 Bot Fight Mode 会拦非常规 UA，放行 `BeaconMonitor/1.0` 或对监控域名关掉该功能。

## 四个博客功能

后台侧边栏「监控与数据」下是四个各自独立的博客功能，各管一摊、互不混淆；运维类面板（计划维护、邮件通知、证书到期、站点设置、博客接入）保持独立。

| 功能 | 负责什么 | 不再负责什么 |
| --- | --- | --- |
| 流量概览 | 全站流量统计：站点浏览 / 访客、最近 14 天浏览趋势、文章浏览明细，以及搜索词监控、关键词词库、会话分析与爬虫识别 | — |
| 点赞 | 只负责互动点赞计数：赞、收藏、有用、没用、有用率与文章互动明细 | 浏览、访客、浏览趋势、文章浏览排行（已并入流量概览） |
| 友链巡检 | 添加和检测友情链接：申请审核、友链墙、申请页、单条检测与自动巡检、对外 JSON | 朋友动态展示 |
| 朋友圈 | 只负责调用友链博客的网站内容：抓取已通过友链的 RSS，聚合成朋友圈 | 友链的增删与审核 |

> 四个功能共用同一份全站引入脚本 `beacon.js`（统一出口，旧 `status.js`、`e.js` 仍兼容），接入方式不变。

## 点赞：互动计数

> 模块版本 0.1.0 · 私域部署

一套程序只服务你自己这一个站。数据全部落在本机 `data/beacon-monitor.db`，不对外共享、不需要账号、不连第三方。

核心原则只有一条：**公开接口只吐数字，明细必须登录后台**。

| | 谁能看 | 有什么 |
| --- | --- | --- |
| 私域 | 只有你，登录 `/admin` | 每篇文章的赞、收藏、有用、没用与有用率、互动明细（浏览与访客在流量概览） |
| 公域 | 任何访客 | 只有数字：`👍 12 · ☆ 8 · 本文对 37 人有帮助` |

### 接入：全站只引这一行

放在所有页面的底部（主题的 footer 片段里）：

```html
<script src="https://status.你的域名/beacon.js" defer></script>
```

这一行是**统一出口**，负责全部前台能力，不需要再引第二个脚本：

| 页面上有 | 它就做 |
| --- | --- |
| （默认） | 按需加载 `/status-widget.js` 在脚本原位置渲染状态灯；要放别处就留一个 `[data-beacon-status]` 挂载位 |
| `[data-engage]` | 绑定点赞 / 收藏 / 有用 / 没用，点击上报 |
| `[data-engage-count]` | 回填只读数字 |
| `[data-moments]` 或 `#fcircle` | 按需加载朋友圈模块并渲染卡片墙 |
| `[data-friends]` | 按需加载友链墙（可以直接取代主题的 `link.yml`） |
| `[data-friend-apply]` | 按需加载友链申请表单 |
| 其余页面 | 自动加载 `/t.js` 流量概览埋点（与点赞并行，独立数据表；`data-no-traffic` 可关闭，`data-no-status` / `data-no-engage` 可关掉对应模块） |
| 无 | 只上报浏览量，什么都不画 |

页面上没有对应元素就不下载对应模块，文章页不会白拉朋友圈那一坨代码。同域部署时 `data-server` 可以省略。

### 文章页按钮

放在正文结束处。**内部留空**时，脚本会自动渲染图标和数字：

```html
<div class="post-actions">
  <button data-engage="like"></button>
  <button data-engage="collect"></button>
  <button data-engage="useful">有用</button>
  <button data-engage="useless">没用</button>
</div>
```

想自定义外观就自己写内容，脚本只负责绑定点击和更新数字。

### 列表页只读数字

首页、归档卡片里用 `data-engage-count`，**渲染成纯文本，点了不发请求**：

```html
<span data-engage-count="like">0</span>
```

一页上有多少个这样的元素都行，脚本会合并成**一次**批量请求（上限 50 个路径），不会一个卡片发一次。

需要指向别的文章时，在任意元素上加 `data-engage-path="/2026/11/hello/"`。

### 完全不用 JS

一张图就是一个数字，Markdown 里也能直接写：

```markdown
![](https://status.你的域名/api/e/count.svg?p=/2026/11/hello/&a=like&label=赞)
```

`a` 可选 `like` / `collect` / `useful` / `useless`。

### 数字是怎么算的

| 指标 | 口径 |
| --- | --- |
| PV 浏览量 | 每次上报都 +1，按「天 + 页面」累加 |
| UV 访客 | 同一访客同一天同一页只算一次 |
| 点赞 / 收藏 | 一人一篇一次，再点即取消（`toggled: false`） |
| 有用 / 没用 | 二选一互斥，点「有用」会自动撤掉「没用」 |

- 访客怎么认：优先用浏览器本地生成的 `bm_vid`（`localStorage`），换设备算新访客、共用出口 IP 的两个人不会被并成一个；拿不到时退回 `IP + UA` 的哈希。
- 库里存什么：只有 `sha256(随机盐 + 指纹)` 的前 16 位。**不存 IP 原文、不存 UA 原文**，盐在首次启动时随机生成。
- 按东八区切天，可用 `STAT_TZ_OFFSET_HOURS` 改。
- 机器人过滤：UA 命中 `bot / crawler / spider / curl / headless` 等一律不计数。
- 限流：单 IP 每分钟上报 120 次、互动 45 次，超出静默丢弃。

### 后台

「点赞」面板里有：累计点赞 / 累计收藏 / 标记有用 / 标记没用 / 有用率，按赞、有用排序的文章互动明细（分页，每页 10 条，列出赞 / 收藏 / 有用 / 没用 / 有用率）、清空统计（三个接入片段见后台「博客接入 → 点赞互动」标签页）。原「互动统计」里的今日浏览 / 今日访客 / 累计浏览 / 累计访客、最近 14 天浏览趋势和文章浏览 / 访客排行已拆出，合并到「流量概览」的「站点浏览与访客」。

站点设置里的两个开关：

- **启用站点统计（浏览与点赞）**：关掉后 `/api/e/*` 全部停止记账（流量概览里的站点浏览数据也会停止更新）。
- **公开显示浏览量**：关掉后公开接口不再返回 `pv`，前台只显示赞和收藏。

![后台点赞面板](docs/preview-engage.png)

## 流量概览：站点访问、搜索词与关键词词库

> 面向 Hexo 静态博客的流量统计模块 · 独立数据表、独立路由、独立面板；流量概览负责全站流量统计（含原互动统计里的浏览 / 访客 / 趋势 / 文章浏览明细），点赞只负责互动计数

流量概览包含两层数据：

- **站点浏览与访客**：来自全站 `e.js` 上报的 `page_view` / `page_visitor`——今日浏览与访客、累计浏览与访客、最近 14 天浏览柱状图、按浏览 / 访客排序的文章浏览明细（支持最近 7 / 30 / 90 天与全部）。
- **流量引擎**：来自 `/t.js` 埋点，回答「谁从哪来、看了什么、站内搜了什么、搜不到什么、哪些词值得写、哪些该屏蔽、蜘蛛和 AI 爬虫都干了啥」。

### 接入 Hexo：已经引了 beacon.js（或旧 status.js / e.js）的话，不需要改主题

> **全站已经按上文引了 `beacon.js` / `status.js` / `e.js` 的博客，升级服务端后流量统计自动生效**——脚本会自动加载 `/t.js` 并继承同一个 `data-server`，主题模板、主题 `_config.yml` 都不用动。想关闭自动加载就加 `data-no-traffic`；想指定搜索结果条目的选择器就加 `data-traffic-results=".search-result"`。

如果还没有引统一入口（或不想自动加载），也可以单独引入 `t.js`，放到主题 `layout/_partial/footer.ejs`（或 `after_footer.ejs`）的 `</body>` 之前：

```html
<script src="https://你的统计服务域名/t.js"
        data-server="https://你的统计服务域名"
        data-results-selector=".search-result"
        defer></script>
```

（两种方式只加载一次，不会重复初始化。）

| 属性 | 说明 |
| --- | --- |
| `data-server` | 统计服务地址；不填默认取脚本 `src` 的 origin |
| `data-results-selector` | 主题搜索结果条目的 CSS 选择器（如本地搜索插件的 `.search-result`），用来数结果条数、判断「搜索无结果」；不填则只记搜索词与次数，无法计数 0 结果 |
| `data-search-params` | 追加自定义的搜索参数名，逗号分隔（默认已内置 `q / s / wd / keyword / kw / search / query / keys / word`） |
| `data-ignore` | 忽略的路径前缀，逗号分隔（如 `/admin,/preview`） |
| `data-debug` | 控制台打印埋点日志 |

脚本自动处理：

- **页面浏览**：进入页面立即 `arrive`；停留时长与滚动比例在页面隐藏 / 离开 / 切页时用 `sendBeacon` 补报（`engage`，最短 1 秒）
- **SPA / PJAX 主题**：自动跟随 `pushState / replaceState / popstate / hashchange` 以及 `pjax / swup / turbolinks` 路由切换，每个「页面」单独计时，停留回填到上一页
- **站内搜索词**：URL 参数（`/search?q=...`、`/search/?keyword=...` 等）、常见搜索框输入停顿 1 秒 / 回车 / 表单提交都会记录；翻页（`page` / `p` > 1）不重复计；同一词 25 秒内去重
- **外链点击与文件下载**：站外链接记 `out`，压缩包 / 文档 / 音视频等直链记 `dl`，在「会话分析」里查看
- **访客标识**：与点赞共用 `localStorage.bm_vid`，同一访客前后端口径一致

搜索前拦截（可选）：主题可以在执行搜索前调用 `POST /api/t/search-check`（`content-type: text/plain` 或 `application/json`，body `{"q":"关键词"}`），返回 `{ blocked, reason }`（`reason` 为 `block` / `sensitive` / `auto` 或 `null`，不回传命中的具体规则词）；命中自动识别规则（敏感词 / 广告引流 / 垃圾词）或兜底屏蔽词时 `blocked=true`，主题可据此提示并阻止搜索。不接也不影响统计。

```js
fetch('https://你的统计服务域名/api/t/search-check', {
  method: 'POST',
  headers: { 'content-type': 'text/plain' },
  body: JSON.stringify({ q: keyword }),
}).then((r) => r.json()).then((res) => { if (res.blocked) { /* 拦截 */ } });
```

### 后台：流量概览面板

侧边栏「流量概览」，8 个子标签，顶部可切换时间范围（今天 / 昨天 / 近 7 天 / 近 30 天 / 全部 / 自定义）：

| 标签 | 内容 |
| --- | --- |
| 数据概览 | **站点浏览与访客**：今日浏览 / 今日访客 / 累计浏览 / 累计访客、最近 14 天浏览柱状图、文章浏览明细（按浏览 / 访客排序，7 / 30 / 90 天或全部，分页每页 10 条）；**流量引擎**：KPI 11 项（PV / UV / 真人浏览 / 独立 IP / 会话 / 跳出率 / 平均停留 / 平均页数 / 蜘蛛 / AI 爬虫 / 扫描器）、访问趋势（单日按小时、多日按天，带峰值与环比）、24 小时分布、来源渠道占比、真人热门页面 TOP 10、爬虫速览 |
| 搜索词 | 站内搜索词排行（次数、无结果次数、最近搜索），一键标「有价值」或「屏蔽」（个别兜底），可筛选全部 / 无结果 / 有价值；屏蔽词自动识别规则展示（敏感词 / 广告引流 / 垃圾词，扫描历史记录、恢复被隐藏记录、查看兜底屏蔽词）；外站搜索词 TOP 20 |
| 关键词词库 | 发文方向（按「无结果×5 + 搜索次数」加权的 TOP 10 待写选题，附建议标题）、词库表格（下拉即改分类、设为重点、标记已写、忽略、删除、手动添加）、按状态 / 分类筛选 |
| 会话分析 | 会话数 / 跳出率 / 平均停留 / 平均页数；入口页、出口页、页面停留 TOP、地域分布、外链点击与下载事件 |
| 访问明细 | 分页 30 条/页：时间、访客 / IP、页面、来源、地区、设备、停留与滚动、类型（真人 / 蜘蛛 / AI / 扫描器）；导出 CSV（带 BOM、防公式注入） |
| 蜘蛛爬虫 | 蜘蛛 / AI 爬虫 / 扫描器分项计数与爬虫明细 TOP 100 |
| 多站汇总 | 各子站上报的 PV / UV / 真人 / 会话 / 跳出率 / 平均停留 / 蜘蛛汇总 |
| 统计设置 | 采集开关、去重窗口、明细保留天数、IP 存储方式、离线地域解析、屏蔽词自动识别、站点名称、开放接口令牌、Webhook 日报、多站汇总、数据清理（Hexo 接入代码见「博客接入 → 流量统计」标签页） |

### 指标口径

| 指标 | 口径 |
| --- | --- |
| PV 浏览量 | 每次有效访问 +1（含蜘蛛 / AI / 扫描器，另按类型分列） |
| UV 访客 | 当天真人访客去重；蜘蛛、AI 爬虫、扫描器**不计入** UV / IP / 会话 |
| 独立 IP | 真人访客按（脱敏后的）IP 去重 |
| 会话 | 同一访客 30 分钟内连续浏览算同一会话，超过 30 分钟开新会话 |
| 跳出率 | 只浏览了一个页面的会话占比 |
| 平均停留 | 会话停留时长 / 会话数；未上报停留的页面由「下一次访问时间差」补齐（封顶 1800 秒） |
| 平均页数 | 真人浏览 / 会话数 |
| 来源分类 | `direct` 直接访问、`search` 搜索引擎、`ai_search` AI 搜索、`social` 社交平台、`external` 外部链接、`internal` 站内跳转；按域名后缀匹配，防止 `blog.example.com.evil.com` 冒充站内 |

- **切天时区**：默认东八区，可用环境变量 `TRAFFIC_TZ_OFFSET_HOURS` 调整。
- **今日汇总缓存**：后台查询只按需重算当天日汇总——有新访问 / 停留更新时置脏，但最短每 15 秒重算一次（`TRAFFIC_ROLLUP_TTL_MS` 可调），避免访问量大时频繁切 Tab 反复全表扫描当天明细；清空 / 删除数据时立即失效。
- **去重**：同 key 5 分钟内直接采纳旧行；同访客同 URL 在去重窗口（默认 60 秒，可改）内只算 1 次 PV；JS 晚到 120 秒内可接管服务端写入的行并回填停留 / 滚动。
- **蜘蛛识别**：内置 50+ 条 UA 规则，分为搜索引擎蜘蛛（Baiduspider、Googlebot、Bingbot、Sogou、360Spider…）、AI 爬虫（GPTBot、ClaudeBot、PerplexityBot、Bytespider、Google-Extended…）、扫描器（curl、python-requests、无 UA 等）；可在设置里关闭记录爬虫。

### 搜索词与关键词词库

- **屏蔽词自动识别**（默认开启，无需手动维护词表）：搜索时自动按内置规则识别并拦截，分三类：
  1. **敏感词库**（赌博 / 成人 / 违法）：始终生效，按最长命中词匹配；支持去空格 / 分隔符（如「赌 场」）、全角与常见繁体写法（如「賭場」）；
  2. **广告引流**：联系方式（加微信 / 加V / QQ 群等）、营销词（优惠券 / 返利 / 代刷 / 微商 / 网赚等）、推广链接 / 可疑后缀域名、手机号；
  3. **垃圾词**：超长数字（QQ 号 / 手机号 / 订单号）、同字符反复（aaaaa）、纯符号。
- 命中后：
  1. 该次搜索不入库，命中的规则写入**自动识别记录**（后台展示规则与次数）；
  2. 已录入的历史搜索记录同步隐藏；
  3. 已标「有价值」的选题会自动撤销；
  4. 之后搜索含这类词的访客会被拦截（若主题接了 `/api/t/search-check`）。
- 规则版本升级后服务启动时会自动扫描一次历史搜索记录；后台也可手动「扫描历史记录自动拦截」或「恢复被隐藏的历史记录」。可在设置关闭「屏蔽词自动识别」——关闭后广告引流 / 垃圾词不再拦截，敏感词库仍生效。
- 单条搜索词仍可点「屏蔽」加入**兜底屏蔽词**（可选的最小人工补充），在搜索词页「兜底屏蔽词」里逐个移除；`searchCheck` 对应 `reason: 'block'`。
- **正常搜索词**自动进入关键词词库（`source=auto`），累计搜索次数 `hits` 与无结果次数 `zero`；分类按内置关键词规则（民间故事 / 志怪灵异 / 爱情情感 / 历史人物 / 童话儿童 / 幽默搞笑 / 职场社会 / 文化知识 / 未分类）自动判定，可手动改。
- 手动添加词库会校验自动识别规则与兜底屏蔽词；已屏蔽的词不再被记录，也不能加入词库。
- 已被屏蔽的词（自动识别或兜底屏蔽）不会出现在词库列表、统计数与发文方向里，只会隐藏不删库：解除屏蔽后词条与历史次数自动恢复。
- 「发文方向」优先展示待写且「无结果×5 + 搜索次数」靠前的词，并按分类给出 2 条建议标题；无结果的词额外提示「优先创作」。

### 开放接口（令牌鉴权）

后台「统计设置」里可复制 / 重置 API 令牌。调用方式：

```bash
curl -H "X-Traffic-Token: 令牌" "https://你的统计服务域名/api/t/api?action=overview&range=7d"
# 令牌只从请求头读取（X-Traffic-Token / X-Sgt-Token / X-Api-Token），不接受 URL query 或 body，
# 避免令牌进入 nginx 日志、浏览器历史与 Referer
```

| action | 参数 | 返回 |
| --- | --- | --- |
| `ping` | — | 版本、站点名、服务器时间 |
| `overview` | `range` 或 `start`/`end` | 与后台数据概览一致（KPI、趋势、来源、热门页面、爬虫） |
| `daily` | `range` | 日汇总行：`date, pv, uv, humans, spider, ai, scanner, sessions, bounces, dwell, ips` |
| `pages` | `range`, `limit` | 真人热门页面 |
| `sources` | `range` | 来源分类占比 |
| `bots` | `range` | 爬虫统计 |
| `search` | `range`, `sf` | 站内搜索词（不含被屏蔽词）、外站搜索词 |
| `keywords` | `ks`, `kc` | 关键词词库与发文方向 |
| `sessions` | `range` | 会话分析（入口 / 出口 / 停留 / 地域 / 事件） |
| `ingest` | `site, label, date, pv, uv, humans, sessions, bounces, dwell, spider, ai, scanner` | 接收多站汇总上报（中心站用） |

令牌无效返回 `401 {"error":"令牌无效"}`，未知 action 返回 `400`；所有响应 `cache-control: no-store`。

### 每日流量日报（Webhook / 邮箱）

在设置里开启并选择推送方式，格式支持：`email`（用「邮件通知」里保存的邮箱发给自己，不需要额外填地址）/ `json`（自建接口）/ `wecom`（企业微信群机器人）/ `dingtalk`（钉钉群机器人）/ `feishu`（飞书群机器人）/ `serverchan`（Server酱）。

- 每天汇总出**昨日**数据后推送一次；失败每小时重试一次；当天 `pv=0` 不推送。
- `json` 格式字段：`site, label, date, text, pv, uv, humans, sessions, bounces, dwell, spider, ai, scanner`（`text` 是整理好的中文日报文本）。
- 可在设置页点「发送测试推送（昨日日报）」直接验证。

### 多站汇总

- **子站**：设置里填「中心站地址」（如 `https://hub.example.com/api/t/api`）与「中心站 API 令牌」；子站每天汇总出昨日数据后自动 POST 上报（自动补 `?action=ingest`，请求头 `X-Traffic-Token`），失败每小时重试。
- **中心站**：无需额外配置，用 `/api/t/api?action=ingest` 配合请求头 `X-Traffic-Token` 接收；后台「多站汇总」按站点聚合 PV / UV / 真人 / 会话 / 跳出率 / 平均停留 / 蜘蛛 / AI / 扫描。
- 所有站点用同一套程序即可；从 sgtraffic（Z-BlogPHP 版）迁移过来的子站用 `X-Sgt-Token` 头同样兼容。

### IP 隐私与离线地域解析

| `ip_mode` | 入库内容 |
| --- | --- |
| `mask`（默认） | IPv4 末段归零；IPv6 只保留前 48 位 |
| `hash` | `h:` + HMAC-SHA256(ip_salt, IP) 前 20 位 |
| `none` | 不存 IP（空字符串） |
| `full` | 保留完整 IP（只建议在自己完全可信的环境使用） |

- 地域解析使用 **ip2region v4 离线库**（`server/geo/ip2region_v4.xdb`，约 11 MB，已随仓库分发，**不联网**）；返回 `国家|省|市`，入库格式化为「中国 → 省·市」（直辖市去重）、「外国 → 国家·城市」；私网与保留地址不解析。
- 真实 IP 取值：`X-Forwarded-For` 首项（`trust proxy` 1）或 socket 地址。
- 可用环境变量 `TRAFFIC_GEO_XDB` 指定自定义 xdb 路径；`TRAFFIC_TZ_OFFSET_HOURS=8` 调整切天时区。

### 数据表与清理

新增 7 张表，全部 `traffic_` 前缀，**既有表（`page_view` 等）与既有统计逻辑完全不动**：

| 表 | 内容 |
| --- | --- |
| `traffic_log` | 访问明细（每次浏览一行） |
| `traffic_search` | 站内搜索词明细 |
| `traffic_kw` | 关键词词库（分类、状态、hits / zero） |
| `traffic_daily` | 日汇总（永久保留） |
| `traffic_uvday` | 日访客去重表（用于跨天 UV 去重） |
| `traffic_event` | 外链点击 / 文件下载事件 |
| `traffic_peer` | 多站汇总（按站点 + 日期） |

- **保留策略**：默认保留 90 天原始明细（可设 0 永久），每天自动分批清理超期的 `traffic_log / traffic_search / traffic_event`；日汇总永久保留，趋势与历史 KPI 不受清理影响。
- **汇总**：埋点写入后异步触发，另有每 5 分钟定时维护；今日数据实时重算，缺失的历史日期自动补算。
- **清理入口**（设置页）：清空蜘蛛记录 / 清理超保留期明细 / 清空访问明细与日汇总（保留搜索词与词库）/ 彻底清空流量数据（输入 `RESET` 确认；保留屏蔽词与设置）。

### 注意

- 这是给 **Hexo 静态博客**用的：`t.js` 必须在访客浏览器里能访问统计服务（已放行跨域与 `text/plain`，不触发预检），加载失败时静默失败，不影响博客。
- HTTPS 博客请加载 HTTPS 的统计地址，否则脚本会被浏览器按混合内容拦截。
- 静态站没有后端搜索：只有主题使用前端搜索（如 `hexo-generator-searchdb` 本地搜索）且 URL 带搜索参数或命中常见搜索框时才会记录搜索词；更多搜索框可在 `public/assets/js/traffic.js` 顶部的 `SEARCH_INPUT_SEL` 里补充选择器。
- 广告拦截插件可能按路径拦截 `t.js` / `beacon`，介意可自行反向代理改名。
- 数据只写本机 SQLite，不依赖任何第三方统计服务。

## 友链与朋友圈

> 模块版本 1.1.0

两个面板各管一摊：**友链巡检**负责添加和检测友情链接（申请审核、友链墙、申请页、单条检测与自动巡检、对外 JSON），**朋友动态**只负责调用友链博客的网站内容（抓取已通过友链的 RSS 并聚合成朋友动态）。把「写好友链 → 提交 JSON 给朋友圈程序 → 它去抓 RSS」这套流程，收进同一个程序里。

### 四种来源，可以混用

| 来源 | 做法 |
| --- | --- |
| 公开申请 | 博客友链页放个表单，提交后进待审队列，你后台点「通过」才会出现 |
| 后台录入 | 后台「添加友链」直接填，默认就是已通过 |
| 批量导入 | 后台「批量导入友链」弹窗粘贴或上传原来的 `link.yml`，自动去重、可选直接通过审核 |
| 别人给 RSS | 编辑友链时手填 RSS 地址，跳过自动发现 |

申请接口是 `POST /api/e/friend-apply`。**必填字段是 `url`（站点网址）、`name`（站点名称）、`avatar`（头像地址）**，三者缺一不可（头像为空时卡片只能退回首字母占位，所以申请入口强制非空）；`rss` / `desc` / `email` 是选填，留空直接忽略（不落库、不报错），填了才校验格式（RSS 需是 http(s) 地址，邮箱需格式正确）。填域名后自动检索会把对方图标带进头像栏。同一站点不能重复提交，同一 IP 十分钟最多 5 次。

**域名真实性校验（自动检索与提交申请共用同一套规则）**：`GET /api/e/site-info` 和 `POST /api/e/friend-apply` 都会先过 `server/domain-policy.js`：① 必须是 http(s) 完整域名（生产环境拒绝 IP 字面量与 localhost）；② **不接受免费域名**——免费二级域名 / 免费托管与动态域名 / 免费隧道（如 `github.io`、`gitee.io`、`gitlab.io`、`vercel.app`、`netlify.app`、`pages.dev`、`workers.dev`、`blogspot.com`、`wordpress.com`、`wixsite.com`、`eu.org`、`duckdns.org`、`ngrok.io` 等，完整清单见 `server/domain-policy.js`）与免费顶级域（`.tk` / `.ml` / `.ga` / `.cf` / `.gq`）；③ 提交申请时还会真实探测：域名需能解析并拿到首页 HTTP 响应，打不开的站点会被拒绝（`400`，返回 `code` 如 `FREE_DOMAIN` / `DOMAIN_UNRESOLVED` / `DOMAIN_UNREACHABLE` 与对应 `field`）。后台手动添加与 `link.yml` 导入不受此限制，便于管理员自行决定。

**从 link.yml 批量导入**：后台「友链巡检」页点「批量导入友链」打开弹窗，在里面上传 `.yml` 文件或直接粘贴内容，支持 Hexo / Butterfly 主题的 `class_name` + `link_list` 结构、扁平列表（每项直接带 `name` / `link` / `avatar` / `descr` / `group`）以及 JSON，并会读取主流主题的扩展字段 `siteshot`（站点截图）、`type` / `tag`（标签）、`color`（品牌色）。未勾选「直接通过审核」时新站点进入待审核队列；已存在的站点 URL 和文件内重复项自动跳过，不会覆盖原有资料；逐条新增仍用右上角「添加友情链接」。导入接口：`POST /api/admin/friends/import`，请求体 `{ "content": "link.yml 文本", "approve": true }`，返回 `{ total, imported, skipped, failed, errors }`。

**导出**：同一排的「导出 link.yml」按分组导出已通过友链为 Butterfly 兼容的 `link.yml`（`GET /api/admin/friends/export?format=yml`，`format=json` 为同构 JSON），可随时迁回静态主题或做备份。编辑弹窗里可以设置分组、标签、站点截图与品牌色；卡片版式友链墙（`data-layout="card"`）会优先用 `siteshot` 当封面，加载失败自动退回首字渐变。

### 审核与互链检测

后台每条友链后面有「检测」按钮，点一下同时做两件事：

1. **互链检测**：抓对方首页和 `/links` `/friends` `/link` `/friend` `/links.html` `/friends.html`，看有没有出现你的域名。结果显示「已互链 / 未互链 / 未检测」。
2. **找 RSS**：依次试 `/atom.xml`、`/feed`、`/rss.xml`、`/index.xml`、`/feed.xml`、`/atom`、`/rss`（并行，谁先成功用谁），都不行就去首页 HTML 里找 `<link rel="alternate" type="application/rss+xml">`。

持续无法访问的友链会记录首次失联时间，在列表里显示「已失联 N 天」（当天算 1 天，向上取整），恢复后自动清零。

互链检测只是给你参考，**不会自动拒绝**——有的站友链放在独立页面，检测不到很正常，最终靠你判断。

> 互链检测需要先在「站点设置 → 友链设置」里填**站点域名**（博客主域名，例如 `https://www.manimblog.cn`），否则跳过这一步。

### 自动巡检与列表里的检测

「友链巡检」面板把添加与检测合在一页：顶部 6 个统计（待审核 / 待更新 / 已通过 / 无法访问 / 未互链 / 证书临期），列表 9 列（站点 / 状态 / 访问 / 速度 / 互链 / RSS / 证书 / 异常原因 / 操作）；筛选「异常」的口径为 **无法访问 / 未互链 / 证书临期 / RSS 抓取失败**（未检测不算异常）。

- 统一探测（`server/link-probe.js`，巡检 / 单条检测 / 测速共用）：
  - 首页 12 秒超时，网络失败或超时重试 2 次（退避 0.5s / 1.5s）后仍失败才判「无法访问」，并发降到 2 降低被限流误判的概率
  - 只要拿到 HTTP 响应就算「可访问」：403 / 429 / 402 / 503 等如实写在「访问」列（如「HTTP 403（疑似反爬拦截）」），不算异常
  - 跟随 301 / 302 记录 `final_url`，证书与互链都按跳转后的最终地址检查；证书过期会写明「HTTPS 证书已过期」
  - 互链：首页 → 首页里发现的友链入口 → 常见友链路径（`/links/`、`/friends/`、`/link/` 等）兜底
- 「速度」列：首页响应耗时 `speed_ms`（<500ms 绿、<1500ms 橙、更慢红）；工具条「全部测速」与行内「测速」只测首页耗时，不改可达 / 互链 / 证书，结果写 `speed_ms` / `speed_at` / `http_status` / `final_url`
- 单条「检测」：站点可达 + 互链 + 证书 + 抓 RSS 文章（一次到位）
- 列表工具条与「自动巡检」卡里的「立即巡检」：检测全部友链的可达 + 互链 + 证书，并把**新出现**的异常（上次不是 down 现在打不开 / 上次已互链现在找不到本站链接 / 证书首次进入阈值）通过已配置的通知渠道（范围需为「全部」，邮件 / Webhook 等）发一条 `friend.alert` 汇总；持续存在的问题不反复打扰，恢复后只在「同期恢复 N 项」里体现
- 自动巡检：默认每 24 小时（可设 6 / 12 / 24 / 72 / 168 小时），证书阈值默认 14 天（1–60），保存写 `friend_inspect_enabled` / `friend_inspect_hours` / `friend_cert_alert_days`；原独立的「友链巡检」与「友情链接」已合并为现在的「友链巡检」面板（沿用 `#friends` 面板 ID），旧书签 `#friendinspect` 自动跳到 `#friends`
- 接口：`GET /api/admin/friend-inspect`、`PUT /api/admin/friend-inspect/config`、`POST /api/admin/friend-inspect/run`

### 友链页：可以不写 link.yml 了

Hexo 主题的友链页基本都靠 `_data/link.yml` 渲染，问题是每加一个友链就要改文件、重新 `hexo g`、再部署一次。改成从接口取就不用管这些。

**关键设计：不自己写样式，直接复用主题的。** 渲染出来的 DOM 与主题的友链模板逐字对齐（`.flink` / `.flink-group` / `.flink-list` / `.flink-item` / `.flink-item-avatar` …），所以颜色、圆角、hover、暗色模式、响应式断点全部由主题的 `flink.css` 接管，观感和主题自带的友链页完全一致。

#### 接法一：Butterfly 官方主题，一行 front-matter

主题原生支持 `flink_url`。在友链页的 front-matter 里指向本服务：

```yaml
---
title: 友情链接
type: link
flink_url: https://status.你的域名/api/e/link.json
---
```

`/api/e/link.json` 输出的就是 Butterfly `link.yml` 的结构（`[{ class_name, class_desc, link_list: [{ link, name, avatar, descr }] }]`），主题自己渲染，模板一行都不用改。填写了扩展字段时会附带 `siteshot` / `type` / `tag` / `color`（老主题会忽略未知字段）。默认分组的标题与描述在后台「友链设置」里填「默认友链分组标题 / 描述」，对应 `class_name` 与 `class_desc`；接口加 `?random=1` 可随机排序（对应 Butterfly 的 `random: true`）。

> 注意：部分二次开发的主题（例如 mint）把 `flink_url` 改成了**构建期读取站内 JSON**，只认相对路径，远程地址会被忽略并打印一条 warn。遇到这种情况用接法二。

#### 接法二：任意主题，容器一行

```html
<div data-friends data-apply></div>
```

上面那行 `beacon.js` 会自动发现并渲染。参数都写在容器上：

| 参数 | 作用 |
| --- | --- |
| `data-apply` | 头图右侧加「申请友链」按钮 + 页尾渲染申请表单（点按钮滚到表单），成为完整的友链页；和 `data-no-hero` 一起用时按钮退到底部一行 |
| `data-apply-link` | 只加申请按钮，点了打开独立 `/apply` 页，不在页内渲染表单 |
| `data-title="与数百名博主无限进步"` | 顶部头图渐变大标题 |
| `data-kicker="友情链接"` | 顶部头图标题上方的小字 |
| `data-no-hero` | 不渲染顶部头图（标题 / 按钮 / 头像墙），只输出分组列表 |
| `data-no-avatars` | 头图只留标题与按钮，不渲染两排头像走马灯（后台「友链墙分组标准」里也有同一个开关） |
| `data-no-fishing` | 不渲染头图下面的「🎣 钓鱼」随机友链文章区块 |
| `data-limit="60"` | 最多显示几个（不含小黑屋） |
| `data-layout="card"` | 16:9 封面卡版式（默认横条卡） |
| `data-theme-css="/css/layout/flink.css"` | 强制引一份主题样式表 |
| `data-palette="#E6F1FB,#FBEAF0\|#E1F5EE,#E6F1FB"` | 覆盖首字渐变配色 |

> **修改前先看效果**：打开 `https://你的监控域名/friends` 就是友链墙预览页——它内嵌的容器与博客完全一致（`<div data-friends data-apply></div>`），加载同一份 `/e/friends.js` 渲染脚本，实时读取后台当前的头图、分组标准与已通过友链；在后台「友链巡检」点「预览友链墙」也能直接进入，改完设置保存后刷新该页即可。

**顶部头图**（安知鱼风）：每个友链墙默认带一块头图——整块（标题 + 按钮 + 头像走马灯）铺一张风景插画背景图，上面叠深色渐变遮罩，大标题与小字改为白字，按钮是半透明毛玻璃胶囊；下方两排圆形头像无限横向滚动（第二排反向，鼠标悬停暂停，`prefers-reduced-motion` 下静止）。头像取已通过且不在小黑屋里的友链，加载失败自动回退成首字渐变圆；「随机访问」在当前列表里随机挑一个站打开新窗口，头图里的头像只负责展示、不参与随机。整块头图可用 `data-no-hero` 关掉；小字、大标题、两个按钮的文字与图标、「申请友链」锚点、头像走马灯与背景图在后台「友链巡检 → 友链墙分组标准 → 头图」里配置（`hero_kicker` / `hero_title` / `hero_random_text` / `hero_apply_text` / `hero_apply_icon` / `hero_apply_url` / `hero_avatars` / `hero_bg`，文字留空回退默认：`友情链接` / `与数百名博主无限进步` / `随机访问` / `申请友链` / 内置纸飞机 / 开 / 内置默认背景图；`hero_apply_icon` 填 emoji 或 1–4 个字符可替换申请按钮前的图标；`hero_apply_url` 默认 `#bf-apply`，点击平滑滚动到页内申请表单（页面没有内嵌表单时自动打开 `/apply`），也可填 `https://…`、`/路径` 或 `#锚点` 自定义跳转，显式留空则跟随页面——页内有申请表单就滚到表单，否则打开 `/apply`；`hero_bg` 填 `none` 则不用背景图，回到白底渐变标题卡片）。背景图点「修改图片」在弹窗里改：可选本地 JPG / PNG / WebP（浏览器自动压到 1920px 宽再上传，存服务端 `DATA_DIR/uploads/hero-<hash>.<ext>`，最多保留最近 8 张），也可直接填图片链接，或一键恢复内置默认 / 不使用背景图。容器上的 `data-title` / `data-kicker` / `data-no-avatars` 优先级更高，临时覆盖后台配置。

**🎣 钓鱼（随机友链文章）**：头图下面是一行随机推荐——开场白（18 句，全部以「它是 / 看了 / 读 / 发现了…」收尾）直接接统一后缀「来自友链 *某某* 的文章：*标题*」，标题是带下划线的链接。标题右侧的小刷新按钮点一下会转圈并先显示「钓鱼中…」，约 0.65s 后换一篇（开场白也轮换）；同一行最右侧的「全部友链」跳到博客的朋友圈页（相对路径 `/friends/`，跟博客同域部署时无需配置）。数据来自 `/api/e/friends.json` 的 `fishing`（每次请求从朋友圈抓到的 `friend_post` 里随机取 40 篇，排除失联站与空标题）；还没有友链文章数据时不渲染整个区块，`data-no-fishing` 也可手动关掉。

**全自动分组（按近 365 天发文数）**：不再手填分组，容器也不再需要 `data-group` / `data-order`（旧写法会被忽略）。后端用朋友圈抓取的 RSS 文章按 `published_at` 实数近一年发文量，`/api/e/friends.json` 的 `wall` 下发分组标准，渲染器据此自动分组、排序：

| 档位（默认 emoji） | 组标题下的默认副文案 | 默认门槛（近 365 天发文数） |
| --- | --- | --- |
| 第 1 档 🐴 生产队的驴 | 劳模级更新，值得常来 | ≥ 20 篇 |
| 第 2 档 ⚙️ 稳定输出中 | 稳定产出，内容常新 | 10–19 篇 |
| 第 3 档 ⚡ 间歇性发作 | 灵感来了就更一篇 | 5–9 篇 |
| 第 4 档 🧟 诈尸式更新 | 常年潜水，偶尔冒泡 | 1–4 篇 |
| 第 5 档 🧼 已金盆洗手 | 已经封笔，江湖再见 | 0 篇 |
| 第 6 档 🌍 周游列国中 | 暂时取不到 RSS，去向成谜 | 不按发文：站点在线但拿不到 RSS（或 RSS 超过 7 天没抓成功） |
| 第 7 档 👻 小黑屋 | 未满天数留在原组并标「失联 N 天」 | 失联 ≥ 7 天（天数可改 1–90） |

- 门槛、组名、每组 emoji 图标与副文案都在后台「友链巡检 → 友链墙分组标准」里改，第 6 档（周游列国中）和第 7 档（小黑屋）也按同一张表排列，默认就是上表这套阶梯，改完博客刷新即生效，不用重新部署。emoji 留空会回退默认图标，单个图标最多 4 个字符；副文案最多 40 个字，留空则只显示组名不显示副文案。
- 组内按发文数从多到少排，同数按最近发文时间从新到旧，再按中文名（中文拼音顺序，英文站名排在中文之后）。
- **卡片右上角**：可访问的显示测速结果（`<500ms` 绿、`<1500ms` 橙、更慢 红），证明是活链接不是死链；在线但没测过速、还没检测过的不显示角标。
- **失联**：连续失联未满「小黑屋天数」（默认 7 天）留在原组，角标改成 `失联 N 天`、不再显示旧测速值；**超过 7 天**收进页底折叠的「小黑屋（N）」（只列站名与已失联天数，不放链接），不再占正常分组；恢复后下一轮巡检 `down_since` 清零，自动按发文数回原组重排。
- 网格列数完全交给容器宽度（`auto-fill + minmax`），不写死每行几个：手机单列、平板 2 列、宽屏 3～4 列自动排。
- 朋友圈数据限制：发文数取 `friend_post` 里近 365 天的记录，每站最多保留 20 篇（超过 20 篇都落进最高档，不影响分档）；新加友链要等下一轮 RSS 抓取（每 3 小时一轮，后台「朋友动态 → 即时抓取」可立刻抓）后才归到正确档位，抓之前先算「周游列国中」。

#### 怎么替换掉主题原来的友链页

1. 找到主题里渲染友链的模板，通常叫 `link.ejs` / `links.ejs` / `flink.pug` / `flink.ejs`，里面会有一句 `site.data.link` 之类的循环
2. 把那个循环整段删掉，换成 `<div data-friends data-apply></div>`
3. 确认页面已经引了 `beacon.js`（就是全站那一行）

**最省事的改法**：这类模板通常有一个「还没有添加友链」的空分支，直接把它换成容器即可。以 mint 主题为例，`layout/includes/widget/flink.ejs` 里：

```diff
- <p class="flink-empty">还没有添加友链。数据放在 <code>source/_data/link.yml</code>…</p>
+ <div data-friends data-apply></div>
```

这样 `flink.css` 本来就已经被这个页面加载，样式零成本，也不用担心两套列表同时出现。改完把 `_data/link.yml` 清空或删掉，后台管理友链即可。

之后加友链只需要在后台点「添加友链」，或者审核别人的申请，前端刷新就变，不用重新构建部署。

![友链墙效果](docs/preview-friends.png)

> 想保留主题原来的模板自己渲染也可以：数据源换成 `GET /api/e/friends.json`，返回 `{ site, name, links: [{ name, url, avatar, desc }] }`，用 JS 填进去。

### 朋友圈页面

在 Hexo 里建一个独立页面，**只放一个容器**——上面那一行 `beacon.js` 会自动发现它并渲染：

```html
<div data-moments></div>
```

渲染出来是两部分：

- **钓鱼区**：从所有友链文章里随机抽一篇，点「换一篇」先转圈显示「钓鱼中…」再换一篇；行尾「全部友链」跳朋友圈页 `/friends/`
- **卡片墙**：一卡一站，按「谁最近更新」排，每张卡里放该站最新 3 篇

可选参数写在容器上：`data-per="3"`（每站几篇）、`data-limit="30"`（最多几张卡）。

> 老写法 `<div id="fcircle"></div>` 仍然有效；如果你的主题没引 `beacon.js`，也可以单独引 `/e/moments.js`，参数是 `data-target` / `data-per` / `data-limit`。

样式全部带 `bmfc-` 前缀，颜色用 `currentColor` 和半透明灰，**不写死颜色**，所以浅色、深色主题都能自动贴合，也不会污染你的博客样式。

![朋友圈效果](docs/preview-moments.png)

### 友链申请：访客在哪里提交

两种放法，任选其一。

**① 托管页，零改动**（推荐先试这个）

```
https://status.你的域名/apply
```

自带左侧站长卡片与「友链素材」面板（支持一键复制本站信息、逐项复制），右侧申请表支持粘贴友链信息自动识别填充（名称、网址、头像、RSS、简介、邮箱），也可以只在网址栏填站点域名：输入停顿约 0.9 秒、失焦、回车或点「自动检索」都会补全 `https://` 并读取对方首页的标题、简介、图标与 RSS 填入空字段（已手填的内容不覆盖，切换域名时上次自动带出的值会跟着更新或清空；检索结果显示在网址栏下方）。**固定必填项是网址、名称和头像（带红色 `*`），填域名自动检索会带出头像；RSS、简介、邮箱为选填、留空即忽略**；免费域名与打不开的域名在检索和提交时都会被拒绝，校验不通过会定位到对应输入框。页面只保留申请相关的内容，不再列出已收录站点（那是友链墙的活）。站长卡片与素材内容来自后台「友链设置」中的站点名称、站点简介、站点域名、站点头像、站点 RSS、网站封面六个字段；与程序自身的「站点设置」（当前程序站点域名、当前程序站点标题，仅用于状态页标题与程序访问地址）分开填写。

不想碰主题模板的话，在友链页放一个链接跳过去就行。

**更推荐：用 `data-apply` 把表单直接嵌进友链墙页面**（`<div data-friends data-apply></div>`），页面就是「友链墙 + 申请表单」完整一页，头图的「申请友链」按钮滚到页尾表单；`data-friend-apply` 容器也可单独放到主题自己的友链页里（页面引了 `beacon.js` 会自动装配 `/e/apply.js`，没引也可以直接 `<script src="https://你的监控域名/e/apply.js" defer></script>`）。

**② 嵌进友链页**

```html
<div data-friend-apply
     data-title="申请友链"
     data-note="先把我加上，再来提交，我看到会尽快回访"></div>
```

同样不需要额外引脚本。`data-title` 写空字符串表示「我自己的页面已经有标题了，别再画一个」。

![申请页效果](docs/preview-apply.png)

提交之后进的是后台的待审队列，**不会自动通过**，也不会出现在公开的友链列表里。同一个站点重复提交、同一 IP 一小时内超过 3 次都会被挡。

### 只有数据的接口

不想用自带的渲染，可以自己写：

| 接口 | 内容 |
| --- | --- |
| `GET /api/e/friends.json` | 已通过的友链列表（名称、地址、头像、描述，另带 `site_state / speed_ms / down_days / posts_365 / last_post_at / rss_ok` 供前端分组与角标），`wall` 字段是分组标准与头图配置（`tiers[{min,name,emoji,desc}]`、`roam`、`roam_emoji`、`roam_desc`、`hole_emoji`、`hole_days`、`hero_kicker`、`hero_title`、`hero_random_text`、`hero_apply_text`、`hero_apply_icon`、`hero_apply_url`、`hero_avatars`、`hero_bg`），`fishing` 字段是随机取的友链文章（`[{name,title,url,avatar}]`，最多 40 条，供「🎣 钓鱼」区块用） |
| `GET /api/e/link.json` | 同上，但输出 Butterfly `link.yml` 结构，给主题的 `flink_url` 用；`?random=1` 随机排序 |
| `GET /api/admin/friends/export?format=yml` | 导出已通过友链为 `link.yml`（需登录；`format=json` 为 JSON） |
| `GET /api/e/moments.json?per=3&limit=30` | `friends`（卡片数据）+ `posts`（时间流，按时间倒序） |
| `GET /api/e/site-info?url=` | 抓取指定站点的标题、简介、图标与 RSS（申请页自动填表用；公开，CORS，每 IP 每分钟 20 次；先校验域名真实性，拒绝免费域名与无法解析 / 内网地址，失败返回 `{ok:false,error,code}`） |

### 抓取节奏与状态

- 启动 1 分钟后抓第一轮，之后每 3 小时一轮，最多 3 个站点并发，单站 25 秒封顶。
- 找 feed 的方式是**按概率顺序串行试**：`/atom.xml` → `/feed` → `/rss.xml` → …，第一个命中就停，然后再去首页读 `<link rel="alternate">`。不并发是因为一次并发 7 个路径很容易被对方的 CDN 当成扫描，直接 reset，结果就是「明明有 RSS 却报没有」。
- 每站最多留 20 篇；全局上限为 `max(500, 已通过友链数 × 20)`，旧的自动清掉（保证每个站都留得下 20 篇，友链墙的近一年发文数不会被全局裁剪低估）。
- 后台状态栏含义：

| 状态 | 含义 | 要不要管 |
| --- | --- | --- |
| 正常 | 抓到了 | 不用 |
| 无 RSS | 站点能打开，但确实没提供 feed | 不用管，标灰 |
| 抓取失败 | 超时、连不上、证书错误等 | 鼠标悬停能看原因，多半是对方挂了或被 Cloudflare 挡了，下一轮会自动重试 |

「无 RSS」和「抓取失败」是分开判断的：只要探测过程中拿到过任何一个 HTTP 响应，就算站点是活的，归为「无 RSS」；全都是连接层失败，才算「抓取失败」。这样网络抖动不会把你的友链标成「没有 RSS」。

## 配置项

`.env` 变量（改完 `systemctl restart beacon-monitor` 生效）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 随机生成 | 后台密码，**必改**；改后旧会话立即失效 |
| `PORT` | `8081` | 内部监听端口（install.sh 自动挑空闲的） |
| `HOST` | `127.0.0.1`（绑域名后） | 监听地址；`0.0.0.0` = 所有网卡，`127.0.0.1` = 只让本机 nginx 反代访问 |
| `DATA_DIR` | `<安装目录>/data` | SQLite 数据库与备份目录 |
| `INSTALL_DIR` | `/opt/beacon-monitor` | 安装目录（后台展示更新命令、`update.sh` 定位用） |
| `SERVICE_NAME` | `beacon-monitor` | systemd 服务名（`update.sh` 读取；装多套时区分） |
| `AUTO_DISCOVER` | `1` | 自动发现开关 |
| `DISCOVER_INTERVAL_MIN` | `10` | 自动扫描间隔（分钟） |
| `DISCOVER_GROUP` | `自动发现` | 自动收录的分组名 |
| `DISCOVER_PORTS` | 内置常见端口 | 自定义探测端口，逗号分隔；留空用 `ss` 扫全部监听端口 |
| `NGINX_HOST_DIR` | 自动探测 | nginx 站点配置目录（install.sh 会写入探测结果；证书巡检也用它发现服务器上的 HTTPS 站点） |
| `PUBLIC_HOST` | 空 | 统计程序对外访问域名；后台请求的 Host 不是域名（如用 IP 访问）、且站点没有 `www.<根域>` 证书时，用它作为主域名兜底 |
| `HOST_GATEWAY` | `127.0.0.1` | 探测本机端口时访问的地址，一般不用改 |
| `BLOG_ROOT` | 从 nginx 自动识别 | 博客静态站根目录；IndexNow 校验文件 `<Key>.txt` 自动写入这里。默认按站点域名在本机 nginx 配置里找 `root`，识别不到时手动指定（如 `/www/wwwroot/htdocs`） |
| `TRUST_PROXY` | `auto` | 是否信任 `X-Forwarded-For`：`auto` 只信来自本机反代/内网的请求 |
| `ALLOW_PRIVATE_FETCH` | 空 | 允许访问内网 / 保留地址（内网互推场景才开） |
| `SITE_TITLE` | `站点服务状态` | 状态页标题（后台也能改，改后以数据库为准） |
| `SITE_DESCRIPTION` | `实时监控站点与各项服务的可用性` | 副标题 |
| `FOOTER_TEXT` | 空 | 页脚一句话 |
| `WEBHOOK_URL` | 空 | 异常通知地址（旧配置，启动时自动迁移为一条通知渠道） |
| `GITHUB_REPO` | `hexoblog-web-site/beacon-monitor` | 版本检测用的仓库，fork 了必须改 |
| `GITHUB_TOKEN` | 空 | 可选，GitHub 接口限流时填（只读权限即可） |
| `TZ` | `Asia/Shanghai` | 时区（流量 / 点赞切天默认跟随它） |
| `SITE_URL` | 空 | 你的博客地址，用于友链互链检测（后台「友链设置 → 站点域名」也能填，优先级更高） |
| `TRAFFIC_TZ` | 跟随 `TZ` | 流量统计切天时区（IANA 时区名） |
| `TRAFFIC_TZ_OFFSET_HOURS` | 空 | 兼容旧配置：显式设置后按固定 UTC 偏移小时数切天 |
| `TRAFFIC_ROLLUP_TTL_MS` | `15000` | 今天日汇总的缓存时间（毫秒）；有新访问时置脏，最短按此间隔重算 |
| `ACME_HOME` | 自动探测 | acme.sh 目录（`install.sh` 在 `[1/6]` 会检查并按需安装；后台一键续签也读它） |
| `BT_PANEL_DIR` | `/www/server/panel` | 证书一键续签用的宝塔面板目录 |

监控项字段（后台可编辑）：

| 字段 | 说明 |
| --- | --- |
| 名称 / 分组 | 展示用；分组决定状态页分节 |
| 地址 | 支持 `http(s)://host:port/path`，内网地址也可以 |
| 检测间隔 | 15–86400 秒；默认 60，自动发现 120 |
| 超时 | 默认 10000 ms，超过判定失败 |
| 预期状态码 | `200-399` 区间 / `2xx` 通配 / `200,301` 列表 |
| 关键字 | 页面必须包含该文本，防止「502 伪装成 200」 |
| 慢响应阈值 | 默认 5000 ms，超过显示黄色「响应较慢」，不算故障 |
| 启用 | 关闭后不检测，也不出现在公开状态页 |

## 通知

后台「邮件通知」里直接填一个收件邮箱并保存即可：站点异常、恢复、证书到期、计划维护和每日流量日报都会通过 SMTP 发给你自己。界面只保留邮箱设置；服务端仍兼容 Telegram / 通用 Webhook / Bark / 企业微信 / 飞书 / 钉钉渠道（旧配置或通过接口添加的渠道会继续生效），旧版只填一个 `WEBHOOK_URL` 也会在启动时自动迁移成一条渠道。

| 类型 | 需要的配置 |
| --- | --- |
| 邮箱（SMTP） | SMTP 服务器、端口与加密方式、邮箱账号、授权码/密码、收件人（自己）；可选发件人（默认同账号） |
| Telegram（仅接口/旧配置） | Bot Token（@BotFather）+ Chat ID（群组填 `-100…`，频道填 `@name`） |
| 通用 Webhook（仅接口/旧配置） | URL；可选自定义 header、`secret`（会加 `X-Beacon-Signature` HMAC 头）、`template` |
| Bark（仅接口/旧配置） | `https://api.day.app/你的key` |
| 企业微信机器人（仅接口/旧配置） | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx` |
| 飞书机器人（仅接口/旧配置） | `https://open.feishu.cn/open-apis/bot/v2/hook/xxx` |
| 钉钉机器人（仅接口/旧配置） | `https://oapi.dingtalk.com/robot/send?access_token=xxx` |

邮箱（SMTP）自己发给自己，常用配置：

| 邮箱 | SMTP 服务器 | 端口 / 加密 | 密码填什么 |
| --- | --- | --- | --- |
| QQ 邮箱 | `smtp.qq.com` | 465 SSL/TLS | 设置 → 账户 → 生成「授权码」 |
| 163 邮箱 | `smtp.163.com` | 465 SSL/TLS | 开启 SMTP 后得到的授权码 |
| Gmail | `smtp.gmail.com` | 465 SSL/TLS 或 587 STARTTLS | 应用专用密码（需开两步验证） |
| 阿里企业邮 | `smtp.qiye.aliyun.com` | 465 SSL/TLS | 邮箱登录密码 |

收件人可以填多个（逗号分隔）；发件人留空时默认与邮箱账号相同。保存后点「发送测试邮件」确认能收到；再次修改时授权码留空表示沿用已保存的值，后台对其脱敏显示、不会回显。每日流量日报也可以选「邮箱」直接发到已启用的邮箱渠道；后续的报告类通知同样复用这套 SMTP 配置。

发送策略：

- **状态翻转**时发一次（恢复也发，带中断时长）
- 持续故障按「持续故障重复提醒」间隔再提醒（默认 30 分钟，设 0 关闭）
- 每个渠道有**静默期**（默认 300 秒），同监控同类事件不会刷屏
- 失败自动重试 2 次（4xx 与 SMTP 认证失败不重试，429 按 `retry_after` 退避），全部结果写进「通知记录」

通用 Webhook 收到的 JSON：

```json
{
  "event": "monitor.down",
  "level": "down",
  "title": "🔴 博客首页 访问异常",
  "body": "站点：博客首页\n地址：https://...\n原因：状态码 502 不符合预期",
  "monitor": { "id": 1, "name": "博客首页", "url": "https://...", "group": "站点" },
  "result": { "ok": false, "statusCode": 502, "latency": 3821, "error": "..." },
  "ts": 1763424151000
}
```

## 计划维护

后台「计划维护」可建窗口，维护期内：

- **照常检测**（窗口结束时若仍是坏的，能立刻发现并告警）
- **不发告警**，也不发恢复通知，避免维护噪音
- 检测结果打 `in_maint` 标记，**不计入 24h/7d/30d 可用率**
- 维护开始与结束各发一次通知（窗口关闭 `notify` 后不发）
- **状态页照常展示真实状态**（正常 / 较慢 / 异常 / 待检测，心跳也按真实结果着色），维护只作叠加标记：顶部一条浅蓝横幅、受影响卡片的「🔧 维护中 · 标题 · 结束时间」小标；`/api/badge.svg`、`/api/summary.json` 与 `/api/status` 同样按真实状态输出，`summary.maintenance` 仅表示处于维护窗口内的监控项数量

支持三种范围（全站 / 分组 / 单监控）与四种节奏（一次性 / 每天 / 每周 / 每月）。周期窗口按后台配置的时区展开（默认 `Asia/Shanghai`），不依赖服务器 TZ。

```json
// GET /api/e/maintenance.json —— 博客可以据此挂维护横幅
{
  "active": [{ "title": "服务器迁移", "scope": "group", "group_name": "站点",
               "startsAt": 1763424000000, "endsAt": 1763431200000, "monitorIds": [1, 2, 5] }],
  "upcoming": [],
  "updatedAt": 1763424300000
}
```

## 证书到期

对每个 https 监控按**域名去重**查证书（同时巡检本机 nginx 里启用了 HTTPS 的站点域名，例如统计程序自身的 `beacon.example.com` 和其他静态站），剩余天数跨过阈值（默认 `30,14,7,3,1` 天）时提醒一次：

- 同时跨过多档只报**最紧急的那一条**，其余阈值直接标记，不会补发一串
- 续期后到期时间变晚 → 标记自动清空，重新按新证书提醒
- 剩余 ≤3 天或已过期升级为「故障」级别；后台「证书」卡片可看全部域名并可「立即检查」
- 后台证书列表支持「一键续签」：不自己实现 ACME，而是调用服务器上已有的续签程序——优先 `acme.sh --renew -d <域名> --force`（自动探测 `~/.acme.sh`、`/root/.acme.sh`，可用 `ACME_HOME` 指定），其次宝塔面板 `class/acme_v2.py --renew_v2=1`（自动探测 `/www/server/panel`，可用 `BT_PANEL_DIR` 指定）；证书安装与 nginx reload 由这些程序自身完成，续签后立即刷新页面上的到期时间
- 续签确认、执行进度和结果都在页面弹窗里展示，不再使用浏览器原生对话框；失败时会给出可读原因（例如证书里包含未解析的备用域名，会提示先加 A 记录或从证书中移除该域名）并可展开续签程序原始输出
- 一键续签只对「启用中的 HTTPS 监控域名 / 本机 nginx 的 HTTPS 站点域名」且「本机 acme.sh / 宝塔面板实际管理」的证书生效；acme.sh 证书里登记的备用域名（`Le_Alt`，例如 `twikoo.manimblog.cn` 与 `www.manimblog.cn` 共用一张证书）也可直接续签，实际执行的是主域名的 `--renew`；证书由本机 `certbot` 管理时会明确提示（可到服务器执行 `certbot renew` 或改用 acme.sh），第三方域名或本机未安装 acme.sh / 宝塔面板时也会给出原因与处理建议
- 证书结构分析（后台证书页顶部）：巡检时记录每张证书的指纹（`cert_state.fingerprint`），并按根域（如 `manimblog.cn`）把域名分为「主域名 / 同主域项目 / 其他站点」：
  - 主域名优先取 `www.<根域>`（如 `www.manimblog.cn`），在页面顶部以「主域名」卡片展示，**只有这里有一键续签入口**
  - **同主域项目**（如 `twikoo.manimblog.cn`、`beacon.manimblog.cn`）统一到主域名同一张证书（SAN）：以主域名证书指纹为准判断是否已全部覆盖，已统一时只做统计展示、卡片不显示续签按钮，并展示「证书已统一 · 主域名续签即全部生效」与证书覆盖的域名列表；若仍有项目未纳入主证书，则给出专业提示「建议统一成一张证书」、列出未覆盖域名并附 `acme.sh --issue -d ...` 合并示例
  - **其他站点**（检测到服务器上其他根域的网站/项目，如 `www.hexoblog.cn`）：各自维护证书，卡片显示站点来源（nginx 配置文件路径 / 关联监控）、「重新检测」与「忽略」按钮；能续签的保留「一键续签」，不能续签的给出原因与「怎么处理」（例如证书由本机 certbot 管理时提示到服务器执行 `certbot renew`，或改用 acme.sh 签发）
  - 读不到证书时，巡检会记录 DNS 解析结果与失败原因（未解析 / 解析到的 IP 与握手失败），帮助判断是 DNS 未指向本机、经过 CDN 还是站点未启用 HTTPS；不需要巡检的站点可点「忽略」，之后巡检会跳过该站点、不再提醒，也不参与证书结构判断，页面底部「已忽略的站点」可随时点「恢复检测」（忽略名单存于 `settings.cert_ignored_hosts`，仅允许忽略没有启用中监控项的域名）
  - 概览环、顶部主域名卡片都固定展示主域名证书（不再被其他更早到期的域名顶掉）
  - 主域名顶部卡片自带状态环、剩余天数、到期时间、证书类型、覆盖域名与一键续签；其余项目以环形进度卡展示（剩余天数、状态、到期时间、签发机构、关联监控、上次巡检）

## 内容自动化（收录提交、运营周报）

后台侧边栏「内容运营」下是两个各管一摊的独立页面——**收录提交**、**运营周报**，互不依赖，全部零侵入，不需要改 Hexo 主题或加部署钩子（友链巡检已并入侧边栏「友链巡检」面板，见「自动巡检与列表里的检测」）：

### 1. 收录提交：新文章自动推给搜索引擎

- 定时（默认每 6 小时，可设 1–24 小时）读取站点 `sitemap.xml`（支持 `sitemapindex` 展开、CDATA 与实体转义，默认只收集与站点同 host 的 URL），与本地 `index_url` 表比对发现新文章
- **第一次扫描**到的存量文章记为「基线」（`baseline=1`），不提交，避免开通当天把历史文章全部推一遍；之后新出现的 URL 才会推送
- 推送引擎：
  - **百度普通收录**：在百度搜索资源平台 → 普通收录 → API 提交拿到 token 填到后台；按 50 条一批调用 `http://data.zz.baidu.com/urls?site=<站点>&token=<token>`
  - **IndexNow**（Bing / Yandex 等）：填 8–128 位字母数字 Key，`<Key>.txt`（内容就是 Key）需放在站点根目录，请求带 `keyLocation` 指向 `https://<站点>/<Key>.txt`。同机部署时无需手工放置：保存 Key 或点「自动生成并保存」会按站点域从本机 nginx 静态站配置识别 `root`，自动写入 / 同步 `<Key>.txt`（换 Key 自动删旧文件、清空 Key 一并移除）；识别不到时可在 `.env` 用 `BLOG_ROOT` 直接指定站点根目录
- 每条 URL 的百度 / IndexNow 提交状态、失败原因都落库，可看列表并「重试待提交 / 失败项」；只配置一个引擎也能用
- 站点地址直接取「友链设置 → 站点域名」（不再在收录页单独填写），未填写时回退到第一个启用中的 HTTPS 监控；sitemap 可选填，留空默认 `站点域名/sitemap.xml`
- 记录按站点归属（`index_url.site`）：切换站点后，列表、统计、待提交推送与运营周报只针对当前站点，旧站点记录保留不删也不串台；新站点第一次扫描同样记为基线不提交
- 接口：`GET /api/admin/index`、`PUT /api/admin/index/config`、`POST /api/admin/index/scan`、`POST /api/admin/index/submit`
- 说明：收录提交只能加快搜索引擎发现，不保证收录结果；扫描与推送失败都会给出可读原因（例如 sitemap 404、百度 token 失效 `401`、IndexNow Key 校验失败 `403`）

### 2. 运营周报：每周一封

- 统计上一个完整自然周（昨天往前 7 天，不含今天）并与再往前 7 天对比，按 `maint_timezone`（默认 `Asia/Shanghai`）切日
- 内容：流量（PV / UV / 真人浏览及环比、会话、平均停留、跳出率、蜘蛛/AI）、热门文章 Top 5、点赞互动（赞/收藏/有用/没用）、sitemap 中本周零访问页面、收录提交情况、友链异常与证书临期；后台「运营周报」页以卡片板块预览这些内容（流量概览、热门文章、点赞互动、零访问页面、收录提交、友链与证书，底部可展开实际发送的纯文本版本）
- 默认每周一 09:00 之后自动发送一次（同一周只自动发一次；`report_auto` / `report_weekday` / `report_hour` 可调）；也可在后台「立即发送周报」连续手动发送
- 发送走通知渠道（`report.weekly` 事件，范围选「全部」的渠道都收到）；没有可用渠道或通知总开关关闭时给出明确错误
- 接口：`GET /api/admin/report`（含本期预览文本与结构化数据）、`PUT /api/admin/report/config`、`POST /api/admin/report/send`

## 从 Glue 迁移

Glue 是之前那套 PHP 点赞服务（Nginx + PHP-FPM + MySQL）。Beacon 可以把它的点赞明细搬过来：不是只搬总数，而是「一人一篇一条」，所以去重语义、时间分布都保留。

已经装好 Beacon、只想补数据时，先从 Glue 的 MySQL 导出两个 TSV（三列都用 base64，避开标题里的制表符 / 换行）：

```
likes.tsv   B64(page_key)  B64(visitor_hash)  unix_ts
pages.tsv   B64(page_key)  B64(title)         updated_at_ms
```

放进比如 `/opt/beacon-monitor/data/glue-migrate/`，然后：

```bash
cd /opt/beacon-monitor
node tools/import-glue.js data/glue-migrate --dry-run   # 只数不写，先看有多少条
node tools/import-glue.js data/glue-migrate             # 正式导入（幂等，可重复跑）
```

导入幂等：重复跑不会翻倍，已存在的 `(path, action, visitor)` 会跳过。

> ⚠️ 不要把 Beacon 的文件直接覆盖到 Glue 的 PHP 目录上——运行时不同（PHP-FPM vs Node），覆盖后站点会直接白屏，想回滚都点不到后台。请让两者在不同的站点 / 端口上并存，迁移完再切换博客里的脚本地址。

## 升级与运维

```bash
cd /opt/beacon-monitor

# 状态与日志
systemctl status beacon-monitor
journalctl -u beacon-monitor -f            # 能看到 [discover] 扫描记录
journalctl -u beacon-monitor -n 100 --no-pager

# 重启（改完 .env 后）
systemctl restart beacon-monitor

# 升级：拉最新代码 → npm ci → 在线备份数据库 → 重启 → /healthz 检查，失败自动回滚
bash update.sh

# 手动在线备份数据库（保留最近 10 份在 backups/）
sqlite3 data/beacon-monitor.db ".backup 'backups/beacon-monitor-$(date +%Y%m%d-%H%M%S).db'"

# 卸载（保留安装目录与数据）
bash install.sh --uninstall

# 卸载并删除安装目录（含 data/ 与 backups/，不可恢复）
bash install.sh --uninstall --purge-data --yes
```

- 数据只在 `<安装目录>/data/beacon-monitor.db`；历史默认保留 90 天，每 6 小时清理
- 健康检查 `GET /healthz`；systemd 配了 `Restart=always`，进程挂了 3 秒后自动拉起
- `install.sh` 与 `update.sh` 备份数据库都用 SQLite 在线备份（`sqlite3 .backup`，没有 sqlite3 时用 better-sqlite3 的 `backup()`），备份在 `<安装目录>/backups/`，数据库保留 10 份、nginx 配置备份保留 5 份、非 git 升级的代码备份保留 3 份
- `data/`、`backups/`、`certs/<域名>/` 权限均为 700，`.env` 为 600，本机其它用户读不到数据与私钥
- 迁移服务器：把整个安装目录（含 `data/`、`.env`）拷过去，重新执行 `bash install.sh` 刷新 systemd 路径即可

## 自动更新与升级

仓库发新版本后，服务器上的实例不会自己拉镜像（没有 Docker），而是用 `update.sh` 一条命令升级，**不用重新安装、不用重新配置，`data/` 数据库与 `.env` 原样保留**。

```bash
cd /opt/beacon-monitor && bash update.sh
```

脚本会：在线备份数据库 → 拉最新源码（git 仓库 `fetch` + `reset --hard origin/main`，失败回退源码包 + 镜像；非 git 安装先打包当前代码到 `backups/code-*.tar.gz` 再下载源码包覆盖）→ `npm ci --omit=dev` → `systemctl restart` → 等 `/healthz` 通过 → 打印版本变化：

```
升级完成：1.1.0 → 1.2.0（耗时 18s）
  状态页  http://127.0.0.1:8081/
  日志    journalctl -u beacon-monitor -f
```

健康检查不通过时会打印最近日志，并自动回滚：git 安装 `git reset --hard` 回滚到升级前的提交；非 git 安装从 `backups/code-*.tar.gz` 解回升级前代码，然后重装依赖、重启。

> 装多套 / 自定义目录或服务名：`bash update.sh --dir /opt/beacon-test --service-name beacon-test`；跳过备份：`--no-backup`。

### 后台会告诉你有没有新版本

后台右上角的版本小胶囊（`v1.1.0`）点一下就是「检查更新」，进后台时也会自动查一次：

- 灰绿点 = 已是最新
- 橙点 + 横幅 = 有新版本，横幅里直接给了可复制的更新命令和 Release 说明链接
- 检查走 GitHub Releases API，失败自动换 GitHub Contents API → jsDelivr → raw，结果缓存 30 分钟，不会每次都打接口

![更新提示](docs/preview-update-manual.png)

### 维护者：怎么发一个版本

版本号只认 `package.json` 的 `version`，所以发版就三步：

```bash
npm version patch --no-git-tag-version   # 1.1.0 → 1.1.1（或 minor / major）
git commit -am "chore: release v1.1.1"
git tag v1.1.1 && git push && git push --tags
```

再去 GitHub 用这个 tag 建一个 Release（写变更说明），后台横幅就能显示出「查看更新内容」；用户端执行 `bash update.sh` 即升级到新版本。

## 常见问题

**自动发现没找到东西？**
先点后台「扫描本机服务」。看后台「自动发现」卡片里的网关地址与 nginx 目录：`ss -ltnp` 需要 root（systemd 服务默认就是 root）；服务端口要在 `DISCOVER_PORTS` 里或能被 `ss` 扫到；nginx 站点目录不在默认位置时在 `.env` 设 `NGINX_HOST_DIR=/path/to/vhost` 再 `systemctl restart beacon-monitor`。
只监听 `127.0.0.1` 的服务（宝塔 / 1Panel 的默认做法）通过 nginx 反代域名收录：解析 `proxy_pass http://127.0.0.1:端口` 并验证公网 `https://域名/` 可访问。改了自动发现的逻辑可以本地跑 `npm test`（`node:test`，不需要 Docker、不需要 root）。

**域名填了但没签发证书？**
脚本第 4 步会等 A 记录指向本机公网 IP（最长 180 秒）；没等到就跳过 nginx / 证书。确认解析生效、且云控制台安全组放行 TCP 80 和 443 后，重跑 `bash /opt/beacon-monitor/install.sh` 即可补齐（会沿用已有密码和域名）。如果域名在 Cloudflare 开了小黄云代理，用 `--no-cert` 只配 HTTP 反代，再在 Cloudflare 控制台用 Flexible / Full 处理 TLS；或者先在源站签好证书（改成 DNS-01 验证）再切回 Full (strict)。

**状态页时间差 8 小时？**
改 `.env` 的 `TZ=Asia/Shanghai`，然后 `systemctl restart beacon-monitor`。数据库存时间戳，改时区不丢数据；流量 / 点赞切天默认跟随 `TZ`。

**一直「连接失败」？**
看后台「立即检测」的具体错误：DNS 失败 → 服务器出网或解析问题；403/429 → 目标站 CC 防护拦了服务器 IP；证书错误 → 源站证书链不完整（本项目不校验证书，能连上仍记为正常，但浏览器会报警）。

**会不会把博客打挂？**
每个监控项 60–120 秒一次纯 HTTP 请求，不加载 JS/CSS/图片。两个监控项一天约 2880 次，量级很小。保守可调到 300 秒。

**能监控 API 或内网端口吗？**
能，URL 直接写 `http://127.0.0.1:3000/api/health` 或内网 IP。

**公开状态页会泄露什么？**
监控项名称、URL、延迟、可用率、证书天数。不想公开的关掉「启用」（同时也不再检测）。后台在 `/admin`，未登录看不到任何配置。

**升级会不会把配置冲掉？**
不会。`update.sh` 只替换代码与 `node_modules`，`data/`（数据库）和 `.env`（密码、端口、站点信息）原样保留；升级前还会在线备份一份数据库到 `backups/`。

**支持邮件 / Telegram？**
后台「邮件通知」直接设置邮箱（SMTP，自己发给自己）；接口层仍兼容 Telegram（Bot Token + Chat ID）、通用 Webhook、Bark、企业微信机器人、飞书机器人、钉钉机器人，详见「通知」一节。

## 本地开发

```bash
npm install
ADMIN_PASSWORD=dev PORT=8080 HOST_GATEWAY=127.0.0.1 npm start
```

- 零构建：前端是 `public/` 下的原生 HTML/CSS/JS，改完刷新即可
- 数据库默认落在 `./data/`（`DATA_DIR` 可改）
- `npm run dev` 用 `node --watch` 自动重启
- 测试：`npm test`（`node:test`，覆盖自动发现、反代解析、流量统计、通知、SSRF 防护等）
- 冒烟：`npm run smoke`（临时实例跑 44 项 HTTP 冒烟：页面/脚本/公开接口/后台鉴权/CRUD/备份/设置/CSRF 拦截）

```
beacon-monitor/
├── server/
│   ├── index.js      # HTTP 服务、REST 接口、Cookie 鉴权
│   ├── db.js         # SQLite 表结构、查询、轻量迁移
│   ├── checker.js    # HTTP 检测 / 证书剩余天数 / 状态判定
│   ├── scheduler.js  # 调度、并发控制、状态翻转通知
│   ├── discovery.js  # 自动发现（nginx 站点 + ss 监听端口探测，HTTP 验证）
│   ├── discovery-plan.js # 自动发现纯逻辑：ss 端口解析 / 候选合并去重（有单测）
│   ├── reverse-proxy.js # 读取本机 nginx 配置，识别反代域名与静态站（有单测）
│   ├── updater.js    # 新版本检测（Releases → Contents API → jsDelivr → raw）
│   ├── engage.js     # 点赞与互动计数（计数、点赞、去重）
│   ├── traffic.js    # 流量统计引擎（采集、搜索词、词库、汇总、日报、开放接口）
│   ├── date-range.js # 日期区间解析与严格日期校验（流量 / 互动统计共用）
│   ├── geo.js        # ip2region 离线地域库查询
│   ├── geo/ip2region_v4.xdb # 离线地域库（约 11 MB）
│   └── version.js    # 版本号 / 仓库 / 名称
├── public/
│   ├── index.html    # 公开状态页
│   ├── admin.html    # 管理后台
│   ├── apply.html    # 友链申请页
│   └── assets/       # 静态资源（style 样式 / js 脚本 / images 图片）
│       ├── style/    # app.css（状态页）/ admin.css + traffic-admin.css（后台）
│       ├── js/       # app.js（状态页）/ admin.js、admin-shared.js、content-admin.js、traffic-admin.js（后台）
│       │             # beacon.js（纯调度入口）、status-widget.js（状态灯渲染器）、engage.js、friends.js、moments.js、apply.js、traffic.js（嵌入脚本）
│       └── images/   # friend-bg.webp 等
├── docs/             # 截图
├── install.sh        # 一键安装（宝塔风格向导：Node + systemd + nginx + HTTPS）
├── update.sh         # 一条命令升级（拉代码 + 装依赖 + 备份数据库 + 重启）
└── tools/import-glue.js # Glue 点赞明细导入
```

### 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 状态页聚合数据（公开，CORS） |
| GET | `/api/summary.json?monitor=` | 状态展示契约：`level / text / tooltip / href / refreshInterval` + 旧字段（公开，CORS，30s 缓存） |
| GET | `/beacon.js` | **统一接入脚本（只做调度）**：按页面元素自动装配状态灯 `/status-widget.js`、点赞 / 流量 / 友链 / 朋友圈（公开，CORS；别名 `/status.js`、`/s.js`、`/api/status.js`、`/b.js`、`/api/beacon.js`） |
| GET | `/status-widget.js` | **状态灯渲染器**：请求 `/api/summary.json` 渲染状态圆点与文案，可单独引入，默认由 `/beacon.js` 按需加载（公开，CORS，60s 缓存） |
| GET | `/dot.svg?monitor=&text=&color=` | 圆点 + 文字 SVG，零 JS（公开，CORS，30s 缓存） |
| GET | `/api/badge.svg?label=&monitor=` | 盾牌徽章 SVG（公开，CORS，60s 缓存） |
| GET | `/api/monitors/:id/history?range=24h\|7d\|30d` | 响应时间曲线（公开，CORS） |
| GET | `/e.js` | 互动 / 友链 / 朋友圈模块加载器（公开，CORS；旧入口，统一入口见 `/beacon.js`） |
| GET | `/apply` | 独立的友链申请页，只有申请表单（填域名自动检索站点信息并填表） |
| GET | `/friends` | 友链墙预览页：内嵌与博客一致的 `<div data-friends data-apply>`，加载 `/e/friends.js`，读取后台当前设置与已通过友链（`no-store` 的实时数据，页面本身 `no-cache`），方便改完设置直接看效果 |
| POST | `/api/e/collect` | 上报一次浏览（公开，CORS，静默返回 204） |
| POST | `/api/e/act` | 点赞 / 收藏 / 有用 / 没用，再点即撤销 |
| GET | `/api/e/counts?keys=&keys=&vid=` | 批量读数字（公开，CORS，20s 缓存） |
| GET | `/api/e/count.svg?p=&a=&label=` | 单个数字 SVG，零 JS |
| POST | `/api/e/friend-apply` | 提交友链申请（公开，CORS；必填 `url` / `name` / `avatar`，其余选填留空忽略；先校验域名真实性并拒绝免费域名，再落待审队列） |
| GET | `/api/e/friends.json` | 已通过的友链（公开，CORS） |
| GET | `/api/e/link.json` | 友链的 Butterfly `link.yml` 结构（公开，CORS） |
| GET | `/api/e/moments.json?per=&limit=` | 友圈卡片 + 时间流（公开，CORS） |
| GET | `/api/e/site-info?url=` | 识别站点标题、简介、头像图标与 RSS（公开，CORS，限流 20 次/分钟；先校验域名真实性，拒绝免费域名） |
| GET | `/e/moments.js` | 朋友圈渲染模块（通常由 `e.js` 按需加载，公开，CORS） |
| GET | `/e/apply.js` | 友链申请表单模块（通常由 `e.js` 按需加载，公开，CORS） |
| GET | `/e/friends.js` | 友链墙渲染模块，可替代主题的 link.yml（通常由 `e.js` 按需加载） |
| GET/POST | `/api/admin/friends` | 友链列表 / 手动新增（需登录） |
| POST | `/api/admin/friends/import` | 从 link.yml 批量导入，自动去重，可设 `approve` 直接通过审核（需登录） |
| PUT/DELETE | `/api/admin/friends/:id` | 修改 / 删除（连带删文章） |
| POST | `/api/admin/friends/:id/review` | 审核通过 / 拒绝 |
| POST | `/api/admin/friends/:id/check` | 互链检测 + 自动发现 RSS（同时记录首页耗时与 HTTP 状态） |
| GET/PUT | `/api/admin/friends/wall` | 友链墙分组标准（门槛 / 组名 / emoji / 各组副文案 / 第 6 档周游列国中 / 第 7 档小黑屋图标 `hole_emoji` 与天数 `hole_days`）与头图配置（小字 `hero_kicker` ≤16 字、大标题 `hero_title` ≤30 字、「随机访问」按钮文字 `hero_random_text` ≤10 字、「申请友链」按钮文字 `hero_apply_text` ≤10 字、申请按钮图标 `hero_apply_icon`（≤4 个字符，留空用内置纸飞机）、申请锚点 `hero_apply_url`（默认 `#bf-apply` 滚动到页内申请表单，支持 http(s) / `/路径` / `#锚点`，留空跟随页面）、头像走马灯开关 `hero_avatars`、背景图 `hero_bg`），GET 带默认，PUT 校验后保存到 `settings.friend_wall_config` 并经 `/api/e/friends.json` 的 `wall` 下发 |
| POST | `/api/admin/friends/wall/hero-bg` | 上传头图背景图（需登录；请求体为 `image/jpeg` / `image/png` / `image/webp` 原始二进制，≤8MB，校验文件头），存到 `DATA_DIR/uploads/hero-<内容哈希>.<ext>`，返回 `{ ok, url, bytes }`（需登录） |
| GET | `/uploads/hero-<hash>.<jpg\|png\|webp>` | 已上传的头图背景图（公开访问，`Cache-Control: immutable`，按内容哈希天然防缓存） |
| POST | `/api/admin/friends/speed` | 全部已通过友链测速（只测首页耗时，不改可达 / 互链 / 证书） |
| POST | `/api/admin/friends/:id/speed` | 单条测速 |
| POST | `/api/admin/friends/fetch` | 抓取全部友链 RSS |
| GET | `/api/admin/moments` | 友圈文章列表（需登录） |
| GET | `/api/admin/engage/overview?days=14` | 统计总览与趋势（需登录） |
| GET | `/api/admin/engage/pages?range=&sort=&page=&pageSize=` | 文章明细分页排行（需登录），返回 `pages/total/page/pageSize/totalPages`，`pageSize` 默认 10（兼容旧 `limit`） |
| POST | `/api/admin/engage/reset` | 清空统计（需登录，要传 `confirm: "RESET"`） |
| POST | `/api/admin/login` | 登录，Cookie 会话 7 天，10 次失败限流（失败计数落库） |
| POST | `/api/admin/logout` | 退出登录：服务端会话版本 +1，旧令牌立即失效 |
| GET/POST | `/api/admin/monitors` | 列表 / 新增 |
| PUT/DELETE | `/api/admin/monitors/:id` | 修改 / 删除（自动项进忽略名单） |
| POST | `/api/admin/monitors/:id/check` | 立即检测 |
| GET/POST | `/api/admin/discover` | 发现状态 / 手动扫描 |
| GET/PUT | `/api/admin/settings` | 站点设置 |
| GET | `/api/version` | 当前版本号（公开） |
| GET | `/api/admin/update?force=1` | 检查新版本（需登录，结果缓存 30 分钟） |
| GET | `/t.js` | 流量统计埋点脚本（公开，CORS；与 `/assets/js/traffic.js` 同一份） |
| POST | `/api/t/beacon` | 流量埋点上报：`arrive / engage / event / search`（公开，CORS，静默 204） |
| POST | `/api/t/search-check` | 搜索词拦截检查，返回 `{blocked, reason}`（公开，CORS） |
| GET/POST | `/api/t/api?action=` | 流量统计开放接口（请求头令牌鉴权，见上文「开放接口」） |
| GET | `/api/admin/traffic/overview?range=` | 数据概览（需登录；`sessions / search / kwlib / detail / bots / peers / settings` 同前缀） |
| GET | `/api/admin/traffic/detail.csv?range=` | 访问明细 CSV 导出（需登录） |
| PUT | `/api/admin/traffic/settings` | 保存流量统计设置 / 重置令牌 / 清理数据（需登录） |
| GET | `/healthz` | 健康检查 |

### 技术栈

Node.js 20+ · Express 4 · better-sqlite3（WAL）· 原生前端。无构建步骤，无 Redis，无外部依赖。

## 安全说明

- 密码走环境变量，Cookie 为 `HttpOnly` + `SameSite=Lax`，签名密钥由密码派生；**未设置 `ADMIN_PASSWORD` 时不再回落到默认密码 `admin123`**，而是生成 12 位随机密码并写到 `data/admin-password.txt`（权限 600），启动日志也会打印
- 退出登录会把服务端会话版本（`settings.session_epoch` 落库）加一，已签发的旧 Cookie 立即失效，重启服务也不会复活
- SQL 全部参数绑定；前端输出统一 HTML 转义
- 不挂载 `docker.sock`、不监听 Docker 端口；systemd 服务以 root 运行是为了 `ss -ltnp` 能读到其他进程的端口归属与读取 nginx 配置，对外只暴露 nginx 反代
- 后台写接口校验 `Origin` 与当前 Host 一致，配合 `SameSite=Lax` Cookie 防跨站写入；登录按真实 IP 限流（10 次/10 分钟）且有全站失败上限，失败记录落 SQLite（`login_fail` 表），重启服务不会清零
- 安装脚本生成的 HTTPS 站点带 `Strict-Transport-Security: max-age=31536000`（只作用本域名，不加 `includeSubDomains`）
- 友链 / 流量推送等对外抓取拒绝内网、回环、链路本地（含 IPv6 `fe80::/10`、IPv4 映射地址）等保留地址，手动跟随重定向并逐跳校验；内网互推场景可 `ALLOW_PRIVATE_FETCH=1` 放开
- 绑域名后安装脚本会自动把后台收紧为只监听 `127.0.0.1`，用 Nginx + HTTPS 对外；未绑域名暴露公网时，`/admin` 有登录限流（10 次失败），建议尽快改强密码或绑域名

## 已知限制

- 单机部署，无多节点 / 多用户 / 团队权限
- 自动发现只扫描本机（nginx 站点与监听端口），不跨服务器
- 只有 HTTP(S) 检测，没有 TCP、ICMP、DNS 检查
- 通知支持 Webhook / Telegram / 邮箱，无短信

## 致谢

界面形态参考 [lighthouse.zhheo.com](https://lighthouse.zhheo.com/)（HeoStatus）。本项目是独立实现，未使用其代码。

## License

[MIT](LICENSE)
