# MailAgent iOS

UIKit 写的真机小样，方案见 [docs/plans/ios-app](../docs/plans/ios-app/plan.md)。手机不直接收发邮件，所有内容都来自 Mac 上的 MailAgent，所以 Mac 要开着并打开远程访问。

## 装到手机

1. 复制 `Local.example.xcconfig` 为 `Local.xcconfig`，填签名团队和远程访问的域名。这个文件不提交。
2. 手机打开开发者模式，和 Mac 在同一个网络里。
3. 编译并安装，手机编号用 `xcrun devicectl list devices` 查：

```bash
cd ios && xcodebuild -project MailAgent.xcodeproj -target MailAgent -configuration Debug -sdk iphoneos SYMROOT=$PWD/build OBJROOT=$PWD/build/obj build
```

```bash
xcrun devicectl device install app --device <手机编号> ios/build/Debug-iphoneos/MailAgent.app
```

首次打开点「登录并连接」，在登录页输入邮箱和验证码。凭证存在手机的钥匙串里，到期后要重新登录。

## 目录

- `Core/`：请求、账户、数据结构、助手对话。界面只通过 `API` 取数据。
- `Demo/`：示例模式。拦下同样的请求，用虚构数据回答，界面代码和真实模式完全一样。
- `UI/`：各个页面。
- `App/Bench.swift`：调试版的启动参数，用来打开某一页、点按钮、测滚动帧率、保存画面。

## 检查

不用手机也能看界面，下面的命令把 App 编成一个 Mac 窗口：

```bash
ios/scripts/mac.sh -demo YES -open teams/1
```

手机上传同样的参数，要解锁屏幕。`-shot` 存下的画面在 App 的临时目录，用 `devicectl device copy from` 取回：

```bash
xcrun devicectl device process launch --device <手机编号> --terminate-existing -- ink.chenge.mailagent.ios -demo YES -open mail -shot mail
```
