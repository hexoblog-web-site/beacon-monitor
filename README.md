# Beacon Monitor

**一条命令装好的站点可用性监控 + 状态页。自动发现服务器上已经在跑的服务，不用手工加监控项。**

[![License: MIT](https://img.shields.io/badge/License-MIT-4f46e5.svg)](LICENSE)
[![Docker](https://img.shields.io/badge/Docker-20.10%2B-2496ed.svg)](docker-compose.yml)
[![Node](https://img.shields.io/badge/Node.js-20%2B-339933.svg)](package.json)

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash
```

装完打开 `http://服务器IP:8080/` 就是状态页，`/admin` 是后台（密码在安装输出和 `.env` 里），绑定域名反代到该端口即可。

> GitHub 直连较快的机器也可以用：`curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash`

挂到博客上也只要一行：

```html
<script src="https://你的状态页域名/status.js"></script>
```

![状态页](docs/preview-status.png)

---

## 目录

- [为什么用它](#为什么用它)
- [三种安装方式](#三种安装方式)
- [自动发现：为什么不用手配](#自动发现为什么不用手配)
- [部署到云服务器](#部署到云服务器)
- [绑定域名与 HTTPS](#绑定域名与-https)
- [接入到你的博客](#接入到你的博客)
- [四个博客功能](#四个博客功能)
- [点赞：互动计数](#点赞互动计数)
- [流量概览：站点访问、搜索词与关键词词库](#流量概览站点访问搜索词与关键词词库)
- [友链与朋友圈](#友链与朋友圈)
- [配置项](#配置项)
- [通知](#通知)
- [从 Glue 迁移](#从-glue-迁移)
- [自动更新](#自动更新)
- [运维](#运维)
- [常见问题](#常见问题)
- [本地开发](#本地开发)
- [安全说明](#安全说明)
- [License](#license)

## 为什么用它

|  | Beacon Monitor | Uptime Kuma | 哪吒监控 |
| --- | --- | --- | --- |
| 安装 | 一行命令，自动装 Docker、挑端口、生成密码 | 手动 compose + 逐个加监控 | 服务端 + 被控端 agent |
| 新增监控项 | **自动扫本机服务并收录** | 手工填写 | 手工填写 |
| 资源占用 | 单容器，约 60–80 MB | 稍重 | 需 agent |
| 界面形态 | 分组状态页（灯塔 / HeoStatus 风格） | 列表 + 状态页 | 面板 + 状态页 |
| 适合 | 个人博客、小站，一台机器几个服务 | 通用监控 | 服务器运维 |

适合：**一台服务器 + 几个自建服务（博客、图床、API、面板）**，想要一个像 `lighthouse.zhheo.com` 那样的状态页，又不想挨个配监控项。

## 三种安装方式

### 方式一：一行命令（推荐）

复制到服务器 SSH 窗口回车即可，全程自动：

```bash
curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash
```

> GitHub 直连较快的机器也可用：`curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/install.sh | bash`

脚本自动完成：

1. 检测 / 安装 Docker（已装则跳过，国内默认走阿里云镜像源）
2. 下载代码到 `/opt/beacon-monitor`（无权限时退到 `~/beacon-monitor`；GitHub 直连失败自动切换镜像源）
3. 生成 `.env`（权限 600），**随机 12 位管理密码**
4. 挑一个没被占用的端口（8080 → 8081 → 8090 → 18080 → 28080 → 38080）
5. 优先拉取 CI 预构建镜像启动（失败自动回退本地构建）
6. 单独启动自动更新容器（Docker Hub 不可达时自动关闭开关，不影响主服务）
7. 自动尝试放行本机 ufw / firewalld 端口，等健康检查通过
8. 打印访问地址、管理密码、以及绑定域名的 nginx 反代示例

自定义密码和端口（密码仅支持字母数字和 `._@%+=:,/-`）：

```bash
ADMIN_PASSWORD=my-secret HOST_PORT=8080 \
  bash <(curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh)
```

> 不想让脚本自动装 Docker：加 `SKIP_DOCKER_INSTALL=1`；不想用预构建镜像、强制本地构建：加 `INSTALL_BUILD=1`。

### 方式二：docker run（镜像由 CI 构建）

```bash
docker run -d --name beacon-monitor --restart unless-stopped \
  -p 8080:8080 \
  -v /opt/beacon-monitor/data:/data \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  --add-host host.docker.internal:host-gateway \
  --label com.centurylinklabs.watchtower.enable=true \
  -e ADMIN_PASSWORD=你的密码 \
  -e AUTO_UPDATE=1 \
  -e TZ=Asia/Shanghai \
  ghcr.io/hexoblog-web-site/beacon-monitor:latest
```

> 镜像由 GitHub Actions 构建并推到 GHCR。首次构建完成后，到仓库 **Packages → beacon-monitor → Package settings** 把可见性改成 **Public**，否则 `docker pull` 需要先 `docker login ghcr.io`。
>
> 想让这个容器也能自动升级，再起一个 watchtower（只认上面那个 label）：
>
> ```bash
> docker run -d --name beacon-watchtower --restart unless-stopped \
>   -v /var/run/docker.sock:/var/run/docker.sock \
>   -e WATCHTOWER_LABEL_ENABLE=true -e WATCHTOWER_CLEANUP=true \
>   -e WATCHTOWER_POLL_INTERVAL=3600 \
>   containrrr/watchtower:latest
> ```

### 方式三：docker compose（想改代码）

```bash
git clone https://github.com/hexoblog-web-site/beacon-monitor.git
cd beacon-monitor
cp .env.example .env        # 改 ADMIN_PASSWORD
docker compose up -d --build
docker compose logs -f      # Ctrl+C 退出日志
```

## 自动发现：为什么不用手配

启动 6 秒后开始第一轮扫描，之后每 10 分钟一次。发现新的 Web 服务就**自动建监控项**，分组「自动发现」。

```
        ┌────────────────────────────────────┐
        │ ① 读 Docker（只读 socket）           │ 容器 → 映射到宿主机的端口
每 10   │ ② 扫宿主网关常见 Web 端口            │ 非 Docker：Nginx / Hexo / Node / Grafana…
分钟 ──▶└─────────────────┬──────────────────┘
                          ▼
              ┌────────────────────────┐
              │ ③ HTTP 验证 2xx / 3xx   │ 用页面 <title> 当名字
              └───────────┬────────────┘
                          ▼
            自动建监控项（分组：自动发现，间隔 120s）
```

| 探测路径 | 能发现什么 | 依赖 |
| --- | --- | --- |
| Nginx 反代识别 | 宿主机 nginx 里配了「公网域名 → 127.0.0.1:端口」的服务（如只绑 `127.0.0.1:8080` 的 twikoo），直接收录公网 `https://域名/` | 只读挂载 nginx 站点配置目录（`NGINX_CONF_DIR`） |
| Docker API | 所有运行中容器里**映射到宿主机**的端口 | `/var/run/docker.sock` 只读挂载 |
| 端口探测 | 直接装在系统里的 Nginx、Hexo、Node、Grafana、Uptime Kuma… | 能访问宿主网关 `host.docker.internal` |

内置探测端口：`80 443 3000 4000 4321 5000 5173 7860 8000 8008 8080 8081 8088 8090 8443 8888 9000 9090 2368 5001 8501 10086`
自定义：`.env` 里 `DISCOVER_PORTS=8080,9000,12345`。

几条规则，避免它「自作聪明」：

- **只新增**，从不修改、停用或删除你手工建的监控项
- 同一 URL 只收录一次；已存在的地址直接跳过
- 后台删掉一个自动项 → 该地址进忽略名单，**不会再被扫出来**
- 只收录 HTTP 能正常响应（2xx/3xx）的地址，不会把数据库、SSH 端口塞进列表
- 同一端口既有反代域名又有 Docker 映射时，**优先用公网域名**，不再用 `host.docker.internal` 重复试
- 反代指向 `HOST_PORT`（后台自己）的域名会跳过，不会把后台加进监控
- **容器启动即时扫描**：除定时轮询外还会只读订阅 Docker `/events`，检测到容器 `start` / `restart` / `unpause` 后约 4 秒扫一次、24 秒再补一次（兼顾启动慢的服务）；事件流断开会自动重连，定时扫描仍做兜底。只用定时扫描可设 `DISCOVER_EVENTS=0`
- 完全关闭：`AUTO_DISCOVER=0`；或删掉 compose 里的 `docker.sock` / nginx 挂载（退化为纯端口探测）

### 用容器 label 手动指定 / 忽略（可选）

自动识别的名称来自页面 `<title>` / 容器名，偶尔不准；需要精确控制时在容器上加 label：

| Label | 作用 | 示例 |
| --- | --- | --- |
| `beacon.name` | 覆盖监控名称（优先于页面标题） | `评论系统` |
| `beacon.group` | 覆盖收录分组（默认 `自动发现`） | `社区` |
| `beacon.url` | 只监控这个地址（可带路径），不再按端口生成候选 | `https://twikoo.manimblog.cn/` |
| `beacon.ignore` | `1` / `true` 跳过该容器，连同其端口对应的反代候选 | `1` |

```yaml
services:
  twikoo:
    image: imaegoo/twikoo:latest
    ports: ["127.0.0.1:8080:8080"]
    labels:
      beacon.name: "评论系统"
      beacon.group: "社区"
```

```bash
docker run -d --name twikoo -p 127.0.0.1:8080:8080 \
  --label beacon.name="评论系统" \
  --label beacon.url="https://twikoo.manimblog.cn/" \
  imaegoo/twikoo:latest
```

不写任何 label 就完全走自动识别，不影响原有行为。

## 部署到云服务器

以腾讯云轻量应用服务器（Ubuntu 22.04 / Debian 12）为例，root 执行：

```bash
# 1. 一行安装（缺 Docker 会自动装）
curl -fsSL https://cdn.jsdelivr.net/gh/hexoblog-web-site/beacon-monitor@main/install.sh | bash

# 2. 看日志确认在跑
cd /opt/beacon-monitor && docker compose logs -f --tail=50
```

**3. 放行端口**：控制台 → 轻量应用服务器 → 实例 → 防火墙 → 添加规则

| 应用类型 | 协议 | 端口 | 来源 |
| --- | --- | --- | --- |
| 自定义 | TCP | 8080 | 0.0.0.0/0 |

访问 `http://服务器公网IP:8080/` 即可。国内机器拉基础镜像慢时，可在 `/etc/docker/daemon.json` 配镜像加速；构建时 npm 默认走 npmmirror，通常 1–3 分钟。

其他平台（VPS / NAS / 群晖 / 树莓派）同理：能跑 Docker 就行，`linux/amd64` 与 `linux/arm64` 都有镜像。

## 绑定域名与 HTTPS

```nginx
server {
    listen 80;
    server_name status.example.com;

    location / {
        proxy_pass http://127.0.0.1:8080;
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

签好证书后建议只监听本机，避免绕过 HTTPS：

```yaml
ports:
  - "127.0.0.1:8080:8080"
```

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
<script src="https://status.manimblog.cn/status.js"></script>
```

贴到哪，它就在哪渲染出 `● 所有业务正常`，点击跳转到状态页。就这样，没有别的配置。

- 颜色跟随博客正文，**浅色/深色主题都自动适配**，不用写 CSS
- 每 60 秒自己刷新，失败时保留上一次的结果，不会闪成空白
- 全部正常是绿点、有异常变红点、响应慢变黄点，文字同步变成「2 项服务异常」
- 脚本只有 4 KB，无依赖，不用等 DOM ready

![浅色主题下的效果](docs/preview-dot-light.png)
![深色主题下的效果](docs/preview-dot-dark.png)

可选参数（不加就用默认值）：

| 属性 | 作用 |
| --- | --- |
| `data-href="https://..."` | 点击后跳转的地址，默认跳状态页首页 |
| `data-monitor="1"` | 只反映某个监控项，ID 在后台列表看 |
| `data-text-ok="全站正常"` | 自定义正常时的文案（还有 `data-text-slow` / `data-text-down`） |
| `data-base="https://..."` | 状态页挂在反向代理子目录时，手动指定根地址 |

想让圆点出现在页脚的指定位置，也可以在目标处放一个空标签，脚本会优先填进去：

```html
<span data-beacon-status></span>
<script src="https://status.manimblog.cn/status.js"></script>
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
{ "total": 3, "up": 3, "down": 0, "slow": 0, "state": "ok", "text": "所有业务正常", "title": "站点服务状态", "updatedAt": 1794720000000 }
```

`state` 取值：`ok` / `slow` / `down` / `unknown`。加 `?monitor=1` 只看单项。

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
2. **CDN 缓存**：状态页套了 CDN 的话，对 `/api/*`、`/status.js`、`/*.svg` 排除缓存或设短 TTL（响应已带 `Cache-Control: max-age=30~600`）。
3. **监控被当成爬虫**：Cloudflare 的 Bot Fight Mode 会拦非常规 UA，放行 `BeaconMonitor/1.0` 或对监控域名关掉该功能。

## 四个博客功能

后台侧边栏「监控与数据」下是四个各自独立的博客功能，各管一摊、互不混淆；运维类面板（计划维护、通知渠道、证书到期、站点设置、博客接入）保持独立。

| 功能 | 负责什么 | 不再负责什么 |
| --- | --- | --- |
| 流量概览 | 全站流量统计：站点浏览 / 访客、最近 14 天浏览趋势、文章浏览明细，以及搜索词监控、关键词词库、会话分析与爬虫识别 | — |
| 点赞 | 只负责互动点赞计数：赞、收藏、有用、没用、有用率与文章互动明细 | 浏览、访客、浏览趋势、文章浏览排行（已并入流量概览） |
| 友链 | 只负责添加和删减友情链接的博客：申请审核、友链墙、互链检测、申请页 | 朋友圈展示 |
| 朋友圈 | 只负责调用友链博客的网站内容：抓取已通过友链的 RSS，聚合成朋友圈 | 友链的增删与审核 |

> 四个功能共用同一份全站引入脚本 `e.js`（见下文），接入方式不变。

## 点赞：互动计数

> 模块版本 0.1.0 · 私域部署

一个容器只服务你自己这一个站。数据全部落在本机 `data/beacon-monitor.db`，不对外共享、不需要账号、不连第三方。

核心原则只有一条：**公开接口只吐数字，明细必须登录后台**。

| | 谁能看 | 有什么 |
| --- | --- | --- |
| 私域 | 只有你，登录 `/admin` | 每篇文章的赞、收藏、有用、没用与有用率、互动明细（浏览与访客在流量概览） |
| 公域 | 任何访客 | 只有数字：`👍 12 · ☆ 8 · 本文对 37 人有帮助` |

### 接入：全站只引这一行

放在所有页面的底部（主题的 footer 片段里）：

```html
<script src="https://status.你的域名/e.js" data-server="https://status.你的域名" defer></script>
```

这一行负责**全部**前台能力，不需要再引第二个脚本：

| 页面上有 | 它就做 |
| --- | --- |
| `[data-engage]` | 绑定点赞 / 收藏 / 有用 / 没用，点击上报 |
| `[data-engage-count]` | 回填只读数字 |
| `[data-moments]` 或 `#fcircle` | 按需加载朋友圈模块并渲染卡片墙 |
| `[data-friends]` | 按需加载友链墙（可以直接取代主题的 `link.yml`） |
| `[data-friend-apply]` | 按需加载友链申请表单 |
| 其余页面 | 自动加载 `/t.js` 流量概览埋点（与点赞并行，独立数据表；`e.js` 标签加 `data-no-traffic` 可关闭） |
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

### 接入 Hexo：已经引了 e.js 的话，不需要改主题

> **全站已经按上文引了 `e.js` 的博客，升级服务端后流量统计自动生效**——新版 `e.js` 会自动加载 `/t.js` 并继承同一个 `data-server`，主题模板、主题 `_config.yml` 都不用动。想关闭自动加载就在 `e.js` 标签上加 `data-no-traffic`；想指定搜索结果条目的选择器就加 `data-traffic-results=".search-result"`。

如果还没有引 `e.js`（或不想自动加载），也可以单独引入 `t.js`，放到主题 `layout/_partial/footer.ejs`（或 `after_footer.ejs`）的 `</body>` 之前：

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

### 每日流量日报（Webhook）

在设置里开启并填写地址，格式支持：`json`（自建接口）/ `wecom`（企业微信群机器人）/ `dingtalk`（钉钉群机器人）/ `feishu`（飞书群机器人）/ `serverchan`（Server酱）。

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

- 地域解析使用 **ip2region v4 离线库**（`server/geo/ip2region_v4.xdb`，约 11 MB，已随仓库 / Docker 镜像分发，**不联网**）；返回 `国家|省|市`，入库格式化为「中国 → 省·市」（直辖市去重）、「外国 → 国家·城市」；私网与保留地址不解析。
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
- 静态站没有后端搜索：只有主题使用前端搜索（如 `hexo-generator-searchdb` 本地搜索）且 URL 带搜索参数或命中常见搜索框时才会记录搜索词；更多搜索框可在 `public/assets/traffic.js` 顶部的 `SEARCH_INPUT_SEL` 里补充选择器。
- 广告拦截插件可能按路径拦截 `t.js` / `beacon`，介意可自行反向代理改名。
- 数据只写本机 SQLite，不依赖任何第三方统计服务。

## 友链与朋友圈

> 模块版本 1.1.0

两个面板各管一摊：**友链**只负责添加和删减友情链接的博客（申请审核、友链墙、互链检测、申请页），**朋友圈**只负责调用友链博客的网站内容（抓取已通过友链的 RSS 并聚合成朋友圈）。把「写好友链 → 提交 JSON 给朋友圈程序 → 它去抓 RSS」这套流程，收进同一个容器。

### 四种来源，可以混用

| 来源 | 做法 |
| --- | --- |
| 公开申请 | 博客友链页放个表单，提交后进待审队列，你后台点「通过」才会出现 |
| 后台录入 | 后台「添加友链」直接填，默认就是已通过 |
| 批量导入 | 后台「批量导入友链」弹窗粘贴或上传原来的 `link.yml`，自动去重、可选直接通过审核 |
| 别人给 RSS | 编辑友链时手填 RSS 地址，跳过自动发现 |

申请接口是 `POST /api/e/friend-apply`，字段 `name` / `url` / `desc` / `avatar` / `email`（后三个可选）。同一站点不能重复提交，同一 IP 十分钟最多 5 次。

**从 link.yml 批量导入**：后台「友情链接」页点「批量导入友链」打开弹窗，在里面上传 `.yml` 文件或直接粘贴内容，支持 Hexo / Butterfly 主题的 `class_name` + `link_list` 结构、扁平列表（每项直接带 `name` / `link` / `avatar` / `descr` / `group`）以及 JSON。未勾选「直接通过审核」时新站点进入待审核队列；已存在的站点 URL 和文件内重复项自动跳过，不会覆盖原有资料；逐条新增仍用右上角「添加友情链接」。导入接口：`POST /api/admin/friends/import`，请求体 `{ "content": "link.yml 文本", "approve": true }`，返回 `{ total, imported, skipped, failed, errors }`。

### 审核与互链检测

后台每条友链后面有「检测」按钮，点一下同时做两件事：

1. **互链检测**：抓对方首页和 `/links` `/friends` `/link`，看有没有出现你的域名。结果显示「已互链 / 未互链 / 未检测」。
2. **找 RSS**：依次试 `/atom.xml`、`/feed`、`/rss.xml`、`/index.xml`、`/feed.xml`、`/atom`、`/rss`（并行，谁先成功用谁），都不行就去首页 HTML 里找 `<link rel="alternate" type="application/rss+xml">`。

互链检测只是给你参考，**不会自动拒绝**——有的站友链放在独立页面，检测不到很正常，最终靠你判断。

> 互链检测需要先在「站点设置」里填**站点网址**（例如 `https://www.manimblog.cn`），否则跳过这一步。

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

`/api/e/link.json` 输出的就是 Butterfly `link.yml` 的结构（`[{ class_name, class_desc, link_list: [{ link, name, avatar, descr }] }]`），主题自己渲染，模板一行都不用改。分组标题在后台「站点设置」里填「友链分组名」。

> 注意：部分二次开发的主题（例如 mint）把 `flink_url` 改成了**构建期读取站内 JSON**，只认相对路径，远程地址会被忽略并打印一条 warn。遇到这种情况用接法二。

#### 接法二：任意主题，容器一行

```html
<div data-friends data-apply></div>
```

上面那行 `e.js` 会自动发现并渲染。参数都写在容器上：

| 参数 | 作用 |
| --- | --- |
| `data-apply` | 底部多一个「申请友链」按钮，指向 `/apply` |
| `data-group="推荐"` | 分组标题（带数量徽章） |
| `data-group-desc="优秀博主，综合排序。"` | 分组描述 |
| `data-limit="60"` | 最多显示几个 |
| `data-order="name"` | 按名称排，默认保持后台顺序 |
| `data-layout="card"` | 16:9 封面卡版式（默认横条卡） |
| `data-theme-css="/css/layout/flink.css"` | 强制引一份主题样式表 |
| `data-palette="#E6F1FB,#FBEAF0\|#E1F5EE,#E6F1FB"` | 覆盖首字渐变配色 |

按名称排用的是中文拼音顺序，**英文站名会排在所有中文之后**，这是 ICU 的中文排序规则，不是 bug。

#### 怎么替换掉主题原来的友链页

1. 找到主题里渲染友链的模板，通常叫 `link.ejs` / `links.ejs` / `flink.pug` / `flink.ejs`，里面会有一句 `site.data.link` 之类的循环
2. 把那个循环整段删掉，换成 `<div data-friends data-apply></div>`
3. 确认页面已经引了 `e.js`（就是全站那一行）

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

在 Hexo 里建一个独立页面，**只放一个容器**——上面那一行 `e.js` 会自动发现它并渲染：

```html
<div data-moments></div>
```

渲染出来是两部分：

- **钓鱼区**：从所有友链文章里随机抽一篇，点「换一篇」再换一篇
- **卡片墙**：一卡一站，按「谁最近更新」排，每张卡里放该站最新 3 篇

可选参数写在容器上：`data-per="3"`（每站几篇）、`data-limit="30"`（最多几张卡）。

> 老写法 `<div id="fcircle"></div>` 仍然有效；如果你的主题没引 `e.js`，也可以单独引 `/e/moments.js`，参数是 `data-target` / `data-per` / `data-limit`。

样式全部带 `bmfc-` 前缀，颜色用 `currentColor` 和半透明灰，**不写死颜色**，所以浅色、深色主题都能自动贴合，也不会污染你的博客样式。

![朋友圈效果](docs/preview-moments.png)

### 友链申请：访客在哪里提交

两种放法，任选其一。

**① 托管页，零改动**（推荐先试这个）

```
https://status.你的域名/apply
```

自带左侧站长卡片与「友链素材」面板（支持一键复制本站信息、逐项复制），右侧申请表支持粘贴友链信息自动识别填充（名称、网址、头像、RSS、简介、邮箱），下面还会列出已经收录的站点卡片。站长卡片与素材内容来自后台「站点设置」中的站点名称、站点地址、站点头像、站点简介、站点 RSS、网站封面六个字段（站点名称、站点简介同时用作状态页标题与副标题）。

不想碰主题模板的话，在友链页放一个链接跳过去就行。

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
| `GET /api/e/friends.json` | 已通过的友链列表（名称、地址、头像、描述） |
| `GET /api/e/link.json` | 同上，但输出 Butterfly `link.yml` 结构，给主题的 `flink_url` 用 |
| `GET /api/e/moments.json?per=3&limit=30` | `friends`（卡片数据）+ `posts`（时间流，按时间倒序） |

### 抓取节奏与状态

- 启动 1 分钟后抓第一轮，之后每 3 小时一轮，最多 3 个站点并发，单站 25 秒封顶。
- 找 feed 的方式是**按概率顺序串行试**：`/atom.xml` → `/feed` → `/rss.xml` → …，第一个命中就停，然后再去首页读 `<link rel="alternate">`。不并发是因为一次并发 7 个路径很容易被对方的 CDN 当成扫描，直接 reset，结果就是「明明有 RSS 却报没有」。
- 每站最多留 20 篇、全局最多 500 篇，旧的自动清掉。
- 后台状态栏含义：

| 状态 | 含义 | 要不要管 |
| --- | --- | --- |
| 正常 | 抓到了 | 不用 |
| 无 RSS | 站点能打开，但确实没提供 feed | 不用管，标灰 |
| 抓取失败 | 超时、连不上、证书错误等 | 鼠标悬停能看原因，多半是对方挂了或被 Cloudflare 挡了，下一轮会自动重试 |

「无 RSS」和「抓取失败」是分开判断的：只要探测过程中拿到过任何一个 HTTP 响应，就算站点是活的，归为「无 RSS」；全都是连接层失败，才算「抓取失败」。这样网络抖动不会把你的友链标成「没有 RSS」。

## 配置项

`.env` 变量（改完 `docker compose up -d` 生效）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ADMIN_PASSWORD` | 随机生成 | 后台密码，**必改**；改后旧会话立即失效 |
| `HOST_PORT` | `8080` | 宿主机映射端口 |
| `AUTO_DISCOVER` | `1` | 自动发现开关 |
| `DISCOVER_INTERVAL_MIN` | `10` | 自动扫描间隔（分钟） |
| `DISCOVER_GROUP` | `自动发现` | 自动收录的分组名 |
| `DISCOVER_PORTS` | 内置常见端口 | 自定义探测端口，逗号分隔 |
| `DISCOVER_EVENTS` | `1` | Docker 事件触发：容器启动即时扫描；`0` 只用定时扫描 |
| `NGINX_CONF_DIR` | install.sh 自动探测 | 宿主机 nginx 站点配置目录，只读挂载进容器用于识别反代域名 |
| `SITE_TITLE` | `站点服务状态` | 状态页标题（后台也能改，改后以数据库为准） |
| `SITE_DESCRIPTION` | `实时监控站点与各项服务的可用性` | 副标题 |
| `FOOTER_TEXT` | 空 | 页脚一句话 |
| `WEBHOOK_URL` | 空 | 异常通知地址（旧配置，启动时自动迁移为一条通知渠道） |
| `SEED_MONITORS` | 见 compose | 首次启动写入的监控项 JSON 数组（示例是作者博客，请换成自己的） |
| `AUTO_UPDATE` | `1` | 自动更新开关；`0` 时只保留手动 `bash update.sh` |
| `UPDATE_INTERVAL` | `3600` | watchtower 检查间隔（秒） |
| `IMAGE` | `ghcr.io/hexoblog-web-site/beacon-monitor:latest` | 使用的镜像，可换成自己的仓库 |
| `GITHUB_REPO` | `hexoblog-web-site/beacon-monitor` | 版本检测用的仓库，fork 了必须改 |
| `INSTALL_DIR` | `/opt/beacon-monitor` | 仅用于后台展示可复制的更新命令 |
| `GITHUB_TOKEN` | 空 | 可选，GitHub 接口限流时填（只读权限即可） |
| `TZ` | `Asia/Shanghai` | 时区 |
| `SITE_URL` | 空 | 你的博客地址，用于友链互链检测（后台「站点设置」也能填） |
| `STAT_TZ_OFFSET_HOURS` | `8` | 点赞 / 站点浏览按哪个时区切天，不依赖容器里的 tzdata |
| `TRAFFIC_TZ_OFFSET_HOURS` | `8` | 流量统计按哪个时区切天、切小时（默认东八区） |
| `TRAFFIC_ROLLUP_TTL_MS` | `15000` | 今天日汇总的缓存时间（毫秒）；有新访问时置脏，最短按此间隔重算 |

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

后台「通知渠道」支持多渠道并存，一个渠道一条记录，可分别只订阅**全站 / 某个分组 / 单个监控**；旧版只填一个 `WEBHOOK_URL` 也能用，启动时会自动迁移成一条渠道。

| 类型 | 需要的配置 |
| --- | --- |
| Telegram | Bot Token（@BotFather）+ Chat ID（群组填 `-100…`，频道填 `@name`） |
| 通用 Webhook | URL；可选自定义 header、`secret`（会加 `X-Beacon-Signature` HMAC 头）、`template` |
| Bark | `https://api.day.app/你的key` |
| 企业微信机器人 | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxx` |
| 飞书机器人 | `https://open.feishu.cn/open-apis/bot/v2/hook/xxx` |
| 钉钉机器人 | `https://oapi.dingtalk.com/robot/send?access_token=xxx` |

发送策略：

- **状态翻转**时发一次（恢复也发，带中断时长）
- 持续故障按「持续故障重复提醒」间隔再提醒（默认 30 分钟，设 0 关闭）
- 每个渠道有**静默期**（默认 300 秒），同监控同类事件不会刷屏
- 失败自动重试 2 次（4xx 不重试，429 按 `retry_after` 退避），全部结果写进「通知记录」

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
- 状态页显示蓝色「计划维护」，徽章同步变蓝

支持三种范围（全站 / 分组 / 单监控）与四种节奏（一次性 / 每天 / 每周 / 每月）。周期窗口按后台配置的时区展开（默认 `Asia/Shanghai`），不依赖容器 TZ。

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

对每个 https 监控按**域名去重**查证书，剩余天数跨过阈值（默认 `30,14,7,3,1` 天）时提醒一次：

- 同时跨过多档只报**最紧急的那一条**，其余阈值直接标记，不会补发一串
- 续期后到期时间变晚 → 标记自动清空，重新按新证书提醒
- 剩余 ≤3 天或已过期升级为「故障」级别；后台「证书」卡片可看全部域名并可「立即检查」
- 后台证书列表支持「一键续签」：不自己实现 ACME，而是调用服务器上已有的续签程序——优先 `acme.sh --renew -d <域名> --force`（自动探测 `~/.acme.sh`、`/root/.acme.sh`，可用 `ACME_HOME` 指定），其次宝塔面板 `class/acme_v2.py --renew_v2=1`（自动探测 `/www/server/panel`，可用 `BT_PANEL_DIR` 指定）；证书安装与 nginx reload 由这些程序自身完成，续签后立即刷新页面上的到期时间
- 一键续签只对「启用中的 HTTPS 监控域名」且「本机 acme.sh / 宝塔面板实际管理」的证书生效；第三方域名、未安装对应工具或 Docker 容器内默认检测不到工具时按钮置灰并提示原因

## 从 Glue 迁移

Glue 是之前那套 PHP 点赞服务（Nginx + PHP-FPM + MySQL）。Beacon 把它整个接过来：点赞、浏览量、收藏、有用没用，加上友链和朋友圈。历史点赞可以完整搬过去，不是只搬个总数。

### 一条命令

```bash
curl -fsSL https://raw.githubusercontent.com/hexoblog-web-site/beacon-monitor/main/tools/migrate-from-glue.sh | bash
```

脚本会自己找容器、读库密码、导出数据、停 Glue、起 Beacon、导入、体检，任何一步失败自动把 Glue 拉回来。

| 步骤 | 做什么 | 会不会伤到原数据 |
| --- | --- | --- |
| 1 | 从 `zan-db` 导出 `zan_log` / `zan_page` | 只读查询 |
| 2 | `docker stop zan`（容器保留） | 不删、不重建、不碰数据卷 |
| 3 | 同端口起 Beacon | 反代指向没变，域名不用改 |
| 4 | 明细写进 SQLite | 一人一篇一条，幂等，可重复跑 |

端口默认沿用 Glue 当前对外那个，所以 Nginx 反代里写的 `proxy_pass http://127.0.0.1:8080` 不用动。

### ⚠️ 不要这么做

把 Beacon 的文件推到 Glue 仓库，然后在 Glue 后台点「更新」——**站会直接 500，而且后台也没了，想回滚都点不到**。

原因在 Glue 的更新器（`include/updater.php`）：它下载仓库 zip、解压覆盖 `/var/www/html` 的程序区，**只换文件，不换运行时**。覆盖完目录里全是 `.js`，而容器里跑的还是 `php:8.3-fpm` + nginx，找不到 `index.php` 就白屏。升级镜像才是换运行时的唯一办法，那一步只能在宿主机做。

### 迁移完

1. 后台 → 点赞，确认每篇的赞数对得上
2. 博客里把旧的 Glue 地址换成 Beacon 的 `/e.js`
3. 之后升级都在 Beacon 后台点，不用再登服务器

### 想退回去

Glue 的容器和数据卷都还在：

```bash
docker compose -f /opt/beacon-monitor/docker-compose.yml down
docker start zan
```

### 只迁数据，不换程序

已经装好 Beacon、只想补数据：

```bash
bash tools/migrate-from-glue.sh        # 导出到 /opt/beacon-monitor/data/glue-migrate
docker exec beacon-monitor node tools/import-glue.js /data/glue-migrate --dry-run
docker exec beacon-monitor node tools/import-glue.js /data/glue-migrate
```

`--dry-run` 只数不写，先看一眼有多少条再决定。

## 运维

```bash
cd /opt/beacon-monitor

docker compose ps                  # 状态（含 healthcheck）
docker compose logs -f --tail=100  # 日志，能看到 [discover] 扫描记录
docker compose restart             # 重启

# 升级（拉新镜像并重启，不重建数据）
bash update.sh

# 强制用本地源码重新构建
bash update.sh --build

# 备份（数据库 + WAL）
docker compose stop
tar czf ~/beacon-backup-$(date +%F).tar.gz -C /opt/beacon-monitor data
docker compose start

# 卸载（保留数据）
docker compose down

# 卸载（连数据一起删）
docker compose down && rm -rf data
```

- 数据只在 `./data/beacon-monitor.db`，删容器不丢；历史默认保留 90 天，每 6 小时清理
- 健康检查 `GET /healthz`，容器不健康会自动重启
- 迁移服务器：把 `data/` 拷过去，`docker compose up -d` 即可

## 自动更新

仓库发新版本后，服务器上的实例能自己升级，**不用重新安装、不用重新配置，`data/` 数据库原样保留**。

### 方式一：全自动（默认已开启）

`install.sh` 默认会带一个 watchtower 容器。它每小时检查一次镜像仓库，发现新镜像就拉下来、替换容器，跑的还是同一份配置和数据卷。

```bash
docker compose ps                 # 应该能看到 beacon-monitor 和 beacon-watchtower
docker compose logs watchtower    # 看它什么时候检查、什么时候升级
```

- 想改成 15 分钟检查一次：`.env` 里 `UPDATE_INTERVAL=900`，然后 `docker compose --profile auto-update up -d`
- 完全关掉：`.env` 里 `AUTO_UPDATE=0`，再 `docker compose --profile auto-update down watchtower`（或直接 `docker compose down` 后 `docker compose up -d`）

> watchtower 是从镜像仓库拉取的，所以 **GHCR 上的包必须是 Public**（GitHub → Packages → Package settings → Change visibility）。仓库还是私有的话，它拉不动，日志里会报 `unauthorized`，这时用下面的方式二。

### 方式二：一条命令手动更新（不开自动更新也能用）

```bash
cd /opt/beacon-monitor && bash update.sh
```

脚本会：拉最新源码（git 仓库）→ 优先拉新镜像，拉不到就本地重新构建 → 等你按 `--build` 强制重建 → 等健康检查通过 → 打印版本变化：

```
更新完成：1.1.0 → 1.2.0
  状态页  http://127.0.0.1:8080/
```

### 后台会告诉你有没有新版本

后台右上角的版本小胶囊（`v1.1.0`）点一下就是「检查更新」，进后台时也会自动查一次：

- 灰绿点 = 已是最新
- 橙点 + 横幅 = 有新版本，横幅里直接给了可复制的更新命令和 Release 说明链接
- 检查走 GitHub Releases API，失败自动换 GitHub Contents API → jsDelivr → raw，结果缓存 30 分钟，不会每次都打接口
- 国内服务器访问 raw 常年不稳，所以中间加了一层  读 ，无 CDN 缓存，是实际最常命中的来源

![更新提示](docs/preview-update-manual.png)

配合 watchtower 时，横幅会写明「最多 1 小时自动完成」，你不用动手。

### 维护者：怎么发一个版本

版本号只认 `package.json` 的 `version`，所以发版就三步：

```bash
npm version patch --no-git-tag-version   # 1.1.0 → 1.1.1（或 minor / major）
git commit -am "chore: release v1.1.1"
git tag v1.1.1 && git push && git push --tags
```

CI 会构建 amd64 + arm64 推到 `ghcr.io/<repo>:latest` 和 `:v1.1.1`；再去 GitHub 用这个 tag 建一个 Release（写变更说明），后台横幅就能显示出「查看更新内容」。

## 常见问题

**自动发现没找到东西？**
先点后台「扫描本机服务」。容器需要 `extra_hosts: host.docker.internal:host-gateway`（compose 已带）；服务端口要在 `DISCOVER_PORTS` 里；Docker 里跑的服务必须**映射到宿主机**才能被发现。
只发布在 `127.0.0.1` 上的服务（宝塔/1Panel 的默认做法，例如 `127.0.0.1:8080 -> 8080` 的 twikoo）容器里访问不到宿主 loopback，会自动改走宿主机 nginx 配置识别出的公网域名；没挂载到 nginx 配置时，在 `.env` 设 `NGINX_CONF_DIR=/www/server/panel/vhost/nginx`（或你的 nginx 配置目录）再 `docker compose up -d`。
Docker 信息读不到时看日志：若提示 `EACCES /var/run/docker.sock`，说明容器运行用户没有 socket 读权限（镜像默认 root，如自行改成了非 root 需改回）。
改了自动发现的逻辑可以本地跑 `npm test`（`node:test`，不需要 Docker；覆盖 nginx 反代解析、label 覆盖、候选优先级与端口去重）。

**状态页时间差 8 小时？**
`TZ=Asia/Shanghai` 后 `docker compose up -d` 重建。数据库存时间戳，改时区不丢数据。

**一直「连接失败」？**
看后台「立即检测」的具体错误：DNS 失败 → 服务器出网或解析问题；403/429 → 目标站 CC 防护拦了服务器 IP；证书错误 → 源站证书链不完整（本项目不校验证书，能连上仍记为正常，但浏览器会报警）。

**会不会把博客打挂？**
每个监控项 60–120 秒一次纯 HTTP 请求，不加载 JS/CSS/图片。两个监控项一天约 2880 次，量级很小。保守可调到 300 秒。

**能监控 API 或内网端口吗？**
能，URL 直接写 `http://127.0.0.1:3000/api/health` 或内网 IP。

**公开状态页会泄露什么？**
监控项名称、URL、延迟、可用率、证书天数。不想公开的关掉「启用」（同时也不再检测）。后台在 `/admin`，未登录看不到任何配置。

**自动更新会不会把配置冲掉？**
不会。自动更新只替换程序镜像，`./data`（数据库）和 `.env`（密码、端口、站点信息）都在容器外，原样保留。更新前想更稳一点就先 `docker compose stop && tar czf ~/beacon-$(date +%F).tar.gz data`。

**不想自动更新怎么办？**
`.env` 里 `AUTO_UPDATE=0`，`docker compose down && docker compose up -d`。之后想升级就执行 `bash update.sh`。

**支持邮件 / Telegram？**
目前只有 Webhook：企微、飞书、钉钉、Bark 都覆盖，Telegram 可用自定义 Webhook 转发。

## 本地开发

```bash
npm install
ADMIN_PASSWORD=dev PORT=8080 HOST_GATEWAY=127.0.0.1 npm start
```

- 零构建：前端是 `public/` 下的原生 HTML/CSS/JS，改完刷新即可
- 数据库默认落在 `./data/`（`DATA_DIR` 可改）
- `npm run dev` 用 `node --watch` 自动重启

```
beacon-monitor/
├── server/
│   ├── index.js      # HTTP 服务、REST 接口、Cookie 鉴权
│   ├── db.js         # SQLite 表结构、查询、轻量迁移
│   ├── checker.js    # HTTP 检测 / 证书剩余天数 / 状态判定
│   ├── scheduler.js  # 调度、并发控制、状态翻转通知
│   ├── discovery.js  # 自动发现（反代域名 + Docker API + 端口探测 + Docker 事件）
│   ├── discovery-plan.js # 自动发现纯逻辑：label 覆盖 / 候选合并去重（有单测）
│   ├── reverse-proxy.js # 读取宿主机 nginx 配置，识别公网域名反代（有单测）
│   ├── updater.js    # 新版本检测（Releases → Contents API → jsDelivr → raw）
│   ├── engage.js     # 点赞与互动计数（计数、点赞、去重）
│   ├── traffic.js    # 流量统计引擎（采集、搜索词、词库、汇总、日报、开放接口）
│   ├── date-range.js # 日期区间解析与严格日期校验（流量 / 互动统计共用）
│   ├── geo.js        # ip2region 离线地域库查询
│   ├── geo/ip2region_v4.xdb # 离线地域库（约 11 MB）
│   └── version.js    # 版本号 / 仓库 / 镜像名
├── public/
│   ├── index.html    # 公开状态页
│   ├── admin.html    # 管理后台
│   └── assets/       # app.css / app.js / admin.css / admin.js / admin-shared.js（后台公共工具）
│                     # traffic.js（Hexo 埋点）/ traffic-admin.js + .css（流量概览面板）
├── docs/             # 截图
├── install.sh        # 一键安装
├── update.sh         # 一条命令更新
├── Dockerfile
└── docker-compose.yml
```

### 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/status` | 状态页聚合数据（公开，CORS） |
| GET | `/api/summary.json?monitor=` | 极简状态摘要，给博客圆点用（公开，CORS，30s 缓存） |
| GET | `/status.js` | 可嵌入状态圆点脚本（公开，另有 `/api/status.js` 同义路径） |
| GET | `/dot.svg?monitor=&text=&color=` | 圆点 + 文字 SVG，零 JS（公开，CORS，30s 缓存） |
| GET | `/api/badge.svg?label=&monitor=` | 盾牌徽章 SVG（公开，CORS，60s 缓存） |
| GET | `/api/monitors/:id/history?range=24h\|7d\|30d` | 响应时间曲线（公开，CORS） |
| GET | `/e.js` | 唯一接入脚本，按页面元素自动装配全部前台能力（公开，CORS） |
| GET | `/apply` | 独立的友链申请页，自带表单和已收录站点墙 |
| POST | `/api/e/collect` | 上报一次浏览（公开，CORS，静默返回 204） |
| POST | `/api/e/act` | 点赞 / 收藏 / 有用 / 没用，再点即撤销 |
| GET | `/api/e/counts?keys=&keys=&vid=` | 批量读数字（公开，CORS，20s 缓存） |
| GET | `/api/e/count.svg?p=&a=&label=` | 单个数字 SVG，零 JS |
| POST | `/api/e/friend-apply` | 提交友链申请（公开，CORS） |
| GET | `/api/e/friends.json` | 已通过的友链（公开，CORS） |
| GET | `/api/e/link.json` | 友链的 Butterfly `link.yml` 结构（公开，CORS） |
| GET | `/api/e/moments.json?per=&limit=` | 友圈卡片 + 时间流（公开，CORS） |
| GET | `/e/moments.js` | 朋友圈渲染模块（通常由 `e.js` 按需加载，公开，CORS） |
| GET | `/e/apply.js` | 友链申请表单模块（通常由 `e.js` 按需加载，公开，CORS） |
| GET | `/e/friends.js` | 友链墙渲染模块，可替代主题的 link.yml（通常由 `e.js` 按需加载） |
| GET/POST | `/api/admin/friends` | 友链列表 / 手动新增（需登录） |
| POST | `/api/admin/friends/import` | 从 link.yml 批量导入，自动去重，可设 `approve` 直接通过审核（需登录） |
| PUT/DELETE | `/api/admin/friends/:id` | 修改 / 删除（连带删文章） |
| POST | `/api/admin/friends/:id/review` | 审核通过 / 拒绝 |
| POST | `/api/admin/friends/:id/check` | 互链检测 + 自动发现 RSS |
| POST | `/api/admin/friends/fetch` | 抓取全部友链 RSS |
| GET | `/api/admin/moments` | 友圈文章列表（需登录） |
| GET | `/api/admin/engage/overview?days=14` | 统计总览与趋势（需登录） |
| GET | `/api/admin/engage/pages?range=&sort=&page=&pageSize=` | 文章明细分页排行（需登录），返回 `pages/total/page/pageSize/totalPages`，`pageSize` 默认 10（兼容旧 `limit`） |
| POST | `/api/admin/engage/reset` | 清空统计（需登录，要传 `confirm: "RESET"`） |
| POST | `/api/admin/login` | 登录，Cookie 会话 7 天，10 次失败限流 |
| GET/POST | `/api/admin/monitors` | 列表 / 新增 |
| PUT/DELETE | `/api/admin/monitors/:id` | 修改 / 删除（自动项进忽略名单） |
| POST | `/api/admin/monitors/:id/check` | 立即检测 |
| GET/POST | `/api/admin/discover` | 发现状态 / 手动扫描 |
| GET/PUT | `/api/admin/settings` | 站点设置 |
| GET | `/api/version` | 当前版本号（公开） |
| GET | `/api/admin/update?force=1` | 检查新版本（需登录，结果缓存 30 分钟） |
| GET | `/t.js` | 流量统计埋点脚本（公开，CORS；与 `/assets/traffic.js` 同一份） |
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

- 密码走环境变量，Cookie 为 `HttpOnly` + `SameSite=Lax`，签名密钥由密码派生
- SQL 全部参数绑定；前端输出统一 HTML 转义
- **`docker.sock` 挂载是高权限操作**（等价宿主机 root）。本项目只调用只读的 `GET /containers/json`，但挂载本身有风险；介意就删掉那行 volume，自动发现退化为端口探测，核心功能不受影响
- 建议只监听 `127.0.0.1`，用 Nginx + HTTPS 对外

## 已知限制

- 单机部署，无多节点 / 多用户 / 团队权限
- 只有 HTTP(S) 检测，没有 TCP、ICMP、DNS 检查
- 通知只有 Webhook，无邮件和短信

## 致谢

界面形态参考 [lighthouse.zhheo.com](https://lighthouse.zhheo.com/)（HeoStatus）。本项目是独立实现，未使用其代码。

## License

[MIT](LICENSE)
