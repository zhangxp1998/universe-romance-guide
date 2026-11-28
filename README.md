# 宇宙浪漫指南独立版

《宇宙浪漫指南》的独立房间服务、主持人和玩家页面适配层。主持人可建房、分配角色和推进章节；玩家通过 SSE 接收当前场景、进度和线索。房间状态保存在本地 JSON 文件中，不使用嘿哈的房间服务或 GoEasy。

本仓库只包含独立版代码。它不包含原《嘿哈打本商家端》的解包文件及素材；构建时需自行提供该小程序的解包目录。网页运行时使用 [wx-browser-shim](https://github.com/zhangxp1998/wx-browser-shim)，通过 `HEYHA_SHIM_ROOT` 指向已有的 checkout。该仓库目前为私有仓库，因此公开克隆本仓库本身不足以启动网页运行时。

## 构建与运行

需要 Node.js 22 或更新版本，以及包含 `pages/index/dm.js` 的解包目录。

```sh
node build-package.mjs /path/to/decompiled/merchant-package ./package
HEYHA_SHIM_ROOT=/path/to/wx-browser-shim \
HEYHA_PACKAGE="$PWD/package" \
HEYHA_STATE_FILE="$PWD/state/rooms.json" \
PORT=8000 node server.mjs
```

打开 `http://localhost:8000/` 建房或加入房间。`/app` 加载主持人控制台和玩家剧情页面。房间号是六位数字；主持人和玩家各有随机令牌，服务端仅允许主持人修改进度，玩家只能提交自己的角色答案和消息。状态文件以 `0600` 权限写入。

`build-package.mjs` 会复制解包目录、接入本地房间传输、移除原账号门槛，并补上原包引用但缺失的玩家等候页。它也会用玩家包内已有的小指南原文替换控制台发送的占位离别信。原始解包目录不会修改。

服务端优先从构建包的 `.wxshim-catalog-release.json` 读取小程序 AppID；如果包里没有该元数据，可设置 `HEYHA_APPID` 环境变量。

主持人发布线索 1/2 后，玩家可在等候页和大厅的信息词条库查看；状态文件会保留两阶段线索。服务端只保留各角色的最新场景、进度、线索和答案。SSE 重连时仅发送比客户端已处理序号更新的场景快照，不重放断线期间的控制消息。一次性消息仅在线实时送达。

`heyha-universe.service` 是 VPS 的 systemd 用户服务模板；其中的路径需与实际部署位置一致。
