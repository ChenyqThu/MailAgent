# Teams Trouter 探针

验证能否通过 Teams 网页版使用的 Trouter 长连接收到新消息通知。独立脚本，不接入正式代码。
结论与背景见 `docs/plans/msteams-integration/trouter-probe-results.md`。

**运行前必须得到账号所有者同意**：脚本会读取 MailAgent 的 Teams 登录态，并在微软侧登记一个接收端点。

```bash
node --test scripts/dev/teams-trouter-probe/
```

上面是离线自测，不连接微软。真实运行：

```bash
electron scripts/dev/teams-trouter-probe/main.cjs --i-have-user-consent --out <日志.jsonl>
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `--minutes` | `20` | 运行时长，结束时注销端点 |
| `--drop-at-minute` | `8` | 第几分钟主动断线一次，`0` 为不测 |
| `--drop-seconds` | `30` | 断线多久后重连 |
| `--activity` | `inactive` | 向 Trouter 上报的活跃状态 |
| `--template` | `TeamsCDLWebWorker_2.6` | 注册模板 |

- 只接收：不发消息，不改已读，不发布在线状态，不注册来电接收。
- 日志只有事件类型、时间、消息 ID 和会话 ID 的哈希，没有正文、姓名、会话原始 ID 和令牌。
- 用 Ctrl+C 可以提前结束，同样会注销。强制杀进程时来不及注销，端点最多 1 小时后过期。
