# 轻账 MCP 服务

把轻账的 HTTP API 包装成 MCP 工具，让 OpenClaw（龙虾）等 MCP 客户端在对话里直接查账、记账、管理预算、账户和人情往来。不改应用本体，只是在外面加一层 stdio MCP 服务。

## 传输与环境

- 传输：stdio，由 MCP 客户端作为子进程启动。
- `QINGZHANG_URL`：轻账根地址，默认 `http://host.docker.internal:3218`（OpenClaw 跑在容器里时用它访问宿主机上的轻账）。
- `QINGZHANG_USERNAME`、`QINGZHANG_PASSWORD`：轻账的登录账号和密码，**必填，不要写进仓库**，放在 MCP 客户端配置的环境变量里。
- 登录后的会话 token 缓存在服务目录的 `.session.json`（权限 600，已加入 `.gitignore`），失效时自动重新登录，不会每次启动都新增一条登录会话。

## 工具

共 71 个：16 个只读，55 个写入（其中 17 个是删除或撤销，标为「删/撤销」）。每个工具都带 `readOnlyHint` / `destructiveHint` 标注。金额、天数、占比、环比等派生值都取自轻账接口，不在包装层重算。

| 工具                             | 类型    | 说明                 |
| -------------------------------- | ------- | -------------------- |
| `get_dictionaries`               | 读      | 查轻账基础字典       |
| `list_transactions`              | 读      | 查账目               |
| `get_dashboard`                  | 读      | 查收支总览           |
| `get_dashboard_range`            | 读      | 查自定义区间统计     |
| `get_budgets`                    | 读      | 查预算执行           |
| `get_period_budgets`            | 读      | 查周期预算           |
| `get_finance`                    | 读      | 查资产负债           |
| `get_lending`                    | 读      | 查人情往来           |
| `get_lending_reminders`          | 读      | 查往来到期提醒       |
| `get_lending_contact`            | 读      | 查某个往来对象的明细 |
| `get_tag_overview`               | 读      | 查标签消费概览       |
| `get_tag_analytics`              | 读      | 查单个标签的消费分析 |
| `get_shopping`                   | 读      | 查每月购物计划       |
| `list_recurring`                 | 读      | 查定期账单           |
| `list_trash`                     | 读      | 查回收站             |
| `get_management`                 | 读      | 查基础资料全量       |
| `create_transactions`            | 写      | 记账                 |
| `update_transaction`             | 写      | 改账目               |
| `bulk_categorize`                | 写      | 批量改账目分类       |
| `delete_transactions`            | 写      | 删除账目             |
| `restore_transactions`           | 写      | 从回收站恢复账目     |
| `purge_transactions`             | 删/撤销 | 彻底删除回收站账目   |
| `empty_trash`                    | 删/撤销 | 清空回收站           |
| `create_account`                 | 写      | 新建账户             |
| `update_account`                 | 写      | 修改账户             |
| `reconcile_account`              | 写      | 校准账户余额         |
| `delete_account`                 | 删/撤销 | 删除账户             |
| `create_transfer`                | 写      | 记一笔转账           |
| `delete_transfer`                | 删/撤销 | 撤销一笔转账         |
| `delete_adjustment`              | 删/撤销 | 撤销额度校准         |
| `create_repayment`               | 写      | 记一笔还款           |
| `create_lending_contact`         | 写      | 新建往来对象         |
| `update_lending_contact`         | 写      | 修改往来对象         |
| `delete_lending_contact`         | 删/撤销 | 删除往来对象         |
| `create_lending_entry`           | 写      | 记一笔人情往来       |
| `delete_lending_entry`           | 删/撤销 | 撤销一笔人情往来     |
| `settle_lending`                 | 写      | 结算人情往来         |
| `reverse_lending_settlement`     | 删/撤销 | 撤销一次往来结算     |
| `create_tag`                     | 写      | 新建标签             |
| `update_tag`                     | 写      | 修改标签             |
| `delete_tag`                     | 删/撤销 | 删除标签             |
| `create_shopping_income`         | 写      | 加购物计划收入       |
| `update_shopping_income`         | 写      | 改购物计划收入       |
| `delete_shopping_income`         | 删/撤销 | 删除购物计划收入     |
| `copy_previous_shopping_incomes` | 写      | 复制上月收入到本月   |
| `create_shopping_item`           | 写      | 加购物计划物品       |
| `update_shopping_item`           | 写      | 改购物计划物品       |
| `delete_shopping_item`           | 删/撤销 | 删除购物计划物品     |
| `create_recurring_rule`          | 写      | 新建定期账单         |
| `update_recurring_rule`          | 写      | 修改定期账单         |
| `delete_recurring_rule`          | 删/撤销 | 删除定期账单         |
| `skip_recurring`                 | 写      | 跳过下一期           |
| `generate_recurring_now`         | 写      | 立即生成一期账目     |
| `confirm_recurring_pending`      | 写      | 确认待生成的定期账单 |
| `dismiss_recurring_pending`      | 写      | 忽略待生成的定期账单 |
| `create_budget`                  | 写      | 设预算               |
| `update_budget`                  | 写      | 改预算               |
| `delete_budget`                  | 删/撤销 | 删除预算             |
| `copy_previous_budgets`          | 写      | 复制上月预算到本月   |
| `create_period_budget`          | 写      | 设周期预算（某天之前） |
| `update_period_budget`          | 写      | 改周期预算           |
| `delete_period_budget`          | 删/撤销 | 删除周期预算         |
| `create_category`                | 写      | 新建分类             |
| `update_category`                | 写      | 改分类名             |
| `merge_category`                 | 删/撤销 | 合并分类             |
| `delete_category`                | 删/撤销 | 删除二级分类         |
| `rename_primary_category`        | 写      | 一级分类改名         |
| `update_primary_category_icon`   | 写      | 改一级分类图标       |
| `delete_primary_category`        | 删/撤销 | 删除一级分类         |
| `create_project`                 | 写      | 新建项目字典         |
| `set_enabled`                    | 写      | 启用或停用基础资料   |

## 删除相关的语义

- `delete_transactions` 是软删除：账目进回收站，保留 30 天，期间可以用 `restore_transactions` 恢复。
- `purge_transactions`、`empty_trash` 是永久删除；`empty_trash` 必须显式传 `confirm: true` 才会执行。
- 撤销类工具（`delete_transfer`、`delete_adjustment`、`reverse_lending_settlement`、`delete_lending_entry`）会联动还原账户余额。
- 账户、往来对象、分类只有在没有历史数据时才能删除，不满足条件时轻账会拒绝并说明原因。
- 没有包装应用自带的 AI 对话接口（`/api/ai/*`）和网页筛选方案（`/api/filter-presets`）。

## 本地调试

```bash
npm install --omit=dev
# 只读自测：initialize → tools/list → 逐个调用没有必填参数的只读工具，不写数据
QINGZHANG_USERNAME=xxx QINGZHANG_PASSWORD=xxx QINGZHANG_URL=http://127.0.0.1:3218 npm run smoke
```

## 注册到 OpenClaw

```bash
openclaw mcp add qingzhang \
  --command node --arg /home/node/.openclaw/local/qingzhang-mcp/server.mjs \
  --cwd /home/node/.openclaw/local/qingzhang-mcp \
  --env QINGZHANG_USERNAME=xxx --env QINGZHANG_PASSWORD=xxx \
  --env QINGZHANG_URL=http://host.docker.internal:3218 --no-probe
```

注册后工具以 `qingzhang__<工具名>` 的形式出现。服务目录放在 `/home/node/.openclaw/local/` 下，容器重建后仍然保留。
