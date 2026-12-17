# HQLINK_WEB · 红旗LINK 网页版

把「红旗LINK」搬到浏览器里：液态玻璃主题、3D 车模、车辆状态、远程控制、驾驶数据、停车拍照与云端资料同步。前端为原生 HTML / CSS / JS，后端是零依赖 Node.js 服务，通过 mTLS、证书指纹固定与动态签名直连红旗官方网关。

> 本项目为非官方开源项目，与一汽红旗无隶属或合作关系。所有商标、车型名称归其权利人所有。

[![下载最新 APK](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD%E6%9C%80%E6%96%B0%20APK-v0.0.0.19-C8102E?style=for-the-badge&logo=android&logoColor=white)](https://github.com/z915088581/HQLINK_APP/releases/download/v0.0.0.19/HongqiLINK-0.0.0.19.apk)

## 界面预览

| 登录页 | 爱车页 | 3D 车模 |
| --- | --- | --- |
| ![登录页](docs/screens/login.png) | ![爱车页](docs/screens/home.png) | ![3D 车模](docs/screens/car3d.png) |

| 驾驶数据 | 停车拍照悬浮卡片 | 停车照片查看器 |
| --- | --- | --- |
| ![驾驶数据](docs/screens/drive.png) | ![停车拍照悬浮卡片](docs/screens/parking.png) | ![停车照片查看器](docs/screens/parking-viewer.png) |

## 功能

- 账号：红旗智联官方短信验证码登录；`HQ1.` 同步码 / 二维码多设备同步登录（同步安全码与 VIN，导入时校验同账号手机号后 4 位）；多账号 VIN 自动解析与隔离
- 车辆状态：车门、车锁、车窗、天窗、后备箱、胎压、油量、续航、位置、在线状态等
- 远程控制：解锁、锁车、寻车、闪灯、后备箱、空调、远程启动、座椅加热、车窗 / 天窗等（以车型配置与官方接口权限为准），并轮询指令执行结果
- 服务安全密码：6 位控车安全码按账号保存在本机，并随 `HQ1.` 同步码同步到新设备；**修改 / 重置安全码会向绑定手机号发送官方短信验证码并调用官方 `resetPinCode` 接口同步修改**
- 停车拍照：最多上传 9 张，不强制传满；支持 JPG / PNG / WebP / GIF；上传后在爱车页右下角悬浮展示，可全屏翻页查看与删除；照片持久化保存在服务端 `parking/` 目录
- 驾驶数据：驾驶评分、周 / 月 / 年 / 累计统计、历史行程与行程详情
- 3D 车模：本地 `h5.glb` 加载、车漆切换、车辆状态联动；内置 2D 展车图与 360° 环视帧
- 云端资料：昵称、简介、头像读取与修改
- 联机能力：局域网扫码联机（`HQNET.` 联机码）；也支持将 `server.mjs` 部署到自建 NAS / 云主机作为 HTTPS 中转
- 宽屏适配：≥760px 自动切换为居中「手机舞台」布局，手机 / 平板宽度保持移动端排版

## 技术栈

- 后端：Node.js 18+ 零依赖 `server.mjs`（静态托管 + `/api/hq/*` 官方网关代理，mTLS 客户端证书、网关叶子证书指纹固定、`atsCode` 动态签名、登录态转发、控车轮询、停车照片存储）
- 前端：原生 JavaScript / CSS / HTML，液态玻璃视觉主题
- 3D：Three.js + GLTFLoader + `h5.glb`
- 二维码：`vendor/qrcode.js`（qrcode-generator）、`vendor/jsQR.js`、`vendor/qrimg-dec.js`
- 协议与 Android 版 [HQLINK_APP](https://github.com/z915088581/HQLINK_APP) 对齐

## 快速开始

环境要求：Node.js 18 或更高版本。

```powershell
# Windows
双击「启动网页版.bat」

# 或终端运行
node server.mjs                 # 默认 http://localhost:8787，自动打开浏览器
node server.mjs --no-open       # 不自动打开浏览器
$env:PORT=9000; node server.mjs # 更换端口
```

```bash
# Linux / macOS
node server.mjs --no-open
PORT=9000 node server.mjs --no-open
```

登录页两种进入方式：

- **在线模式**：输入手机号 + 短信验证码，经本机服务代理到红旗官方网关（需要配置证书，见下文）
- **体验模式**：点击「先逛逛 · 体验模式（演示数据）」，不登录、不联网也能体验全部界面与控车交互（数据为本地模拟，保存在浏览器 `localStorage`）

### 配置证书

在线登录与控车依赖以下两个文件：

- `certs/client.p12`：官方网关 mTLS 客户端证书（默认口令 `car123`，如不同请修改 `server.mjs` 中的 `P12_PASS`）
- `certs/pinned_leaf.der`：网关叶子证书，用于指纹固定校验

出于安全与版权考虑，**开源仓库不附带上述证书文件**。请使用合法途径获得的证书放入 `certs/` 目录；缺失证书时服务仍可启动并托管前端，但 `/api/hq/ping` 返回 `cert:false`，在线模式不可用，只能使用体验模式。

### 手机 / 平板访问（同一 Wi-Fi）

服务监听 `0.0.0.0`，启动后终端会打印局域网地址；手机浏览器打开即可。首次启动如弹出防火墙提示，请允许「专用网络」。

### 可选：云端中转 / 在线托管

`server.mjs` 可以直接运行在自建 NAS 或云主机上，并放在 HTTPS 反向代理之后（例如把 `/hqapi/` 反代到 `127.0.0.1:8787/`）。此时前端可作为纯静态页面托管在任意 HTTPS 站点：在 `index.html` 中 `bridge-web.js` 之前声明

```html
<script>window.__HQ_PUBLISHED__ = true; window.__HQ_CLOUD_BASE__ = 'https://your-relay.example.com/hqapi';</script>
```

即可通过 `window.__HQ_CLOUD_BASE__ + '/api/hq/*'` 调用自建中转服务，手机端无需电脑开机。停车场照片目录可通过环境变量 `PARK_DIR` 指定。

## 目录结构

```text
HQLINK_WEB/
├─ server.mjs               # 零依赖 Node 服务：静态托管 + 官方网关代理 + 停车照片存储
├─ package.json
├─ 启动网页版.bat            # Windows 双击启动脚本
├─ certs/
│  └─ README.md             # 证书放置说明（client.p12 / pinned_leaf.der 不入库）
├─ public/
│  ├─ index.html            # 页面入口
│  ├─ style.css / web.css   # 液态玻璃主题与网页版补充样式
│  ├─ app.js                # 业务逻辑
│  ├─ bridge-web.js         # window.HQ 的 Web 实现：在线 API 代理 + 本地演示模式
│  ├─ web-ext.js            # 体验模式入口、轻提示、file:// 打开引导
│  ├─ car3d.js / three.min.js / GLTFLoader.js
│  ├─ h5-glb-data.js / glb-inline.js / h5.glb
│  ├─ car360.js / car360/ / h360/ / cities.js
│  ├─ vendor/               # qrcode.js / jsQR.js / qrimg-dec.js
│  └─ img/                  # 静态素材
├─ docs/screens/            # README 界面预览图
├─ LICENSE
├─ NOTICE
└─ README.md
```

## 开源说明与已知差异

- 开源版本已移除个人手机号、个人 VIN、私有云端域名与本地环境路径；`DEFAULT_VIN` 仅作为占位符，实际登录后会按账号自动解析默认 VIN
- 登录态与车辆数据保存在浏览器 `localStorage`（键 `hqweb_session_v1`），经服务端转发时不在服务端落盘；体验模式演示数据保存在本机；停车照片保存在服务端 `parking/` 目录
- 必须运行后端服务才能在线登录 / 控车；直接以 `file://` 打开 `public/index.html` 仅能使用体验模式
- 不支持摄像头扫码：同步登录请使用相册图片识别或直接粘贴同步码
- 修改 / 重置安全码依赖账号绑定手机号接收官方短信验证码；不同账号的 VIN 与安全码互不共用
- 官方接口可能随客户端升级调整；车辆远程控制存在风险，请在确保安全的前提下使用

## 开源协议

除非另有说明，本项目源码采用 [MIT License](LICENSE) 开源。

- `public/h5.glb`、`public/car360/`、`public/h360/` 等车型渲染素材仅用于学习交流，版权归原权利人所有，不在 MIT 协议覆盖范围内（详见 `NOTICE`）
- 第三方库 Three.js、GLTFLoader、qrcode-generator、jsQR 遵循各自许可证

## 免责声明

本项目仅用于学习、研究与个人用车辅助，不得用于商业用途或非法用途。使用本项目产生的一切后果由使用者自行承担；车辆远程控制功能存在风险，请在确保安全的前提下使用。