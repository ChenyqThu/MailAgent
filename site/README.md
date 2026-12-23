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
│  ├─ Agent.astro, agent.ts    # 助手：素材来自 bloub，和产品的 agent 头像是同一套
│  ├─ follow.ts                # 滚动：助手跟着走、视差、每屏的时间
│  ├─ looks.ts, wardrobe.ts    # 换装：画法、形状、颜色，以及跟着颜色变的整页底色
│  ├─ Perch.astro              # 助手在每一屏的停靠位
│  ├─ Hero.astro … Morning.astro   # 七屏，一屏一个文件，同名 .ts 是这一屏的动作
│  └─ *Panel.astro, Window.astro   # 每屏里的产品画面，产品界面改版时只改这些
├─ styles/landing.css    # 首页底座：字体、按钮、每一屏共用的骨架和层级
├─ styles/{tokens,global}.css          # 文档站样式
├─ layouts/Landing.astro # 首页布局（非 Starlight 主题）
└─ lib/i18n.ts
```

## 内容维护（markdown 驱动）

- **改文档**：编辑 `src/content/docs/...` 的 `.md`，dev 热更新 / build 重渲染。
- **改首页文案**：编辑 `src/content/landing/{zh-CN,en}.yaml`，不用动组件。大字是助手自己说的话，小字是旁人在介绍它；产品界面里的词照抄产品语言包。
- **加一屏**：最外层写 `data-scene`（名字）和 `data-ground`（底色），里面放一个 `<Perch />`、一个 `data-copy`（文字）、一个 `data-panel`（面板）。助手夹在底色和面板之间，所以这几层外面不能再套 `sticky`、`transform` 这类会自成一层的样式。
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

## 第三方素材

助手的脸和绒毛来自 [bloub](https://www.npmjs.com/package/@meowsora/bloub)（MIT），许可全文在 `public/licenses/bloub.txt`，随站点一起发布。版本跟 `frontend/` 用的 `@meowsora/bloub-react` 保持一致。

## 设计与规划

首页的分镜、文案规则和剩余步骤 → [`../docs/plans/site-redesign/plan.md`](../docs/plans/site-redesign/plan.md)。
101 内容规格 → [`../.trellis/tasks/06-15-landing-page-101-redesign/`](../.trellis/tasks/06-15-landing-page-101-redesign/)。
