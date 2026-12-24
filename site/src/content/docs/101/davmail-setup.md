---
title: 用 DavMail 接入企业邮箱（推荐）
description: 公司邮箱是 Exchange / Microsoft 365 时，在 App 里一键装好 DavMail 并登录公司账号；登录过期怎么恢复；以及自己另外运行 DavMail 的人怎么接进来。
---

如果你的邮箱是**企业 Exchange / Microsoft 365**，我们推荐用 **DavMail** 作为 MailAgent 的邮件源。DavMail 已经内置在 App 里：点一次按钮装好，再登录一次公司账号就能用，不需要敲命令，也不用改配置文件。macOS 和 Windows 的步骤一样。

邮箱已经在 Mail.app（macOS）或经典版 Outlook（Windows）里登录好、用着也够用的话，不需要这一页，直接看[应用内首次配置](/101/onboarding/)。

## 在 App 里装好并登录

第一次打开 App 时，在配置向导里就能做完。已经在用 MailAgent、想换成 DavMail 的，到 **设置 → 账户与同步 →「邮件账户与连接」**，把邮件源选成「DavMail」，在「内置 DavMail」卡片里做同样的事。

### 第 1 步：选 DavMail

在「选择邮件源」这一步选「DavMail」，读完说明，勾上「我已了解这两种接入方式的前提与合规要求」。

到了「连接 Notion 与邮箱」这一步，「部署方式」保持「内置一键部署」，再填上你的公司邮箱地址。

### 第 2 步：选接入方式，点一键部署

「Microsoft 365 接入方式」有两种：

| 接入方式 | 适合谁 | 要注意什么 |
|---|---|---|
| **官方 Microsoft 365 接入** | 公司邮箱长期使用 | 用的是微软正式开放的接口，公司可能要求 IT 管理员先批准 |
| **Outlook 桌面模拟（免 IT 审批）** | 个人先试一试 | 不需要管理员批准，但可能不符合公司的 IT 规定 |

选好后点「一键部署并启动 DavMail」。DavMail 需要 Java 11 或更高版本，电脑上没有的话，打开「自动下载 Java」，部署时会顺带下载一份，只给 DavMail 用。

状态变成「运行中」，就可以登录了。端口、加密密钥这些都由 App 自动设好，不用管。

### 第 3 步：登录公司账号

1. 点「在浏览器中打开登录页」，用公司账号登录，该做的二次验证照常做。
2. 登录完，浏览器会停在一个空白页，或者提示「无法打开」。这是正常的，不用等它加载。
3. 复制浏览器地址栏里的**完整地址**，粘贴到 App 的「回调地址」里，点「完成认证」。
4. 看到「授权并验证成功」，就可以点「开始同步」了。

:::tip[地址栏里看不到 `code=`]
先按 `F12` 打开浏览器的开发者工具，切到 Network（网络）面板，再重新登录一次。登录完找到最后一个红色的失败请求，复制它的完整 Request URL，粘贴到「回调地址」里。
:::

登录链接大约 10 分钟内有效。过了时间就点「重新获取链接」，再登录一次。

### 第 4 步：选要同步的文件夹

收件箱和发件箱默认同步。你在 Outlook 里建过的其他文件夹，可以在这一步勾上，也可以先跳过，之后到 **设置 → 账户与同步 →「文件夹」** 里改。

## 平时在哪里管理

都在 **设置 → 账户与同步 →「邮件账户与连接」** 的「内置 DavMail」卡片里：看它是不是「运行中」，启动、重启、停止，或者换一个账号登录。App 开着的时候，DavMail 会跟着运行；它意外退出时，App 会自动把它拉起来。

同一分组的「文件夹」页里，「每个文件夹最多读取」默认是 500 封，意思是每个文件夹只读最近的 500 封。数字调大能读到更早的邮件，但每次同步会变慢。已经存到本机的邮件不受影响。

## 登录过期了怎么办

公司账号的登录有有效期，多久由公司的策略决定。App 默认按 30 天估算，快到期时会提醒你。

过期之后收不到新邮件，已经同步的邮件不受影响。恢复的办法是重新登录一次：在 **设置 → 账户与同步 →「邮件账户与连接」** 里展开「重新配置 / 更换授权账号」，按上面第 3 步再走一遍，邮件同步会自动继续。

如果管理员把你的设备移出了公司，之前的登录会立刻作废，同样要重新登录。

## DavMail 是什么，为什么推荐它

DavMail 是一个开源的小程序，在你的电脑上运行。它把微软邮箱的接口翻译成通用的收信、发信和日历协议，MailAgent 通过它收发邮件、读取日程，不再依赖 Mail.app 这个窗口。

| 维度 | DavMail | AppleScript（Mail.app） |
|---|---|---|
| **取信速度** | 单封约 236 毫秒 | 单封约 1 秒 |
| **依赖的 App** | 不需要打开 Mail.app | Mail.app 要登录好邮箱并保持运行 |
| **带格式的回复全部** | 正常可用，对方在 Outlook 里能看到它折进原对话 | 格式和对话折叠都不稳定 |
| **同步其他文件夹** | 支持 | 不支持 |
| **日历** | 能读公司邮箱里的完整日历（仅 macOS 版） | 只有邮件里收到的会议邀请 |
| **系统权限** | 几乎不需要 | 需要完全磁盘访问和自动化 |

想换回去随时可以：在同一个设置页把邮件源改成「Mail.app」（Windows 上是「Outlook（本机）」），再重启后台服务。

## 自己另外运行 DavMail（给已有部署和从源码运行的人）

:::caution[用 App 内置 DavMail 的人不需要这一节]
下面只适合两种情况：你已经有一个自己维护的 DavMail，或者你[从源码运行后端](/101/install-backend/)，没有桌面 App 的界面。
:::

### 准备 DavMail

从 [davmail.sourceforge.net](https://davmail.sourceforge.net/) 下载 DavMail。请用 6.8 以上的版本，更早的版本只能走已经被微软阻断的 EWS。电脑上还要有 Java 11 或更高版本。

找一个目录放配置，下面用 `/绝对路径/davmail` 代表它。在里面新建 `config/davmail.properties`：

```properties
# 走 Microsoft Graph
davmail.mode=O365Graph
davmail.authentication=O365Manual
davmail.graph.deltaSync=false
davmail.oauth.tokenFilePath=/绝对路径/davmail/token/token.dat

# Outlook 桌面端的公开 client_id，只适合个人试用
davmail.enableOidc=false
davmail.oauth.clientId=d3590ed6-52b3-4102-aeff-aad2292ab01c
davmail.oauth.redirectUri=urn:ietf:wg:oauth:2.0:oob

# 只监听本机
davmail.bindAddress=127.0.0.1
davmail.allowRemote=false
davmail.imapPort=1143
davmail.smtpPort=1025
davmail.caldavPort=1080
davmail.ldapPort=0
davmail.popPort=0
davmail.smtpStartTls=false
davmail.imapStartTls=false

davmail.server=true
davmail.disableUpdateCheck=true
davmail.logFilePath=/绝对路径/davmail/logs/davmail.log
```

公司已经批准了自己的应用时，把 `davmail.enableOidc` 改成 `true`，再把 `clientId`、`redirectUri` 换成公司应用的值，并加上 `davmail.oauth.tenantId`。

注释必须单独占一行。写成 `davmail.imapPort=1143  # IMAP`，后面的文字会被当成端口的一部分，端口解析失败。

### 让 DavMail 常驻

用 PM2 守护 `java` 进程，崩溃了会自动拉起：

```bash
pm2 start "$(which java)" --name davmail-poc -- \
  -Xmx512M -jar /绝对路径/davmail/davmail.jar \
  /绝对路径/davmail/config/davmail.properties

pm2 save        # 保存进程列表
pm2 startup     # 按提示执行一次，开机自启
```

改过 `davmail.properties` 之后，用 `pm2 restart davmail-poc` 重启它。

### 让 MailAgent 连上它

**桌面 App**：首次配置时，「部署方式」选「连接已有外部 DavMail」；已经在用的，到 设置 → 账户与同步 →「邮件账户与连接」，展开「改用外部自建 DavMail」，点「切换为外部自建 DavMail」。然后核对地址、端口和加密密钥。DavMail 不在默认位置时，还要在[数据目录](/101/updates/#数据在哪里)的 `.env` 里加一行 `DAVMAIL_ROOT=/绝对路径/davmail`，App 才找得到它的配置文件。

**从源码运行**：在仓库根目录的 `.env` 里写：

```bash
MAILAGENT_BACKEND=davmail
USER_EMAIL=your@company.com
DAVMAIL_POC_CIPHER_KEY=任意一串固定字符串
DAVMAIL_IMAP_PORT=1143                # 三个端口与 davmail.properties 一致
DAVMAIL_SMTP_PORT=1025
DAVMAIL_CALDAV_PORT=1080
DAVMAIL_ROOT=/绝对路径/davmail
```

然后 `pm2 restart mail-sync`。

加密密钥可以随便起，但定下来就不要再改。DavMail 用它加密保存登录信息，密钥对不上就解不开，日志里会报 `BadPaddingException`，只能重新登录。

### 登录与重新登录

桌面 App 用户在 设置 → 账户与同步 →「邮件账户与连接」的「Exchange 账户登录」一行点「重新认证」，之后和上面第 3 步一样。

没有桌面 App 时用命令行。第二条命令会写入登录信息，需要先设好 `MAILAGENT_CLI_API_KEY`，见[鉴权契约](/agent/auth/)：

```bash
mailagent -o json davmail auth-start                     # 打印登录链接，在浏览器里打开
echo "<回调地址>" | mailagent -o json davmail auth-complete   # 贴回登录后的完整地址
```

日志里出现 `AADSTS700003`，说明设备被移出了公司，自动续期救不回来，重新登录一次即可。

### 确认 DavMail 在跑

```bash
nc -zv 127.0.0.1 1143                                # 收信端口，期望 succeeded
nc -zv 127.0.0.1 1025                                # 发信端口，期望 succeeded
tail -n 30 /绝对路径/davmail/logs/davmail.log          # 不应有认证错误
mailagent admin health -o json | jq .data.healthy    # 期望 true
```

## EWS 关停与 Graph 迁移说明

EWS 是微软邮箱的旧接口。按微软公布的时间表，Exchange Online 从 2026-10-01 起默认阻断 EWS，2027-04-01 完全关停。

- **用 App 内置的 DavMail**：不受影响，它走的是新接口 Microsoft Graph。
- **用 Mail.app 或本机 Outlook**：不受影响，这两种邮件源不经过 DavMail。
- **自己另外运行 DavMail**：看一眼 `davmail.properties`。`davmail.mode` 是 `O365Manual` 或其他非 `O365Graph` 的值，说明还在走 EWS，要换。

换的步骤：

1. 把 DavMail 升级到 6.8 以上。
2. 按上面的配置改好 `davmail.mode`、`davmail.authentication` 和 `davmail.enableOidc`。`davmail.authentication` 一定要写，漏掉它登录会失败。
3. 重启 DavMail，再重新登录一次。新旧接口的登录信息不通用，换回去也要重新登录。

本机已有的邮件不用重新同步。

`davmail.enableOidc=false` 时要多留意一点：有的 DavMail 版本续期时会换回旧接口的登录信息，表现是登录约一小时后失效、`token.dat` 被清空。遇到这种情况，换成 App 内置的 DavMail 最省事。想先试新版本，请给它单独的端口和单独的 `tokenFilePath`，不要动正在用的那份。

## 接下来

邮箱连好之后，回到 **[应用内首次配置](/101/onboarding/)** 接着往下走：接入模型服务，按需打开其他功能。

---

> 深入了解：[（开发者）从源码运行后端](/101/install-backend/) · [运维 / 健康检查](/agent/ops/)
