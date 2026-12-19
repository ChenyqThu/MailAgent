# Trouter 实时推送探针

- 状态：协议调研与离线自测已完成；**尚未用真实账号运行**，可行性未定。
- 脚本：`scripts/dev/teams-trouter-probe/`

## 1. 连接流程

Trouter 是 Teams 网页版的推送通道，接口没有公开文档。以下流程来自四个开源实现的代码：
[purple-teams](https://github.com/EionRobb/purple-teams)、
[rusty-teams](https://github.com/danieldaeschle/rusty-teams)、
[ost](https://github.com/RandyNorthrup/ost)、
[mautrix-teams](https://github.com/YourSandwich/mautrix-teams)。

| 步骤 | 做什么 | 备注 |
|---|---|---|
| 1. 换令牌 | 用登录态的刷新令牌向 `login.microsoftonline.com` 换 `ic3.teams.office.com` 的访问令牌 | 桥接层目前不换这个令牌 |
| 2. 连接 | `wss://go.trouter.teams.microsoft.com/v4/c`，带自选的端点 ID（`epid`） | 新流程一步连上；旧流程要先请求 `/v4/a` 和 `socket.io/1/`，purple-teams、ost 仍用旧流程 |
| 3. 认证 | 服务端发 `1::`，客户端回 `user.authenticate`，令牌放在消息里 | 服务端回 `trouter.connected`，带回调地址 `surl` |
| 4. 注册 | `POST https://teams.cloud.microsoft/registrar/prod/V2/registrations`，应用 `TeamsCDLWebWorker`，有效期 3600 秒 | 不注册就收不到推送 |
| 5. 上报活跃状态 | `user.activity`，值为 `active` 或 `inactive` | 见第 3 节的分歧 |
| 6. 接收 | `3:::` 帧，地址以 `/messaging` 结尾的是聊天事件，必须回 200 | 正文可能是 gzip 压缩 |
| 7. 心跳 | 每 30 秒发 `ping`；约 100 秒没有任何数据就判定断线 | 半开连接不会自己报错，必须有这条判断 |
| 8. 续期 | 40 分钟重新注册一次 | 有效期内续 |
| 9. 重连 | 用同一个端点 ID，退避 2 到 30 秒 | 服务端可能发 `trouter.message_loss`，表示离线期间丢了通知，客户端要自己补拉 |
| 10. 注销 | `DELETE .../registrations/{端点 ID}` | 没注销时按有效期过期 |

事件里有会话 ID（`conversationLink`）、消息 ID 和服务端时间（`originalarrivaltime`）。

## 2. 对账号的影响

| 项目 | 探针的做法 |
|---|---|
| 微软侧留下什么 | 一个接收端点，退出时注销，没注销成功则最多 1 小时后过期；登录日志里多一条令牌刷新记录 |
| 同事能否看到 | 不发消息、不改已读、不发布在线状态，预期看不到 |
| 来电 | 不注册来电接收（`SkypeSpacesWeb`、`NextGenCalling`），预期不影响响铃 |
| 登录态 | 只读打开加密文件；不申请新的刷新令牌，不写回 |
| 手机通知 | 默认上报 `inactive`，预期不影响；公开资料没有说明，需运行时观察 |
| 合规 | 使用未公开接口，与现有 Teams 接入性质相同 |

## 3. 公开实现的分歧

- **活跃状态**：ost 认为聊天推送只发给 `active` 端点；rusty-teams 默认 `inactive`。
- **注册模板**：rusty-teams 用 `TeamsCDLWebWorker_2.6`，ost 和 purple-teams 对工作账号用 `_2.1`。ost 记录过用错模板时注册成功却收不到消息。

因此「注册成功但没有通知」不能直接判为不可行，要先换这两项再试。

## 4. 实测结果

未运行。需要账号所有者同意后补充：是否收到通知、延迟、断线重连表现、会话 ID 能否对上本地库。

## 5. 接入方式（倾向方案，待实测后定）

推送只当作「立即跑一次增量同步」的信号，不直接入库：

- 桥接层持有长连接，只对外给出「有变化」和会话 ID，不转发正文。
- `TeamsSyncWorker._wait_for_next_cycle` 每 2 秒已检查一次状态，收到信号就提前结束等待。
- 断线、注册失败或收到 `message_loss` 时，按现有间隔轮询，并立即补跑一次。

接入前要改的现有约束（`m1-frozen-contracts.md` §1.5）：凭证主机白名单增加 `*.trouter.teams.microsoft.com`；令牌刷新增加 `ic3.teams.office.com`；给信号加最小间隔，避免活跃群聊用光每分钟 30 次的额度。
