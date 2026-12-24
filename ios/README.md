# MailAgent iOS

UIKit 写的真机小样，方案见 [docs/plans/ios-app](../docs/plans/ios-app/plan.md)。手机不直接收发邮件，所有内容都来自 Mac 上的 MailAgent，所以 Mac 要开着。

连接 Mac 有两种方式：

- **扫码直连**：正式版要用的方式。正式后端已经支持，代码在 `src/phone/`，桌面应用里还没有添加手机的页面。在那之前用一个单独的测试程序试，手机上看到的是虚构数据，见下面「试扫码直连」。
- **网页登录**：读正在用的 MailAgent，要先打开远程访问。

## 装到手机

1. 复制 `Local.example.xcconfig` 为 `Local.xcconfig`，填签名团队。这个文件不提交。
2. 手机打开开发者模式，和 Mac 在同一个网络里。
3. 编译并安装，手机编号用 `xcrun devicectl list devices` 查：

```bash
cd ios && xcodebuild -project MailAgent.xcodeproj -scheme MailAgent -destination 'generic/platform=iOS' -derivedDataPath build/dd -clonedSourcePackagesDirPath build/packages build
```

```bash
xcrun devicectl device install app --device <手机编号> ios/build/dd/Build/Products/Debug-iphoneos/MailAgent.app
```

用网页登录时，凭证存在手机的钥匙串里，到期后要重新登录。

## 传到 TestFlight

手机不在 Mac 旁边时用这个，手机用流量也能更新。App Store Connect 里已经建好 App 和内部测试组「自用」，组里开了自动分发，新版本处理完会自动推给组里的人。每次只要运行：

```bash
ios/scripts/testflight.sh
```

编号会自动加一，编译的中间文件传完就删。App 自带了加密库，每个新版本第一次出现「缺少合规证明」时，要在 App Store Connect 里回答加密问题。

## 试扫码直连

第一次先装依赖：

```bash
venv/bin/python -m venv ios/build/bridge-venv && ios/build/bridge-venv/bin/pip install -r ios/bridge/requirements.txt
```

启动后打开 http://127.0.0.1:8377 ，点「显示二维码」，用手机扫，再点「允许」：

```bash
ios/build/bridge-venv/bin/python ios/bridge/main.py
```

手机不在旁边时，把「复制配对链接」的内容发到手机上，在 App 里点「粘贴配对链接」。`--minutes 30` 可以把二维码的有效时间改长。

改了直连的代码，用一台假手机走一遍配对、冒用、读数据、流式回答和断开：

```bash
ios/build/bridge-venv/bin/python ios/bridge/check.py
```

## 目录

- `Core/`：请求、账户、数据结构、助手对话。界面只通过 `API` 取数据，`Link.swift` 是扫码直连。
- `Demo/`：示例模式。拦下同样的请求，用虚构数据回答，界面代码和真实模式完全一样。
- `UI/`：各个页面。
- `Avatar/`：助手形象的脚本和贴图，由下面「助手形象」的命令生成，不要手改。
- `bridge/`：直连的 Mac 端测试程序。`link.py` 负责配对、认设备和转发，`demo.py` 是虚构数据的后端。装上带「手机」设置页的桌面应用后就不再需要，可以删掉。
- `App/Bench.swift`：调试版的启动参数，用来打开某一页、点按钮、测滚动帧率、保存画面。

## 助手形象

形状、颜色、表情和动作都来自桌面版。升级素材库，或者改了桌面上的词表和动作表以后，重新生成一次：

```bash
node frontend/scripts/ios-avatar/build.mjs
```

忘记生成时，`frontend/tests/scripts/ios-avatar.test.ts` 会失败。

## 检查

不用手机也能看界面，下面的命令把 App 编成一个 Mac 窗口：

```bash
ios/scripts/mac.sh -demo YES -open teams/1
```

手机上传同样的参数，要解锁屏幕。`-shot` 存下的画面在 App 的临时目录，用 `devicectl device copy from` 取回：

```bash
xcrun devicectl device process launch --device <手机编号> --terminate-existing -- ink.chenge.mailagent.ios -demo YES -open mail -shot mail
```
