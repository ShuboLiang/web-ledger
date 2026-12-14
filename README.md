# 轻账 Web

一个本地优先、面向商业化演进的专业记账工作台。后端使用 NestJS 模块化单体架构，前端使用 React + TypeScript 的独立多页面工作区，AI 由受限账本工具驱动。

完整的用户功能、数据规则、接口、部署能力和未实现边界请查看 [功能说明.md](./功能说明.md)。

## 技术架构

- 后端：NestJS 11、TypeScript、模块化 Controller/Service/Infrastructure 分层。
- 前端：React 19、Vite、TypeScript、Ant Design 6，统一使用 Ant Design 设计令牌和响应式应用框架。
- 数据交互：TanStack Query；账目工作区使用 Ant Design Table 的服务端分页、排序、筛选与多选能力。
- 表单与反馈：Ant Design Form、Drawer、App 消息上下文与图标组件。
- 图表与 AI 界面：Ant Design Charts；Ant Design X Conversations、Bubble、Sender；支持 Markdown 渲染和路由级代码拆分。
- 数据：PostgreSQL 17、Prisma ORM、版本化迁移、审计日志；正式数据与容器生命周期分离。
- 认证：用户名密码注册登录、PostgreSQL 持久会话、HttpOnly Cookie 和逐用户数据隔离。
- AI：Pi SDK 仅位于 AI 基础设施层，通过账本工具访问领域能力。

## 已实现

- “账目 → 购物计划”：保存物品、预计单价、数量及备注，自动计算各项小计、待购总价与清单总价，支持编辑、删除、标记已购买及恢复待购。清单按用户隔离，购买标记不自动生成支出。升级时先运行 `npm run db:migrate`，再构建并重启应用。

- 日、周、月、年支出总计；周周期为周一至周日。
- 日、周、月、年的一级分类与二级分类金额、占比饼图。
- 历史统计入口可跳转任意日期或年份，并同步查看对应日、周、月、年统计。
- 账目明细按月份筛选并以每页 20 条分页展示。
- 明细支持项目、备注、分类搜索以及一级分类筛选。
- 支持在明细中直接编辑账目；删除使用独立确认窗口并自动重算统计。
- 汇总卡片可直接联动对应周期的分类占比，侧栏会同步标记当前工作区域。
- 近 14 日、8 周、12 月支出趋势。
- 账目新增、查询、修改、删除 REST 接口。
- `/dashboard`、`/transactions`、`/analytics`、`/ai`、`/management`、`/settings` 独立工作区。
- `/finance` 资产与负债工作区：按起算日计算账户可用额度、额度校准、自由转账、贷款放款和还款。
- `/tags` 消费标签工作区：标签增删改查、按月或按年消费分析、分类去向和相关账单。
- 桌面端侧栏与全局顶栏；移动端底部导航和中央记账入口。
- 新增、编辑账目使用右侧 Drawer，取消不会触发表单必填校验。
- URL 保存账目筛选、服务端分页/排序、多选、筛选保存和 CSV 导出。
- 分析页同时展示一级与二级分类饼图、环比、每日支出日历和大额支出；日历按月切换，点击日期可查看当天账目，跨年范围由趋势图统一汇总。
- AI 独立多轮对话工作区、Markdown 渲染和待确认操作栏。
- 自然语言记账和账本问答。
- AI 可查询资产负债、人情往来、标签消费和每月购物计划，并提出账户、往来、标签与购物清单操作；写入前仍需确认。
- 首次启动自动导入当前 `记账.xlsx` 对应的 10 笔初始数据。
- 新项目和“一级分类 + 二级分类”组合自动去重加入字典。
- 注册、登录和退出；登录会话在服务端不设过期时间，浏览器 Cookie 采用十年期限并可由退出操作立即吊销。
- 账目、分类、预算、AI 模型配置和 AI 对话按用户隔离；首个注册用户自动接管升级前已有数据。

## 启动

开发模式会同时启动 NestJS API 和 Vite 前端：

```powershell
npm run dev
```

生产模式先构建，再启动：

```powershell
npm run build
npm start
```

然后打开 <http://127.0.0.1:3218>。

本地开发需要先准备环境变量、启动 PostgreSQL，并执行数据库迁移：

```powershell
Copy-Item .env.example .env
# 编辑 .env，将 POSTGRES_PASSWORD 与 DATABASE_URL 中的密码改为你自己的值
docker compose up -d postgres
npm run db:migrate
npm run dev
```

数据库账号与密码只保存在被 Git 忽略的 `.env`（可参考 `.env.example`）。`compose.yaml` 通过 `${POSTGRES_PASSWORD}` 注入，不会写入明文密码。本地 `DATABASE_URL` 指向 `localhost`；Compose 中的 `web` 服务会用同一套 `POSTGRES_*` 拼出容器内连接串。所有账目、账户、分类、预算、标签和 AI 模型配置都写入 PostgreSQL；`data` 目录仅保存 Pi SDK 生成的模型运行配置等文件。

## Pi 集成

应用使用 `@earendil-works/pi-coding-agent` SDK 作为 Agent 内核。模型、Base URL 和 API Key 均在网页的“AI 设置”中配置并保存到 PostgreSQL，无需额外登录 Agent。

Pi 在应用里只能使用以下账本工具，不具备文件或命令工具：

- `ledger_search_transactions`：按关键词、日期、金额或分类搜索账目。
- `ledger_get_transaction`：按编号读取单笔账目。
- `ledger_list_transactions`：查询最近账目。
- `ledger_get_summary`：查询日、周、月、年汇总及分类占比。
- `ledger_list_dictionaries`：查询项目、分类、付款账户和标签。
- `ledger_propose_create`：提出新增账目建议。
- `ledger_propose_update`：提出修改建议。
- `ledger_propose_delete`：提出删除建议。
- `ledger_propose_category_icon_update`：提出修改分类图标建议。
- `ledger_get_finance_overview`：查询账户可用额度、负债和近期资金移动。
- `ledger_propose_account_create`：提出新增账户建议。
- `ledger_propose_account_update`：提出账户改名、改期初、设为默认或启停建议。
- `ledger_propose_account_reconcile` / `delete`：提出额度校准或删除未使用账户建议。
- `ledger_get_tag_overview` / `ledger_get_tag_analytics`：查询标签概览与消费明细。
- `ledger_propose_tag_create` / `update` / `delete`：提出标签管理建议。
- `ledger_propose_transfer`：提出账户间转账建议，不计入收支。
- `ledger_propose_transfer_reverse`：提出撤销账户转账建议。
- `ledger_propose_adjustment_reverse`：提出撤销额度调整建议。
- `ledger_propose_repayment`：提出还款建议，本金走转账，利息和手续费记支出。
- `ledger_get_shopping_overview`：查询购物计划收入、清单和剩余可买额度。
- `ledger_propose_shopping_income_create` / `update` / `delete` / `copy`：提出购物计划收入变更建议。
- `ledger_propose_shopping_item_create` / `update` / `delete`：提出购物清单变更或勾选已买建议。
- `ledger_propose_discard`：从待确认区移除尚未写入的建议。

所有 `ledger_propose_*` 变更工具都只生成待确认操作；只有用户在网页点击“确认执行”后，后端才会写入数据库。

## 配置 Pi

网页“设置 → AI 模型”使用配置列表选择默认模型，并可以填写助手提示词：

- **自定义模型配置**：填写 Provider ID、Model ID、Base URL、API 类型和 API Key，由应用生成 Pi `models.json` 格式的配置并交给 Pi SDK 加载。
- **助手提示词**：补充记账习惯或回答风格，追加在内置系统提示之后；不能替换工具调用和确认执行规则。

应用不会读取或回退使用所谓“环境默认模型”；AI Agent 只能使用你在网页中创建并选为默认的模型配置。

支持的 Pi API 类型包括 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Google Generative AI。无论使用哪一种配置，所有模型请求和账本工具调用都由 Pi SDK 执行，不存在另一套直连 API 的运行模式。

AI 模型配置列表保存在 PostgreSQL，网页接口只返回“是否已配置”，不会返回完整 API Key。Pi SDK 为每名用户生成独立的 `data/pi-models-<用户ID>.json`。账目新增、修改和删除始终需要网页确认。

Pi 的回答会在网页中安全渲染常用 Markdown，包括标题、强调、列表、引用、链接、代码块和表格；原始 HTML 不会直接执行。

## 检查

```powershell
npm test
```

## Docker 部署

Compose 会启动 `web` 与 `postgres` 两个服务。PostgreSQL 数据持久化在固定命名卷 `qing-zhang-postgres-data`，其中也包含用户、密码哈希和持久登录会话；宿主机 `data` 目录挂载到 `/app/data` 保存各用户的 Agent 模型运行文件。运行目录可通过 `QING_ZHANG_DATA_DIR` 调整（数据库卷名保持固定）。因此重建或升级 Web 容器不会删除账户、账目、AI 配置、对话或登录会话：

```powershell
docker compose up -d
```

升级前可以使用 Compose 内置的一次性备份工具。备份会写入宿主机 `backups` 目录，可通过 `QING_ZHANG_BACKUP_DIR` 修改：

```powershell
docker compose run --rm backup
```

备份文件采用 PostgreSQL 自定义格式，可通过 `pg_restore` 校验和恢复。镜像 tar 包不包含数据库卷，因此跨机器迁移时需同时携带该备份文件以及 `data`、`pi` 目录。切勿执行 `docker compose down -v`、`docker volume rm qing-zhang-postgres-data` 或带 `--volumes` 的清理命令。

默认访问 <http://127.0.0.1:3218>。如需更换宿主机端口：

```powershell
$env:QING_ZHANG_PORT=8080
docker compose up -d
```

首次打开请注册账户。升级前已有的账目、分类、预算、AI 配置和对话会自动归属给第一个注册账户；之后注册的账户使用独立数据空间。Compose 默认开启 `COOKIE_SECURE=1` 以适配 HTTPS 反向代理；若仅通过明文 `http://IP:3218` 访问，可在 `.env` 中设置 `COOKIE_SECURE=0`。

如需挂在子路径下（例如反向代理把 `/note/` 转给本应用并去掉前缀），前端要按该前缀单独构建，再把产物挂到容器的 `/app/dist-web`（只读即可）：

```powershell
npx vite build --configLoader runner --base=/note/
```

接口地址和页面路由会自动带上同一前缀（取自 Vite 的 `base`）；按默认 `base` 构建的产物只能从根路径访问。

依赖没有变化的补丁发布，或者构建机拉不到 Docker Hub 的 `node` 基础镜时，可以用 `Dockerfile.hotfix` 在上一版镜像上离线重建：先在宿主机准备好 `dist` 和按部署前缀构建的 `dist-web`，再按文件开头的说明 `docker build -f Dockerfile.hotfix`。依赖一旦变化必须改用主 `Dockerfile`；主 `Dockerfile` 支持用 `--build-arg NPM_REGISTRY=...` 和 `--build-arg PRISMA_ENGINES_MIRROR=...` 指向镜像源。

导入离线镜像包后可直接使用 Compose 启动：

```powershell
docker load -i qing-zhang-stack_2.0.0_linux-amd64.tar
docker compose up -d --no-build
```

部署前请先复制 `.env.example` 为 `.env` 并设置 `POSTGRES_PASSWORD`。若数据目录已初始化，仅改 `.env` 不会自动更新数据库内已有密码，还需在 Postgres 中执行 `ALTER USER` 同步。Web 容器会自动处理 Linux bind mount 的目录权限，随后降权为 `node` 用户，执行 `prisma migrate deploy` 并启动 NestJS。数据库密码只保存在被 Git 忽略的 `.env`，不要写入 `compose.yaml`、镜像或仓库。

如需单独运行 Web 镜像，必须另外提供可访问的 PostgreSQL 连接：

```powershell
docker run -d --name qing-zhang --restart unless-stopped -p 3218:3218 -e DATABASE_URL="postgresql://USER:PASSWORD@HOST:5432/qing_zhang" -v "${PWD}/data:/app/data" qing-zhang-web:2.1.0
```

镜像构建上下文会排除本地数据库、日志和 AI 密钥；这些数据只通过宿主机目录挂载进入容器。

## MCP 服务

[mcp/](./mcp) 里有一个独立的 stdio MCP 服务，把上面的 REST 接口包装成 MCP 工具，供 OpenClaw 等 MCP 客户端在对话里查账、记账、管理预算、账户和人情往来。它不改应用本体，通过登录会话调用 HTTP 接口，账号密码只从环境变量读取。工具清单、删除语义和注册方式见 [mcp/README.md](./mcp/README.md)。
