# HTML 版本管家

把 AI 生成的各个 HTML 版本收进一个页面管理：看封面、搜标题、一键在浏览器打开。
需要启动服务的项目（Node / Python）也能在这里点一下就启动。

---

## 一、怎么打开（看这段就够）

### Mac

双击文件夹里的 **`启动版本管家.app`**。
等 1～2 秒，浏览器会自己弹出页面。

不用开终端，不用复制粘贴任何命令。

> **第一次双击被拦住？**
> 提示「无法打开，因为无法验证开发者」时：
> **右键点图标 → 选「打开」→ 再点「打开」**。只需做一次，以后正常双击。

### Windows

双击 **`start-windows.bat`**，浏览器会自动打开。

- 会多出一个最小化的黑色窗口，标题是 `HVM Server`。**那是服务本身，别关它。**
- 如果提示没装 Node.js，脚本会自动打开下载页。装完（一路「下一步」）再双击一次即可。

### 两个系统都不需要的东西

不用装 Python，不用配置环境变量，不用记网址。

---

## 二、怎么关掉

| 系统 | 操作 |
| --- | --- |
| Mac | 再双击一次图标，弹窗选 **停止服务** |
| Windows | 关掉任务栏里的 `HVM Server` 窗口 |

关掉后网页就打不开了，这是正常的 —— 它本来就跑在你自己电脑上，数据不经过网络。

---

## 三、第一次用，做三件事

1. 点右上角 **扫描**（或 **导入**），选中存放 HTML 的文件夹。
2. 工具会读出每个文件、生成时间和路径；没封面的会自动截图补齐。
3. 卡片上点 **打开**，就在新标签页里运行这个 HTML。

页面左侧可以按「收藏 / 最近生成 / 隐藏 / 服务项目」筛选，顶部可以搜索、排序、切换网格或列表。

---

## 四、要跑「需要启动服务」的项目

有些项目不是单个 HTML，而是 `npm run dev` 或 Python 才能跑起来。

1. 点左侧 **服务项目** → **扫描**，工具会认出这类项目；
2. 点 **导入**，再点 **启动**；
3. 启动后出现端口号和「打开」按钮，点开就是运行中的页面。

每个服务都能看日志、改端口、停止、删除。启动命令里的 `$PORT` 会被自动替换成真实端口。

---

## 五、常见问题

**双击没反应？**
Mac：可能被系统拦了，用上面的「右键 → 打开」。
Windows：右键 `start-windows.bat` → 以管理员身份运行试一次。

**提示缺少 Node.js？**
用国内镜像下载，比官网快很多：
<https://npmmirror.com/mirrors/node/latest/>
选 `macOS Installer (.pkg)`，双击安装，一路默认即可。装完重新双击启动图标。

> 别用 `brew install node`。国内网络拉 GitHub 资源经常连接重置，而且本工具只要求「有 node 能跑」，不需要 brew。

**弹窗说「启动失败」？**
弹窗里会带最后几行日志。也可以打开 `data/server.log` 看完整原因。

**换电脑 / 换文件夹还能用吗？**
能。Mac 的 `.app` 和 Windows 的 `.bat` 都是相对定位，整个文件夹一起拷走就行。
如果只把 `.app` 拖到了桌面，第一次运行会让你手动选一次项目文件夹，之后会记住。

**网页里的数据会丢吗？**
版本清单和封面存在浏览器本地（IndexedDB），不跟文件夹走。
换浏览器或清理浏览器数据会看不到原来的清单，但文件本身一直都在。

---

## 六、设计系统演示页

主界面右上角的 **设计系统** 按钮会打开 `showcase.html`，也可以在浏览器直接访问
<http://127.0.0.1:8778/showcase.html>。

这是一个按 Apple Human Interface Guidelines 做的组件与规范演示，包含：

- 顶部导航、Hero、字体层级、语义色板、按钮、卡片、输入框、弹窗、菜单、开关、图标、反馈
- 右上角 **优化前 / 优化后** 一键切换：同一套组件、两套皮肤，直接对比差异
- 右下角月亮按钮切换深浅色（也可按 `d` 键）
- 所有组件真实可交互，点色块可复制色值

想让别人直接看到某个状态，可以在链接后加参数：

```
showcase.html?skin=before        优化前
showcase.html?skin=after&theme=dark   优化后 + 深色
showcase.html?demo=dialog        打开对话框
```

这套页面的设计令牌（颜色、字号、圆角、阴影）都在 `showcase.css` 顶部的 `:root` 里，
改一处全站生效。

## 七、深浅色

主界面右上角那个圆形按钮切换深浅色，选择会被记住。没手动选过时，跟随系统的外观设置。

配色是设计系统里「优化后」那一套：内容区 `#f2f2f7`、卡片纯白、强调色 `#007aff`，
深色下背景纯黑、卡片 `#1c1c1e`。所有颜色都走语义令牌，改令牌即改全局。

---

## 八、给维护者

### 命令行启动

```bash
node server.js            # 默认 http://127.0.0.1:8778
HVM_PORT=8899 node server.js   # 换端口
npm start                 # 同上
```

只依赖 Node.js 内置模块，不需要 `npm install`。

### 目录结构

```
server.js              本地服务 + API + 静态托管
state.js               显式状态核（模态 / 服务 / 封面），不碰 DOM
test/state.test.js     状态核单测，node 直接跑
index.html / app.js / styles.css        主界面（配色与设计系统一致）
showcase.html / showcase.css / showcase.js   设计系统演示页
启动版本管家.app        Mac 一键启动（内部调用 launch.sh）
start-windows.bat       Windows 一键启动
start-mac.command       Mac 备用启动（会开终端，能看到日志）
start-linux.sh          Linux 一键启动
data/services.json      本机服务配置（已 gitignore）
data/services.example.json
vendor/html2canvas.min.js
test-projects/          两个可启动的示例项目
```

### 主要 API

| 路径 | 用途 |
| --- | --- |
| `GET /api/health` | 健康检查 |
| `GET /api/state` | 全局状态汇总（含每个服务的 phase），给外部工具与智能体用 |
| `GET /api/environment` | 系统 / 运行时检测 |
| `GET /api/browse?dir=` | 浏览目录 |
| `GET /api/detect?dir=` | 识别项目类型 |
| `GET/POST/PUT/DELETE /api/services` | 服务配置增删改查 |
| `POST /api/services/:id/start` `stop` | 启停 |
| `GET /api/services/:id/log` | 日志 |

### 状态机

界面里原来有三处状态是靠零散布尔位表达的，容易出现「弹窗叠两层」「点了启动没反应」
「轮询把启动中抹回已停止」这类问题。现在统一收进 `state.js`，各自定义清楚的转移：

```
模态   closed ──open(id)──▶ open(id) ──close──▶ closed
服务   stopped ──start──▶ starting ──端口就绪──▶ running ──stop──▶ stopping ──▶ stopped
                    ├──进程退出 / 60 秒无响应──▶ error ──重试──▶ starting
封面   queued ──▶ rendering ──▶ done / failed ──重试──▶ queued
```

几个刻意的设计：

- **模态互斥**：打开新的自动关掉旧的，不再可能同时开两层。
- **启动以端口为准**：服务端 spawn 后是 `starting`，等到端口真的能连上才置 `running`。
  进程起来就崩的，直接进 `error` 并带上原因，不会再显示「运行中」但打不开。
- **动作有令牌**：每次 start/stop 返回一个 token，响应回来时 token 对不上就丢弃，
  避免慢响应覆盖新状态。
- **轮询有保护窗**：12 秒内服务端还报旧值，不会把用户刚点出来的「启动中」抹掉。
- **端口按双栈探**：IPv4 与 IPv6 并行探，任一栈接通就算就绪。Vite 在 macOS 上默认只监听 `::1`，
  只探 `127.0.0.1` 会误判成「没起来」。服务地址统一给 `http://localhost:端口`。
- **「启动中」不是永久态**：8 秒没就绪仍保持 `starting` 并在后台每秒续探（慢项目编译完会自动转 `running`）；
  60 秒还不通就判 `error`，附上「实际监听在别的端口 / 只对某个主机名开放 / 端口被占」三种常见原因，
  并收掉那个认不出的进程，免得它一直占着端口。
- **封面队列可观测**：顶栏按钮会显示 `生成封面 2/5`、`刷新封面 · 3 失败`。

跑一遍状态机的单测：

```bash
node --test test/state.test.js
```

### 给外部工具的接口

浏览器里有一个 `window.__HVM__`，不用去猜 DOM：

```js
__HVM__.state()        // 快照：boot / env / overlay / services / covers / 计数
__HVM__.explain()      // 一句话中文摘要，日志里好读
__HVM__.waitFor(s => s.services['svc-1']?.phase === 'running')
__HVM__.commands.scope('services')
```

`<html>` 上同步了几个属性，方便选择器定位：`data-hvm-boot`、`data-hvm-overlay`；
服务卡片带 `data-status="starting|running|error|..."`。

服务端对应的是 `GET /api/state`，字段扁平、带 `schema` 版本与汇总计数。

### 仓库

<https://github.com/yuanhan-hue/DashboardHtml>

```bash
git clone git@github.com:yuanhan-hue/DashboardHtml.git
```

克隆后直接双击启动图标即可，不需要额外安装步骤。
用 ZIP 下载解压时，如果 `.app` 提示损坏或没有执行权限，改用 `git clone` 或在终端执行：

```bash
chmod +x 启动版本管家.app/Contents/Resources/launch.sh
```
