# 在 Mac 上打 DMG

DMG 只能在 macOS 上生成。封装磁盘映像用的是系统自带的 `hdiutil`，Linux 云主机没有这个工具。在 Linux 上运行 `npm run pack:mac` 会以退出码 1 结束，并且不会留下 `.dmg` 文件。这不是构建失败后的半成品，而是故意停住。

本仓库当前没有附带 DMG。没有人在这台 Linux 环境里打出过安装包。

## 前置条件

- 一台 Mac
- Node.js 22
- Xcode Command Line Tools（提供 `hdiutil`）
- 仓库已克隆，并且依赖按锁文件安装

代码签名和公证不是这一步的必需项。要签名时，在本机钥匙串里准备好证书，或通过环境变量把证书交给 electron-builder。不要把证书、`.p12`、密码写进仓库。

常用变量（都留在本机，不提交）：

- `CSC_LINK`：证书文件路径或 base64
- `CSC_KEY_PASSWORD`：证书密码
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：公证

不设置这些变量时，electron-builder 会打出未签名的 DMG。未签名的包可以在自己的机器上打开，分发给别人时 Gatekeeper 会拦截。

## 命令

在仓库根目录：

```bash
npm ci
npm test
npm run build
npm run pack:mac
```

`npm run build` 会先编出领域包、网页和 API。`pack:mac` 只在 `darwin` 上调用 electron-builder，目标是 `dmg`。

产物在 `release/`，文件名类似 `Graphiti 共享记忆-0.1.0-arm64.dmg`（Intel Mac 则是 `x64`）。`release/` 已在 `.gitignore` 里，不要把 DMG 提交回仓库。

## 应用在做什么

DMG 里的应用启动后，只在 `127.0.0.1:4177` 拉起本控制台的 API，并让窗口打开这个地址。它不会监听 `0.0.0.0`，也不会自己打开 Relate 数据库。Graphiti 仍然是用户已经在 `127.0.0.1:8765` 上运行的那个进程。

窗口关闭时，应用会停掉自己启动的 API 进程。它不会按端口去结束那个共享的 Graphiti。

## 开发时打开窗口

先 `npm run build`，再在 `apps/desktop` 里执行 `npx electron .`。没有图形界面的机器不用做这一步。界面验收可以用 `npm run dev`，浏览器打开 `http://127.0.0.1:5173`。
