# MailAgent

**以邮件为起点的个人 AI 工作台。**

MailAgent 把邮件、日历、事项、联系人与资料收进同一台本机工作台，让一组有名字、有边界的 AI Agent 替你读信、跟进、起草、整理。只有需要你拍板的事，才会来到面前；每一步，都能追溯到原文。

[官网](https://mailagent.chenge.ink) · [使用指南](https://mailagent.chenge.ink/101/overview/) · [下载最新版](https://github.com/ChenyqThu/MailAgent/releases/latest) · [English](https://mailagent.chenge.ink/en/)

---

## 它能做什么

**今日与邮件**
今日把当天需要你过问的事收在一页：等你拍板的审批、今天的会、待回邮件、临期事项，以及 agent 刚交出的成果。每封邮件入库即被读完——类别、优先级、一句话摘要、下一步动作与回复草稿，以结构化字段写进邮件本身。本地全文索引覆盖正文与附件，支持中文子串与字段语法。

**事项**
把一件要推进的事变成对象：背景与目标、行动项、干系人、往来邮件、会议与文件，都在同一页。行动项可以派给 agent 执行；跟进 Agent 替你盯着进展，但只提案，由你逐条采纳。

**人与时间**
通讯录从往来邮件与会议为每个人建档，按邮箱归并成人；AI 画像句句带出处。日历把邮箱日程、事项截止与 agent 排程叠在一张表上，拖动即可改期。

**资料库**（macOS）
邮件附件、对话附件、agent 写下的文档与挂载的本机文件夹，汇成一棵文件树。文件留在原处，每次写入留快照；语义检索在本机运行，agent 的写入范围由服务端强制。

**Agent 团队**
主 Agent 有自己的名字与头像。自定义 Agent 按定时、新邮件、日程变化、会前等触发器醒来，按能力卡授予的权限做事，每次执行都留下完整记录。报告 Agent 生成日报、周报、月报，统计由代码计算。群聊（Labs）让几位 Agent 在同一个群里接力。

**对话与连接**
在任何页面唤起主 Agent，`@` 邮件、事项、资料或其他 Agent；模型可在 18 家服务商之间自由选择。还可以通过 MCP 接入 Notion、Jira、GitHub 等外部服务（Labs），在飞书私聊里对话并用按钮审批，或用按权限签发的密钥把收件箱能力交给你自己的 agent。

## 设计原则

- **本地优先**：邮件正文、附件、索引与文件存在本机，SQLite 是唯一的事实来源；Notion 只是可选镜像。
- **有边界**：每个工具都有审批档位（免审批 / 需批准 / 禁用）。发送邮件、执行命令、安装技能、修改 Agent 始终需批准；写入范围由服务端判定，不由 agent 自己决定。
- **可追溯**：摘要、画像与报告里的结论都能点回原文；报告中的数字与链接由代码回填，模型给出的编号会被校验。
- **人只管例外**：可逆的日常操作交给 agent，需要判断的事汇总到今日与通知中心。

## 下载与安装

从 [GitHub Releases](https://github.com/ChenyqThu/MailAgent/releases/latest) 下载最新版本：

| 平台 | 安装包 | 要求 |
|---|---|---|
| macOS | `.dmg` | macOS 12 及以上，Apple 芯片 |
| Windows | `.exe` | x64 |

桌面 App 内置后端服务，装好即可使用，之后在应用内自动更新。首次启动时，向导会引导你：

1. **选择邮件后端**：DavMail（经 IMAP / SMTP / CalDAV 桥接 Exchange 与 Microsoft 365），或 Windows 上直接使用本机 Outlook（Windows 版暂不提供日历）；
2. **连接 Notion**（可选）：一键授权，自动复制数据库模板；
3. **配置模型**：添加你自己的模型服务商与密钥。

完整步骤见使用指南的 [安装桌面 App](https://mailagent.chenge.ink/101/install-app/) 与 [首次配置](https://mailagent.chenge.ink/101/onboarding/)。

> [!IMPORTANT]
> 桌面 App 内置的 DavMail 走 Microsoft Graph，不受 EWS 关停影响。自己另外运行、还在用 EWS 的 DavMail 需要更换：微软自 2026 年 10 月 1 日起默认阻断 EWS，2027 年 4 月 1 日完全退役。换法与 `O365Graph` 配置见 [用 DavMail 接入企业邮箱：EWS 关停与 Graph 迁移说明](https://mailagent.chenge.ink/101/davmail-setup/#ews-关停与-graph-迁移说明)。

## 从源码运行

**后端**（Python 3.9+，推荐 3.11+）：

```bash
git clone https://github.com/ChenyqThu/MailAgent.git
cd MailAgent
python3 -m venv venv && source venv/bin/activate
pip install -e ".[cli,dev]"     # 安装后端与 mailagent 命令行
cp .env.example .env            # 硬必填只有 USER_EMAIL，其余见文件内注释
python3 main.py                 # 同步服务（等价于 mailagent serve）
mailagent serve-api             # 本机 API，默认 127.0.0.1:8200
```

**桌面前端**（Electron，pnpm）：

```bash
cd frontend
pnpm install
pnpm dev
```

开发模式下，桌面 App 不托管后端进程，需要先按上面的方式启动两个后端服务。打包前自检可运行 `node frontend/scripts/packaging-preflight.mjs`（发布流水线见 [`.github/workflows/`](./.github/workflows/)）；命令行用法见 [官网命令组参考](https://mailagent.chenge.ink/agent/commands/)（或运行 `mailagent --help`）。

## 架构概览

```
邮件后端（DavMail · 本机 Outlook · AppleScript 备用）
        │  取信 / 回写
        ▼
SQLite：邮件正文与附件的唯一来源 · FTS5 全文索引 · 事项 · 通讯录 · 通知
        │                                     └──▶ Notion（可选镜像）
        ├─ Python 服务：同步、分类、报告、事项、通讯录、资料库、日历
        └─ 内嵌 AI Gateway：对话、工具与审批、自定义 Agent
                │
     桌面 App（macOS / Windows）· 远程网页 · 飞书 · MCP
```

已读、旗标这类状态修改先写入 SQLite，再由后台异步派发到邮件服务器与 Notion；AppleScript 路径始终保留，作为紧急回切。

## 文档

- **使用者**：[官网使用指南](https://mailagent.chenge.ink/101/overview/)，按「开始使用 → 每天的工作 → 工作对象 → AI 与 Agent → 连接与远程」组织；故障排查与数据库恢复见 [故障排查 FAQ](https://mailagent.chenge.ink/101/troubleshooting/)。
- **开发者与自动化**：[Agent 与 CLI 指南](https://mailagent.chenge.ink/agent/overview/)（含 [命令组参考](https://mailagent.chenge.ink/agent/commands/)、[搜索 DSL](https://mailagent.chenge.ink/agent/search-dsl/)、[运维巡检](https://mailagent.chenge.ink/agent/ops/)），以及仓内 [`AGENTS.md`](./AGENTS.md)、[`docs/cli-schema/`](./docs/cli-schema/) 与 [`tests/config/`](./tests/config/)。
- **官网源码**：[`site/`](./site/)（Astro + Starlight，部署在 Cloudflare Pages）。

## 许可证

MailAgent 以 [GNU General Public License v3.0](./LICENSE) 发布。你可以自由使用、修改和再分发；分发修改后的版本时，须以同一协议公开源代码。
