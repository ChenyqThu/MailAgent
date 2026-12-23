# MailAgent 官网（site/）

MailAgent 的**公开官网** —— 营销 Landing + 双语「101」使用指南。独立的 Astro 6 + Starlight 项目，与 `frontend/`（electron app）、Python 后端并列，同在 `main`。**与 `mail.chenge.ink/app`（CF Access 鉴权后的产品 app）是两套独立部署**：本站**已上线**为**不在 Access 后**的公开 Cloudflare Pages 项目 `mailagent-site` —— **[mailagent.chenge.ink](https://mailagent.chenge.ink)**。

## 技术栈

首页：Astro 组件加原生 TypeScript，动效用 Web Animations API，不带前端框架。文档站：Starlight 0.40（双语：sidebar/搜索 Pagefind/TOC/i18n）· Tailwind v3（PostCSS）。字体自托管（@fontsource）。

> 🔴 **Astro 6 不兼容 `@astrojs/tailwind`** —— Tailwind v3 走 `postcss.config.mjs` + `@tailwind` 指令，**勿重新引入 `@astrojs/tailwind`**。

## 命令

```bash
cd site
pnpm install
pnpm dev            # 本地开发（localhost:4321）
pnpm build          # 构建静态站 → dist/
pnpm astro check    # 类型闸（build 默认不 typecheck，提交前必跑）
pnpm preview        # 预览 dist/
pnpm check:tokens   # 校验 tokens.css 与产品 index.css 是否漂移
```

## 结构

```
src/
├─ content/
│  ├─ landing/{zh-CN,en}.yaml          # 首页全部文案，结构由 content.config.ts 校验
│  ├─ docs/{101,agent}/<slug>.md       # 101 文档（zh root）
│  └─ docs/en/{101,agent}/<slug>.md    # en（关键页，其余缺译自动 fallback 到 zh）
├─ components/landing/
│  ├─ HomePage.astro     # 首页，中英文共用
│  ├─ Hero.astro, hero.ts      # 首屏：信封变窗口的开场、助手的眼神、等着发的那封信
│  ├─ Window.astro, deck.ts    # 产品窗口和三张决策卡，规则与产品今日页一致
│  ├─ Bound.astro, bound.ts    # 「谨慎／主动」两档，规则与产品「放手程度」设置一致
│  └─ Bot.astro, bot.ts        # 助手形象：看、眨眼、眯眼、笑、摇头
├─ styles/landing.css    # 首页底座：颜色、字体、按钮
├─ styles/{tokens,global}.css          # 文档站样式
├─ layouts/Landing.astro # 首页布局（非 Starlight 主题）
└─ lib/i18n.ts
```

## 内容维护（markdown 驱动）

- **改文档**：编辑 `src/content/docs/...` 的 `.md`，dev 热更新 / build 重渲染。
- **改首页文案**：编辑 `src/content/landing/{zh-CN,en}.yaml`，不用动组件。大字是助手自己说的话，小字是旁人在介绍它；产品界面里的词照抄产品语言包。
- **加语言**：`astro.config.mjs` 加 locale + 建 `docs/<locale>/` 目录 + `landing/<locale>.yaml`。
- **改文档站主题色**：`tokens.css`（保持与产品派生关系，跑 `pnpm check:tokens`）。

## 部署（Cloudflare Pages）

✅ **已上线**：**[mailagent.chenge.ink](https://mailagent.chenge.ink)**（亦可 `mailagent-site.pages.dev`）。

静态输出（`output: 'static'`）。CF Pages 项目 **`mailagent-site`**（生产分支 `main`，公开、不在 CF Access 后）。发布 = 重建 dist 后直传：

```bash
cd site && pnpm build
npx wrangler pages deploy site/dist --project-name=mailagent-site
```

- 🔴 `wrangler pages deploy` 在无 TTY 的 shell 里**拒用 OAuth**（报 non-interactive）—— 需交互终端跑，或设 `CLOUDFLARE_API_TOKEN`。
- CF 部署/域名 token 存 `~/.config/cloudflare/mailagent-site.env`（**repo 外，勿入库**）。
- 自定义域 = proxied CNAME `mailagent.chenge.ink → mailagent-site.pages.dev`；DNS/域名操作走 custom API token（`Account·Pages:Edit` + `Zone·DNS:Edit` + `Zone:Read`，CF 的 OAuth token 不被 REST API 接受）。

## 设计与规划

首页的分镜、文案规则和剩余步骤 → [`../docs/plans/site-redesign/plan.md`](../docs/plans/site-redesign/plan.md)。
101 内容规格 → [`../.trellis/tasks/06-15-landing-page-101-redesign/`](../.trellis/tasks/06-15-landing-page-101-redesign/)。
