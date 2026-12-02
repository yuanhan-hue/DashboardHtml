# HTML 版本管理器

本地工具：管理 AI 生成的多个 HTML 版本，同时把「需要起服务的项目」纳入同一个仪表盘，一键启动/停止。所有数据留在本机，不上传。

## 能做什么

**HTML 版本**
- 卡片 / 列表双视图；封面自动截图，缺封面自动补
- 搜索、按项目/版本/状态/收藏筛选、按时间排序
- 预览、新标签页打开、重命名、归档到项目文件夹、隐藏、删除
- 批量归档 / 隐藏 / 删除 / 重生成封面

**服务项目**
- 扫描目录，识别 Node / Python / Django / 静态站点，给出启动命令建议
- 一键导入全部候选
- 启动 / 停止 / 打开 / 查看日志 / 改配置 / 删除
- `$PORT` 占位符；端口占用自动向后找空闲端口

## 依赖

| 用途 | 要求 |
|---|---|
| 运行本工具 | Node.js 16+；只用内置模块，**无需 npm install** |
| 浏览器 | Chrome / Edge（需 File System Access API、IndexedDB） |
| 被管理的项目 | 自带运行时：Node/npm、python3、Django 依赖等 |

`vendor/html2canvas.min.js` 已内置，封面生成不联网。

## 快速开始

```bash
git clone <你的仓库地址>
cd html-version-manager
node server.js
```

浏览器打开 `http://127.0.0.1:8778/`。

端口被占用时换端口：

```bash
# macOS / Linux
HVM_PORT=8899 node server.js

# Windows CMD
set HVM_PORT=8899 && node server.js

# Windows PowerShell
$env:HVM_PORT=8899; node server.js
```

也可 `npm start`（等价于 `node server.js`）。

## 使用流程

**导入 HTML 版本**
1. 侧栏「全部版本」→「导入 HTML」多选文件，或「扫描目录」选根目录。
2. 项目名取目录名，版本取文件名 `vN`，时间取文件修改时间。
3. 缺封面的版本启动后自动排队生成。

**一键导入服务项目**
1. 侧栏「服务项目」→「扫描目录」。
2. 点选父目录，或粘贴项目根目录绝对路径 →「扫描此目录」。
3. 候选出现后点「导入全部」。
4. 卡片上点「启动」，起来后点「打开」。

仓库自带 `test-projects/` 两个示例项目（零依赖 Node 服务 + 静态站）。扫 `test-projects` 即可试跑，不需要可整个目录删掉。

## 数据存放

| 数据 | 位置 | 随仓库走 |
|---|---|---|
| 服务配置 | `data/services.json` | 否，已 gitignore |
| HTML 版本清单 + 封面 | 浏览器 IndexedDB | 否 |
| 配置模板 | `data/services.example.json` | 是 |

换电脑或换浏览器：HTML 版本需重新导入，封面重新生成；服务配置可从模板改，或重新扫描导入。

## 关于 GitHub Pages

**不能用 GitHub Pages 直接运行本工具。** Pages 只托管静态文件，跑不了 `server.js`，也就无法启动本地进程。GitHub 在这里只当代码仓库用；其他电脑克隆后本地运行。

## 其他平台拉取

GitHub 作为主仓库。其他平台（Gitee、GitLab、内网 GitLab 等）按各自方式导入仓库地址即可：

- 公开仓库：直接填 GitHub HTTPS 地址做镜像/导入。
- 私有仓库：用带令牌的 HTTPS 地址，或配 SSH key。
- 只想用文件：GitHub 页面 `Code → Download ZIP`，解压后按上面步骤运行。

克隆命令：

```bash
git clone <仓库地址>
```

## 目录结构

```
html-version-manager/
├── index.html              前端页面
├── styles.css
├── app.js                  前端逻辑
├── server.js               本地后端：静态托管 + 服务管理 API
├── package.json            npm start 入口
├── README.md
├── .gitignore
├── vendor/
│   └── html2canvas.min.js
├── data/
│   └── services.example.json
└── test-projects/          示例项目，可删
```

## 日常提交

```bash
git add .
git commit -m "说明改动"
git push
```
