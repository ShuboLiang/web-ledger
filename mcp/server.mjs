#!/usr/bin/env node
// 轻账（web-ledger）MCP 服务：把轻账的 HTTP API 包装成 MCP 工具，供 OpenClaw（龙虾）调用。
// 传输：stdio。运行依赖 @modelcontextprotocol/sdk，需先在部署目录执行 `npm install --omit=dev`。
// 环境：
//   QINGZHANG_URL      轻账根地址，默认 http://host.docker.internal:3218
//   QINGZHANG_USERNAME 轻账登录用户名（必填）
//   QINGZHANG_PASSWORD 轻账登录密码（必填）
// 登录会话 token 缓存在本目录 .session.json（权限 600），失效时自动重新登录。
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"

const BASE = (
  process.env.QINGZHANG_URL || "http://host.docker.internal:3218"
).replace(/\/+$/, "")
const USERNAME = process.env.QINGZHANG_USERNAME || ""
const PASSWORD = process.env.QINGZHANG_PASSWORD || ""
const SESSION_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ".session.json",
)
const COOKIE_NAME = "qing_zhang_session"
if (!USERNAME || !PASSWORD) {
  console.error("qingzhang-mcp: 缺少 QINGZHANG_USERNAME 或 QINGZHANG_PASSWORD")
  process.exit(1)
}

// ---------- 登录与会话 ----------
let token = null
let loggingIn = null

function readToken() {
  try {
    const saved = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"))
    return typeof saved.token === "string" ? saved.token : null
  } catch {
    return null
  }
}

function writeToken(value) {
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify({ token: value }), {
      mode: 0o600,
    })
  } catch (error) {
    console.error(`qingzhang-mcp: 会话缓存写入失败：${error.message}`)
  }
}

async function login() {
  let response
  try {
    response = await fetch(BASE + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
      signal: AbortSignal.timeout(30000),
    })
  } catch (error) {
    throw new Error(`连不上轻账（${BASE}）：${error.message}`)
  }
  const data = await response.json().catch(() => null)
  if (!response.ok)
    throw new Error(
      `轻账登录失败（HTTP ${response.status}）：${data?.error || response.statusText}`,
    )
  const cookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") || ""]
  const matched = cookies
    .map((cookie) => new RegExp(`${COOKIE_NAME}=([^;]*)`).exec(cookie))
    .find(Boolean)
  if (!matched) throw new Error("轻账登录成功，但响应里没有会话 Cookie")
  token = matched[1]
  writeToken(token)
  return token
}

async function ensureToken() {
  if (token) return token
  token = readToken()
  if (token) return token
  loggingIn ||= login().finally(() => {
    loggingIn = null
  })
  return loggingIn
}

async function api(pathname, { method = "GET", body, retry = true } = {}) {
  await ensureToken()
  let response
  try {
    response = await fetch(BASE + pathname, {
      method,
      headers: {
        "Content-Type": "application/json",
        Cookie: `${COOKIE_NAME}=${token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
  } catch (error) {
    throw new Error(`连不上轻账（${BASE}）：${error.message}`)
  }
  if (response.status === 401 && retry) {
    await login()
    return api(pathname, { method, body, retry: false })
  }
  const data = await response.json().catch(() => null)
  if (!response.ok)
    throw new Error(
      `轻账接口 ${method} ${pathname} 返回 ${response.status}：${data?.error || response.statusText}`,
    )
  return data
}

const encode = encodeURIComponent

function queryString(params) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue
    query.set(key, Array.isArray(value) ? value.join(",") : String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ""
}

// ---------- 展示用的小工具 ----------
const fail = (message) => {
  throw new Error(message)
}
const shanghaiDate = (withDay) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    ...(withDay ? { day: "2-digit" } : {}),
  }).format(new Date())
const today = () => shanghaiDate(true)
const thisMonth = () => shanghaiDate(false)
const money = (value) => Number(value || 0).toFixed(2)
const signed = (value) => {
  const number = Number(value || 0)
  return `${number > 0 ? "+" : ""}${number.toFixed(2)}`
}
const percent = (value) =>
  value === null || value === undefined
    ? "—"
    : `${(Number(value) * 100).toFixed(1)}%`
const DIRECTION_TEXT = { expense: "支出", income: "收入" }
const STATUS_TEXT = { normal: "正常", warning: "接近上限", over: "超支" }
const LENDING_TEXT = { receivable: "应收", payable: "应付" }
const TRANSFER_KIND_TEXT = {
  transfer: "转账",
  debt_drawdown: "贷款放款",
  debt_payment: "还贷",
  adjustment: "额度校准",
  lending_in: "往来转入",
  lending_out: "往来转出",
}
const ACCOUNT_TYPE_TEXT = {
  cash: "现金",
  bank: "银行卡",
  ewallet: "电子钱包",
  credit: "信用账户",
  loan: "贷款账户",
  contact: "人情往来",
}
const PERIODS = [
  ["day", "当日"],
  ["week", "当周"],
  ["month", "当月"],
  ["year", "当年"],
]
const rangeText = (range) => (Array.isArray(range) ? range.join("~") : "")
const listText = (rows, render) =>
  rows?.length ? rows.map(render) : ["（无）"]

function txnView(row) {
  const amount = Number(row.amount)
  return {
    id: row.id,
    date: row.date,
    direction: amount < 0 ? "expense" : "income",
    amount: Math.abs(amount),
    item: row.item,
    category1: row.category1,
    category2: row.category2,
    accountId: row.accountId || null,
    accountName:
      row.accountName ?? (row.accountId ? String(row.accountId) : "不记账户"),
    tagIds: row.tagIds || [],
    tags: (row.tags || []).map((tag) =>
      typeof tag === "string" ? tag : tag.name,
    ),
    note: row.note || "",
  }
}

function txnLine(row) {
  const view = txnView(row)
  const parts = [
    `#${view.id}`,
    view.date,
    DIRECTION_TEXT[view.direction],
    `¥${money(view.amount)}`,
    view.item,
    `[${view.category1}/${view.category2}]`,
    `账户:${view.accountName}`,
  ]
  if (view.tags.length) parts.push(`标签:${view.tags.join("、")}`)
  if (view.note) parts.push(`备注:${view.note}`)
  return parts.join("｜")
}

function accountView(row) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    typeText: row.typeText || ACCOUNT_TYPE_TEXT[row.type] || row.type,
    balance: row.balance === undefined ? null : Number(row.balance),
    availableQuota:
      row.availableQuota === undefined ? null : Number(row.availableQuota),
    outstanding: row.outstanding === undefined ? null : Number(row.outstanding),
    openingBalance:
      row.openingBalance === undefined ? null : Number(row.openingBalance),
    isDefault: Boolean(row.isDefault),
    isContact: Boolean(row.isContact),
    isLiability: Boolean(row.isLiability),
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
  }
}

function accountLine(view) {
  const detail = []
  if (view.balance !== null) detail.push(`余额 ¥${money(view.balance)}`)
  if (view.availableQuota !== null)
    detail.push(`可用 ¥${money(view.availableQuota)}`)
  if (view.outstanding) detail.push(`欠款 ¥${money(view.outstanding)}`)
  if (view.isDefault) detail.push("默认付款账户")
  if (!view.enabled) detail.push("已停用")
  return `${view.name}（${view.typeText}）${detail.length ? `｜${detail.join("｜")}` : ""}｜id=${view.id}`
}

function tagView(row) {
  const view = {
    id: row.id,
    name: row.name,
    color: row.color,
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
  }
  if (row.usageCount !== undefined) view.usageCount = row.usageCount
  if (row.expense !== undefined) view.expense = Number(row.expense)
  if (row.income !== undefined) view.income = Number(row.income)
  return view
}

function budgetView(row) {
  const view = {
    id: row.id,
    month: String(row.month || "").slice(0, 7),
    category1: row.category1 || null,
    amount: Number(row.amount),
  }
  for (const key of ["used", "remaining", "usageRate"])
    if (row[key] !== undefined) view[key] = Number(row[key])
  if (row.status !== undefined) view.status = row.status
  return view
}

function budgetLine(row, fallbackLabel) {
  if (!row) return `${fallbackLabel}：未设置`
  return `${row.category1 || "总预算"}：预算 ¥${money(row.amount)}｜已用 ¥${money(row.used)}（${percent(row.usageRate)}）｜剩余 ¥${money(row.remaining)}｜${STATUS_TEXT[row.status] || row.status}｜id=${row.id}`
}

function periodBudgetView(row) {
  const view = {
    id: row.id,
    startDate: String(row.startDate || "").slice(0, 10),
    endDate: String(row.endDate || "").slice(0, 10),
    category1: row.category1 || null,
    amount: Number(row.amount),
    phase: row.phase,
  }
  for (const key of [
    "used",
    "remaining",
    "usageRate",
    "dailyAmount",
    "dailyRemaining",
    "totalDays",
    "elapsedDays",
    "remainingDays",
    "daysBeforeStart",
  ])
    if (row[key] !== undefined && row[key] !== null)
      view[key] = Number(row[key])
  if (row.status !== undefined) view.status = row.status
  return view
}

function periodBudgetPace(row) {
  const over = Math.abs(row.remaining || 0)
  if (row.phase === "ended")
    return row.remaining >= 0
      ? `已结束，剩余 ¥${money(over)}`
      : `已结束，超支 ¥${money(over)}`
  if (row.phase === "upcoming") return `${row.daysBeforeStart} 天后开始`
  return row.remaining > 0
    ? `还有 ${row.remainingDays} 天，每天可花 ¥${money(row.dailyRemaining)}`
    : `已超支 ¥${money(over)}`
}

function periodBudgetLine(row) {
  return `${row.category1 || "总预算"}：${row.startDate} 到 ${row.endDate}（${row.totalDays} 天）｜预算 ¥${money(row.amount)}｜已用 ¥${money(row.used)}（${percent(row.usageRate)}）｜剩余 ¥${money(row.remaining)}｜${periodBudgetPace(row)}｜${STATUS_TEXT[row.status] || row.status}｜id=${row.id}`
}

const addDaysText = (value, days) => {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

// 新建或修改后，接口只返回原始行，这里回查一次拿全执行情况。
async function periodBudgetAfterWrite(row) {
  const month = String(row.endDate || "").slice(0, 7)
  const data = await api(
    `/api/management/period-budgets${queryString({ month })}`,
  )
  return (data.periodBudgets || []).find((item) => item.id === row.id) || null
}

function breakdownText(rows, limit) {
  return (
    (rows || [])
      .slice(0, limit)
      .map(
        (row) =>
          `${row.category} ¥${money(row.amount)}（${percent(row.share)}）`,
      )
      .join("、") || "无"
  )
}

function changeText(compare) {
  if (!compare || compare.change === null || compare.change === undefined)
    return "无可比"
  const rate = Number(compare.change)
  return `${rate >= 0 ? "+" : ""}${(rate * 100).toFixed(1)}%（上期 ${rangeText(compare.previousRange)} ¥${money(compare.previous)}）`
}

function entryView(row) {
  return {
    id: row.id,
    contactId: row.contactId,
    contactName: row.contactName,
    direction: row.direction,
    date: row.date,
    amount: Number(row.amount),
    settledAmount: Number(row.settledAmount),
    outstanding: Number(row.outstanding),
    item: row.item,
    note: row.note || "",
    dueDate: row.dueDate || null,
    status: row.status,
    overdue: Boolean(row.overdue),
    transactionId: row.transactionId ?? null,
    settlements: (row.settlements || []).map((item) => ({
      id: item.id,
      date: item.date,
      amount: Number(item.amount),
      note: item.note || "",
    })),
  }
}

function entryLine(row) {
  const parts = [
    `id=${row.id}`,
    row.date,
    LENDING_TEXT[row.direction] || row.direction,
    `¥${money(row.amount)}`,
    row.item,
    `对象:${row.contactName}`,
    `未结 ¥${money(row.outstanding)}`,
  ]
  if (row.dueDate) parts.push(`约定 ${row.dueDate}`)
  parts.push(
    row.status === "settled" ? "已结清" : row.overdue ? "已逾期" : "未结清",
  )
  if (row.note) parts.push(`备注:${row.note}`)
  return parts.join("｜")
}

function contactView(row) {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
    balance: Number(row.balance || 0),
    receivable: Number(row.receivable || 0),
    payable: Number(row.payable || 0),
    openCount: row.openCount ?? null,
    openReceivable: Number(row.openReceivable || 0),
    openPayable: Number(row.openPayable || 0),
    overdueCount: row.overdueCount ?? null,
    dueSoonCount: row.dueSoonCount ?? null,
    nextDueDate: row.nextDueDate ?? null,
    untracked: Number(row.untracked || 0),
  }
}

function contactLine(row) {
  const parts = [
    `${row.name}：应收 ¥${money(row.receivable)}｜应付 ¥${money(row.payable)}`,
  ]
  if (row.openCount !== undefined)
    parts.push(
      `未结清 ${row.openCount} 笔（应收 ¥${money(row.openReceivable)}，应付 ¥${money(row.openPayable)}）`,
    )
  if (row.overdueCount) parts.push(`逾期 ${row.overdueCount} 笔`)
  if (row.dueSoonCount) parts.push(`7 天内到期 ${row.dueSoonCount} 笔`)
  if (row.nextDueDate) parts.push(`最近约定日 ${row.nextDueDate}`)
  if (row.enabled === false) parts.push("已停用")
  parts.push(`id=${row.id}`)
  return parts.join("｜")
}

function transferView(row) {
  return {
    id: row.id,
    date: row.date,
    amount: Number(row.amount),
    kind: row.kind,
    kindText: TRANSFER_KIND_TEXT[row.kind] || row.kind,
    fromAccountId: row.fromAccountId,
    toAccountId: row.toAccountId,
    fromAccountName: row.fromAccountName || "",
    toAccountName: row.toAccountName || "",
    note: row.note || "",
    reversible: row.reversible ?? true,
  }
}

function transferLine(view) {
  return `${view.date}｜${view.kindText}｜¥${money(view.amount)}｜${view.fromAccountName} → ${view.toAccountName}${view.note ? `｜备注:${view.note}` : ""}${view.reversible ? "" : "｜不可撤销"}｜id=${view.id}`
}

function ruleView(row) {
  return {
    id: row.id,
    frequency: row.frequency,
    frequencyText: row.frequencyText,
    interval: row.interval,
    dayOfMonth: row.dayOfMonth,
    startDate: row.startDate,
    endDate: row.endDate || null,
    nextRunDate: row.nextRunDate,
    amount: Number(row.amount),
    direction: row.direction,
    item: row.item,
    category1: row.category1,
    category2: row.category2,
    accountId: row.accountId || null,
    accountName: row.accountName || null,
    note: row.note || "",
    autoCreate: Boolean(row.autoCreate),
    enabled: Boolean(row.enabled),
  }
}

function ruleLine(view) {
  return `${view.frequencyText}｜下次 ${view.nextRunDate}｜${DIRECTION_TEXT[view.direction] || view.direction} ¥${money(view.amount)}｜${view.item}｜[${view.category1}/${view.category2}]｜${view.accountName || "不记账户"}｜${view.enabled ? "启用" : "停用"}｜${view.autoCreate ? "到点自动记账" : "到点待确认"}${view.endDate ? `｜截止 ${view.endDate}` : ""}｜id=${view.id}`
}

function generationLine(row) {
  return `id=${row.id}｜${row.runDate}｜${row.item || ""}｜${DIRECTION_TEXT[row.direction] || ""} ¥${money(row.amount)}｜${row.status}${row.transactionId ? `｜账目 #${row.transactionId}` : ""}`
}

function shoppingLine(row) {
  const purchased =
    row.purchased === undefined ? "" : row.purchased ? "｜已购" : "｜未购"
  return `${row.month}｜${row.name}｜¥${money(row.amount)}${purchased}${row.note ? `｜备注:${row.note}` : ""}｜id=${row.id}`
}

function monthLine(row) {
  return `${row.month}：收入 ¥${money(row.income)}｜计划 ¥${money(row.planned)}｜剩余 ¥${money(row.remaining)}｜使用率 ${percent(row.usageRate)}｜${STATUS_TEXT[row.status] || row.status}｜${row.itemCount} 件`
}

function categoryView(row) {
  return {
    id: row.id,
    category1: row.category1,
    category2: row.category2,
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
    usageCount: row.usageCount || 0,
    mergedIntoId: row.mergedIntoId || null,
  }
}

function categoryLine(view) {
  return `${view.category1}/${view.category2}｜${view.enabled ? "启用" : "停用"}｜${view.usageCount} 笔账目${view.mergedIntoId ? `｜已合并到 ${view.mergedIntoId}` : ""}｜id=${view.id}`
}

// ---------- 工具定义 ----------
const server = new McpServer({ name: "qingzhang", version: "1.0.0" })
const READ = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
}
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
}
const DESTROY = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
}
function tool(name, title, description, inputSchema, annotations, run) {
  server.registerTool(
    name,
    { title, description, inputSchema, annotations },
    run,
  )
}
function reply(text, structured) {
  return structured === undefined
    ? { content: [{ type: "text", text }] }
    : {
        content: [{ type: "text", text }],
        structuredContent: structured,
      }
}

const S = z.string()
const DateStr = S.regex(/^\d{4}-\d{2}-\d{2}$/, "日期需为 YYYY-MM-DD").describe(
  "日期，YYYY-MM-DD",
)
const MonthStr = S.regex(
  /^\d{4}-(0[1-9]|1[0-2])$/,
  "月份需为 YYYY-MM",
).describe("月份，YYYY-MM")
const Direction = z
  .enum(["expense", "income"])
  .describe("expense 支出 / income 收入")
const AccountType = z
  .enum(["cash", "bank", "ewallet", "credit", "loan"])
  .describe(
    "cash 现金 / bank 银行卡 / ewallet 电子钱包 / credit 信用账户 / loan 贷款账户",
  )
const AccountId = S.min(1).describe(
  "账户 id，从 get_dictionaries 或 get_finance 拿；往来对象也是一种账户",
)
const ContactId = S.min(1).describe("往来对象 id，从 get_lending 拿")
const Id = S.min(1).describe("id")
const IntId = z.coerce.number().int().positive()
const TxnIds = z
  .array(IntId)
  .min(1)
  .describe("账目编号列表，即账目 id（纯数字）")
const Icon = S.regex(
  /^[a-z0-9-]{1,40}$/,
  "图标名需为 1–40 位小写字母、数字或连字符",
)
const Color = S.regex(/^#[0-9a-fA-F]{6}$/, "颜色需为 #RRGGBB")
const TagIds = z.array(S.min(1)).describe("标签 id 列表")
const TagNames = z
  .array(S.min(1))
  .describe("标签名列表，不存在的新标签会自动创建")
const Note = S.max(500).describe("备注")
const Cats = S.describe(
  "只统计某些分类，格式「一级/二级;一级」，如「餐饮/晚餐;交通」",
)
const IncludeSeries = z
  .boolean()
  .describe("是否附带趋势序列和热力图原始数据，默认 false（只要汇总时不用开）")

// ======== 读 ========

tool(
  "get_dictionaries",
  "查轻账基础字典",
  "查询轻账（记账应用）里启用中的分类、账户、标签和项目字典。记账、转账、设预算等写操作前先调用，拿到可用的分类名、账户 id 和标签 id。",
  {},
  READ,
  async () => {
    const data = await api("/api/dictionaries")
    const groups = new Map()
    for (const row of data.categories || []) {
      if (!groups.has(row.category1)) groups.set(row.category1, [])
      groups.get(row.category1).push(row.category2)
    }
    const accounts = (data.accounts || []).map(accountView)
    const tags = (data.tags || []).map(tagView)
    const projects = data.projects || []
    const lines = ["分类（一级：二级）："]
    for (const [primary, secondary] of groups)
      lines.push(`- ${primary}：${secondary.join("、")}`)
    lines.push(
      accounts.length
        ? "账户："
        : "账户：（暂无可用账户；记账时不填 accountId 即为「不记账户」）",
    )
    for (const account of accounts) lines.push(`- ${accountLine(account)}`)
    lines.push(tags.length ? "标签：" : "标签：（无）")
    for (const tag of tags) lines.push(`- ${tag.name}｜id=${tag.id}`)
    lines.push(
      `项目字典（${projects.length} 个，记账时 item 会自动加入字典）：${projects.join("、") || "（无）"}`,
    )
    return reply(lines.join("\n"), {
      categories: [...groups].map(([category1, items]) => ({
        category1,
        items,
      })),
      accounts,
      tags,
      projects,
    })
  },
)

tool(
  "list_transactions",
  "查账目",
  "分页查询轻账账目，可按日期、月份、日期区间、关键词、分类、收支方向、账户、标签、金额范围筛选和排序。返回本页明细，以及整个筛选范围内的支出、收入、结余合计（轻账自己算的）。要看已删除的账目用 list_trash。",
  {
    page: z.coerce.number().int().min(1).optional().describe("页码，默认 1"),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("每页条数，默认 20，最大 100"),
    date: DateStr.optional().describe("只看某一天"),
    month: MonthStr.optional().describe("只看某个月"),
    start: DateStr.optional().describe("区间开始（含），需和 end 一起给"),
    end: DateStr.optional().describe("区间结束（含），需和 start 一起给"),
    query: S.optional().describe("关键词，匹配项目、备注、分类、标签名"),
    category1: S.optional().describe("一级分类"),
    category2: S.optional().describe("二级分类"),
    cats: S.optional().describe(
      "多分类筛选，格式「一级/二级;一级」，如「餐饮/晚餐;交通」",
    ),
    direction: Direction.optional().describe(
      "expense 只看支出 / income 只看收入",
    ),
    accountId: S.optional().describe(
      '按付款账户筛选；"none" 只看未记账户的账目',
    ),
    tagIds: TagIds.optional(),
    tagMatch: z
      .enum(["any", "all"])
      .optional()
      .describe("多个标签时：any 任一匹配（默认）/ all 全部匹配"),
    minAmount: z.coerce
      .number()
      .min(0)
      .optional()
      .describe("金额下限（按绝对值）"),
    maxAmount: z.coerce
      .number()
      .min(0)
      .optional()
      .describe("金额上限（按绝对值）"),
    sortBy: z
      .enum(["date", "amount", "item"])
      .optional()
      .describe("排序字段，默认 date"),
    sortOrder: z
      .enum(["asc", "desc"])
      .optional()
      .describe("排序方向，默认 desc"),
  },
  READ,
  async (input) => {
    const data = await api(
      `/api/transactions${queryString({
        page: input.page ?? 1,
        pageSize: input.pageSize ?? 20,
        date: input.date,
        month: input.month,
        start: input.start,
        end: input.end,
        query: input.query,
        category1: input.category1,
        category2: input.category2,
        cats: input.cats,
        direction: input.direction,
        accountId: input.accountId,
        tagIds: input.tagIds,
        tagMatch: input.tagMatch,
        sortBy: input.sortBy,
        sortOrder: input.sortOrder,
        minAmount: input.minAmount,
        maxAmount: input.maxAmount,
      })}`,
    )
    const records = data.records || []
    const summary = data.summary || {}
    const lines = [
      `共 ${data.total} 条｜第 ${data.page}/${data.totalPages} 页（每页 ${data.pageSize}）｜筛选范围合计：支出 ¥${money(summary.expense)}，收入 ¥${money(summary.income)}，结余 ¥${signed(summary.balance)}`,
    ]
    if (records.length) lines.push(...records.map(txnLine))
    else lines.push("（没有符合条件的账目）")
    return reply(lines.join("\n"), {
      total: data.total,
      page: data.page,
      pageSize: data.pageSize,
      totalPages: data.totalPages,
      summary,
      records: records.map(txnView),
    })
  },
)

tool(
  "get_dashboard",
  "查收支总览",
  "查询某个锚点日期（默认今天）对应的当日、当周（周一到周日）、当月、当年的支出与收入、分类占比、环比和当月预算执行情况。问「这个月花了多少」「今年哪类花得最多」「比上个月多还是少」时用。",
  {
    anchor: DateStr.optional().describe("锚点日期，默认今天"),
    cats: Cats.optional(),
    includeSeries: IncludeSeries.optional(),
  },
  READ,
  async ({ anchor, cats, includeSeries }) => {
    const data = await api(`/api/dashboard${queryString({ anchor, cats })}`)
    const lines = [
      `锚点日 ${data.anchor}｜最近一笔 ${data.latestDate}｜共 ${data.transactionCount} 笔`,
    ]
    for (const [key, name] of PERIODS) {
      const flow = data.cashflow?.[key] || {}
      lines.push(
        `${name} ${rangeText(data.ranges?.[key])}：支出 ¥${money(flow.expense)}｜收入 ¥${money(flow.income)}｜结余 ¥${signed(flow.balance)}｜支出环比 ${changeText(data.comparison?.[key])}`,
      )
    }
    for (const [key, name] of PERIODS) {
      const rows = data.breakdowns?.[key]
      if (rows?.length)
        lines.push(
          `一级分类·${name}：${breakdownText(rows, key === "month" || key === "week" ? 12 : 8)}`,
        )
    }
    if (data.secondaryBreakdowns?.month?.length)
      lines.push(
        `二级分类·当月：${breakdownText(data.secondaryBreakdowns.month, 12)}`,
      )
    lines.push(
      `预算·当月：${[
        budgetLine(data.budget, "总预算"),
        ...(data.categoryBudgets || []).map((row) => budgetLine(row, "")),
      ].join("；")}`,
    )
    if (data.periodBudgets?.length)
      lines.push(
        `周期预算：${data.periodBudgets
          .map((row) => periodBudgetLine(periodBudgetView(row)))
          .join("；")}`,
      )
    const structured = {
      anchor: data.anchor,
      latestDate: data.latestDate,
      transactionCount: data.transactionCount,
      ranges: data.ranges,
      totals: data.totals,
      cashflow: data.cashflow,
      comparison: data.comparison,
      breakdowns: data.breakdowns,
      secondaryBreakdowns: data.secondaryBreakdowns,
      budget: data.budget,
      categoryBudgets: data.categoryBudgets || [],
      periodBudgets: (data.periodBudgets || []).map(periodBudgetView),
    }
    if (includeSeries) {
      structured.series = data.series
      structured.rangeSeries = data.rangeSeries
      structured.yearHeatmap = data.yearHeatmap
    }
    return reply(lines.join("\n"), structured)
  },
)

tool(
  "get_dashboard_range",
  "查自定义区间统计",
  "统计某个日期区间（含首尾两天）的支出、收入、分类构成，并和上一个等长区间对比。查「十一花了多少」「上周比上上周多花了多少」这类任意区间时用。",
  {
    start: DateStr.describe("区间开始（含）"),
    end: DateStr.describe("区间结束（含）"),
    cats: Cats.optional(),
    includeSeries: IncludeSeries.optional(),
  },
  READ,
  async ({ start, end, cats, includeSeries }) => {
    const data = await api(
      `/api/dashboard/range${queryString({ start, end, cats })}`,
    )
    const changes = [...(data.comparisonBreakdown || [])].sort(
      (a, b) => Math.abs(b.difference) - Math.abs(a.difference),
    )
    const lines = [
      `${data.start} ~ ${data.end}（${data.days} 天）：支出 ¥${money(data.cashflow?.expense)}｜收入 ¥${money(data.cashflow?.income)}｜结余 ¥${signed(data.cashflow?.balance)}｜支出环比 ${changeText(data.comparison)}`,
      `一级分类：${breakdownText(data.breakdown, 15)}`,
      `二级分类：${breakdownText(data.secondaryBreakdown, 15)}`,
      `较上期变化（按差额绝对值）：${
        changes
          .slice(0, 8)
          .map((row) => `${row.category} ¥${signed(row.difference)}`)
          .join("、") || "无"
      }`,
    ]
    const structured = {
      start: data.start,
      end: data.end,
      days: data.days,
      cashflow: data.cashflow,
      comparison: data.comparison,
      breakdown: data.breakdown,
      secondaryBreakdown: data.secondaryBreakdown,
      comparisonBreakdown: data.comparisonBreakdown,
    }
    if (includeSeries) structured.series = data.series
    return reply(lines.join("\n"), structured)
  },
)

tool(
  "get_budgets",
  "查预算执行",
  "查询某个月的预算执行情况：当月总支出、总预算和各一级分类预算的已用、剩余和使用率。月份不填为当月。",
  { month: MonthStr.optional().describe("月份，默认当月") },
  READ,
  async ({ month }) => {
    const data = await api(
      `/api/management/budgets${queryString({ month: month || thisMonth() })}`,
    )
    const categoryBudgets = (data.categoryBudgets || []).map(budgetView)
    const lines = [
      `${data.month} 支出 ¥${money(data.monthExpense)}｜${budgetLine(data.totalBudget ? budgetView(data.totalBudget) : null, "总预算")}`,
    ]
    lines.push(
      categoryBudgets.length
        ? `分类预算：\n${categoryBudgets.map((row) => `- ${budgetLine(row, "")}`).join("\n")}`
        : "分类预算：（无）",
    )
    return reply(lines.join("\n"), {
      month: data.month,
      monthExpense: data.monthExpense,
      totalBudget: data.totalBudget ? budgetView(data.totalBudget) : null,
      categoryBudgets,
    })
  },
)

tool(
  "get_finance",
  "查资产负债",
  "查询轻账的资产、负债、净资产、应收应付，每个账户的余额和可用额度，以及最近的资金移动（转账、放款、还款、额度校准）。",
  {},
  READ,
  async () => {
    const data = await api("/api/finance")
    const summary = data.summary || {}
    const accounts = (data.accounts || []).map(accountView)
    const transfers = (data.recentTransfers || []).map(transferView)
    const lines = [
      `资产 ¥${money(summary.assets)}｜负债 ¥${money(summary.liabilities)}｜净资产 ¥${money(summary.netWorth)}｜应收 ¥${money(summary.receivable)}｜应付 ¥${money(summary.payable)}${summary.unaccountedCount ? `｜${summary.unaccountedMonth} 有 ${summary.unaccountedCount} 笔账目未记账户` : ""}`,
      `账户 ${accounts.length} 个：`,
      ...listText(accounts, (row) => `- ${accountLine(row)}`),
      "最近资金移动：",
      ...listText(transfers, (row) => `- ${transferLine(row)}`),
    ]
    return reply(lines.join("\n"), {
      summary,
      accounts,
      recentTransfers: transfers,
    })
  },
)

tool(
  "get_lending",
  "查人情往来",
  "查询人情往来的汇总（应收、应付、净额、逾期）、每个往来对象的余额和未结清情况，以及待结清的明细。某人名下的全部往来和资金流水用 get_lending_contact。",
  {},
  READ,
  async () => {
    const data = await api("/api/lending")
    const summary = data.summary || {}
    const contacts = (data.contacts || []).map(contactView)
    const entries = (data.entries || []).map(entryView)
    const lines = [
      `截至 ${data.today}：应收 ¥${money(summary.receivable)}｜应付 ¥${money(summary.payable)}｜净额 ¥${signed(summary.net)}｜待结清 应收 ¥${money(summary.openReceivable)} / 应付 ¥${money(summary.openPayable)}｜往来对象 ${summary.contactCount} 个｜逾期 ${summary.overdueCount} 笔`,
      `往来对象 ${contacts.length} 个：`,
      ...listText(contacts, (row) => `- ${contactLine(row)}`),
      `待结清明细 ${entries.length} 笔：`,
      ...listText(entries, (row) => `- ${entryLine(row)}`),
    ]
    return reply(lines.join("\n"), {
      today: data.today,
      summary,
      contacts,
      entries,
    })
  },
)

tool(
  "get_lending_reminders",
  "查往来到期提醒",
  "查询已逾期和 7 天内即将到期的人情往来。",
  {},
  READ,
  async () => {
    const data = await api("/api/lending/reminders")
    const overdue = (data.overdue || []).map(entryView)
    const dueSoon = (data.dueSoon || []).map(entryView)
    const lines = [
      `已逾期 ${overdue.length} 笔：`,
      ...listText(overdue, (row) => `- ${entryLine(row)}`),
      `7 天内到期 ${dueSoon.length} 笔：`,
      ...listText(dueSoon, (row) => `- ${entryLine(row)}`),
    ]
    return reply(lines.join("\n"), { overdue, dueSoon })
  },
)

tool(
  "get_lending_contact",
  "查某个往来对象的明细",
  "查询单个人情往来对象名下的全部往来明细（含已结清、每笔的结算记录）和资金流水。",
  { contactId: ContactId.describe("往来对象 id，从 get_lending 拿") },
  READ,
  async ({ contactId }) => {
    const data = await api(`/api/lending/contacts/${encode(contactId)}`)
    const contact = contactView(data.contact)
    const entries = (data.entries || []).map(entryView)
    const movements = (data.movements || []).map((row) => ({
      id: row.id,
      kind: row.kind,
      date: row.date,
      amount: Number(row.amount),
      item: row.item,
    }))
    const lines = [
      `- ${contactLine(contact)}`,
      `往来明细 ${entries.length} 笔：`,
      ...listText(entries, (row) => `- ${entryLine(row)}`),
      `资金流水 ${movements.length} 条：`,
      ...listText(
        movements,
        (row) =>
          `- ${row.date}｜${row.kind === "transfer" ? "资金移动" : "账目"}｜¥${money(row.amount)}｜${row.item}`,
      ),
    ]
    return reply(lines.join("\n"), {
      today: data.today,
      contact,
      entries,
      movements,
    })
  },
)

tool(
  "get_tag_overview",
  "查标签消费概览",
  "按月或按年查询每个消费标签的使用次数、支出和收入金额。",
  {
    scope: z
      .enum(["month", "year"])
      .optional()
      .describe("month 按月（默认）/ year 按年"),
    period: S.optional().describe(
      "month 时填 YYYY-MM，year 时填 YYYY；不填为当前月/年",
    ),
  },
  READ,
  async ({ scope, period }) => {
    const data = await api(`/api/tags${queryString({ scope, period })}`)
    const tags = (data.tags || []).map(tagView)
    const lines = [
      `${data.scope === "year" ? "年" : "月"}度 ${data.period} 标签消费：`,
      ...listText(
        tags,
        (row) =>
          `- ${row.name}｜${row.usageCount ?? 0} 笔｜支出 ¥${money(row.expense)}｜收入 ¥${money(row.income)}${row.enabled ? "" : "｜已停用"}`,
      ),
    ]
    return reply(lines.join("\n"), {
      scope: data.scope,
      period: data.period,
      tags,
    })
  },
)

tool(
  "get_tag_analytics",
  "查单个标签的消费分析",
  "查询某个标签在一个月或一年内的消费汇总、逐日走势、分类去向和相关账目。",
  {
    tag: S.min(1).describe("标签 id 或标签名"),
    scope: z
      .enum(["month", "year"])
      .optional()
      .describe("month 按月（默认）/ year 按年"),
    period: S.optional().describe(
      "month 时填 YYYY-MM，year 时填 YYYY；不填为当前月/年",
    ),
  },
  READ,
  async ({ tag, scope, period }) => {
    let tagId = tag
    if (!/^[a-z0-9]{20,}$/i.test(tag)) {
      const dictionaries = await api("/api/dictionaries")
      tagId = (dictionaries.tags || []).find((row) => row.name === tag)?.id
      if (!tagId) fail(`没有找到名为「${tag}」的标签`)
    }
    const data = await api(
      `/api/tags/${encode(tagId)}${queryString({ scope, period })}`,
    )
    const summary = data.summary || {}
    const rows = data.records || []
    const records = rows.map(txnView)
    const lines = [
      `标签「${data.tag?.name || tag}」｜${data.scope === "year" ? "年" : "月"}度 ${data.period}：支出 ¥${money(summary.expense)}｜收入 ¥${money(summary.income)}｜${summary.count} 笔（支出 ${summary.expenseCount} 笔，平均 ¥${money(summary.averageExpense)}）`,
      `分类去向：${(data.categories || []).map((row) => `${row.name} ¥${money(row.amount)}`).join("、") || "无"}`,
      `相关账目 ${records.length} 笔：`,
      ...listText(rows.slice(0, 50), (row) => `- ${txnLine(row)}`),
    ]
    if (records.length > 50)
      lines.push(`（其余 ${records.length - 50} 笔在结构化数据里）`)
    return reply(lines.join("\n"), {
      scope: data.scope,
      period: data.period,
      tag: tagView(data.tag || { id: tagId, name: tag, color: "" }),
      summary,
      series: data.series,
      categories: data.categories,
      records,
    })
  },
)

tool(
  "get_shopping",
  "查每月购物计划",
  "查询某个月起的购物计划：每月的收入、计划购买物品、待购/已购金额、剩余额度和使用率，可一次看未来几个月。",
  {
    month: MonthStr.optional().describe("起始月份，默认当月"),
    horizon: z.coerce
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe("往后看几个月，默认 6，最大 12"),
  },
  READ,
  async ({ month, horizon }) => {
    const data = await api(`/api/shopping${queryString({ month, horizon })}`)
    const incomes = data.incomes || []
    const items = data.items || []
    const summary = data.summary || {}
    const months = (data.months || []).map((row) => ({
      month: row.month,
      income: Number(row.income),
      planned: Number(row.planned),
      remaining: Number(row.remaining),
      usageRate: row.usageRate,
      status: row.status,
      itemCount: row.itemCount,
      purchasedCount: row.purchasedCount,
    }))
    const lines = [
      `${data.month} 购物计划：收入 ¥${money(data.income)}（${data.incomeCount} 笔）｜计划 ¥${money(data.planned)}（${data.itemCount} 件：待购 ¥${money(summary.pendingTotal)} / ${summary.pendingCount} 件，已购 ¥${money(summary.purchasedTotal)} / ${summary.purchasedCount} 件）｜剩余 ¥${money(data.remaining)}｜使用率 ${percent(data.usageRate)}｜${STATUS_TEXT[data.status] || data.status}`,
      `收入：`,
      ...listText(incomes, (row) => `- ${shoppingLine(row)}`),
      `物品：`,
      ...listText(items, (row) => `- ${shoppingLine(row)}`),
      `各月概览：`,
      ...listText(months, (row) => `- ${monthLine(row)}`),
    ]
    return reply(lines.join("\n"), {
      month: data.month,
      incomes,
      items,
      summary,
      income: Number(data.income),
      planned: Number(data.planned),
      remaining: Number(data.remaining),
      usageRate: data.usageRate,
      status: data.status,
      months,
    })
  },
)

tool(
  "list_recurring",
  "查定期账单",
  "查询定期账单规则（房租、订阅、工资等周期性账目）、7 天内即将到期的、已到期未处理的和待确认的生成记录。",
  {},
  READ,
  async () => {
    const data = await api("/api/recurring")
    const rules = (data.rules || []).map(ruleView)
    const sections = [
      [`定期规则 ${rules.length} 条：`, rules.map(ruleLine)],
      [
        `7 天内到期 ${(data.upcoming || []).length} 条：`,
        (data.upcoming || []).map(ruleLine),
      ],
      [
        `已到期未处理 ${(data.due || []).length} 条：`,
        (data.due || []).map(ruleLine),
      ],
      [
        `待确认生成 ${(data.pending || []).length} 条：`,
        (data.pending || []).map(generationLine),
      ],
    ]
    const lines = [`今天 ${data.today}`]
    for (const [title, rows] of sections)
      lines.push(
        title,
        ...(rows.length ? rows.map((row) => `- ${row}`) : ["（无）"]),
      )
    return reply(lines.join("\n"), {
      today: data.today,
      rules,
      upcoming: (data.upcoming || []).map(ruleView),
      due: (data.due || []).map(ruleView),
      pending: data.pending || [],
    })
  },
)

tool(
  "list_trash",
  "查回收站",
  "分页查询回收站里已删除的账目（保留 30 天后自动清除），可按关键词筛选。",
  {
    page: z.coerce.number().int().min(1).optional().describe("页码，默认 1"),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("每页条数，默认 20，最大 100"),
    query: S.optional().describe("关键词，匹配项目、备注、分类"),
  },
  READ,
  async ({ page, pageSize, query }) => {
    const data = await api(
      `/api/trash${queryString({ page, pageSize, query })}`,
    )
    const records = data.records || []
    const lines = [
      `回收站共 ${data.total} 条｜第 ${data.page}/${data.totalPages} 页（保留 ${data.retentionDays} 天）`,
    ]
    if (records.length)
      lines.push(
        ...records.map(
          (row) =>
            `${txnLine(row)}｜删除于 ${String(row.deletedAt || "").slice(0, 10)}｜${row.expiresAt ? `${row.expiresAt.slice(0, 10)} 自动清除` : ""}`,
        ),
      )
    else lines.push("（回收站是空的）")
    return reply(lines.join("\n"), {
      total: data.total,
      page: data.page,
      pageSize: data.pageSize,
      totalPages: data.totalPages,
      retentionDays: data.retentionDays,
      records: records.map((row) => ({
        ...txnView(row),
        deletedAt: row.deletedAt || null,
        expiresAt: row.expiresAt || null,
      })),
    })
  },
)

tool(
  "get_management",
  "查基础资料全量",
  "查询轻账设置里的全部基础资料：账户（含停用的和往来对象）、项目字典、分类（含 id、启用状态、使用笔数、合并去向）、预算和标签。改分类、改预算等管理操作前用它拿 id。",
  {},
  READ,
  async () => {
    const data = await api("/api/management")
    const accounts = (data.accounts || []).map(accountView)
    const projects = (data.projects || []).map((row) => ({
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
    }))
    const categories = (data.categories || []).map(categoryView)
    const budgets = (data.budgets || []).map(budgetView)
    const periodBudgets = (data.periodBudgets || []).map((row) => ({
      ...row,
      amount: Number(row.amount),
    }))
    const tags = (data.tags || []).map(tagView)
    const disabledProjects = projects.filter((row) => !row.enabled)
    const lines = [
      `账户 ${accounts.length} 个：`,
      ...listText(accounts, (row) => `- ${accountLine(row)}`),
      `分类 ${categories.length} 个：`,
      ...listText(categories, (row) => `- ${categoryLine(row)}`),
      `预算 ${budgets.length} 条：`,
      ...listText(
        budgets,
        (row) =>
          `- ${row.month}｜${row.category1 || "总预算"}｜¥${money(row.amount)}｜id=${row.id}`,
      ),
      `周期预算 ${periodBudgets.length} 条：`,
      ...listText(
        periodBudgets,
        (row) =>
          `- ${row.startDate} 到 ${row.endDate}｜${row.category1 || "总预算"}｜¥${money(row.amount)}｜id=${row.id}`,
      ),
      `标签 ${tags.length} 个：`,
      ...listText(
        tags,
        (row) =>
          `- ${row.name}｜${row.enabled ? "启用" : "停用"}｜id=${row.id}`,
      ),
      `项目字典 ${projects.length} 个${disabledProjects.length ? `，其中停用 ${disabledProjects.length} 个（${disabledProjects.map((row) => row.name).join("、")}）` : ""}`,
    ]
    return reply(lines.join("\n"), {
      accounts,
      projects,
      categories,
      budgets,
      periodBudgets,
      tags,
    })
  },
)

// ======== 账目 ========

const TxnRecordInput = z.object({
  date: DateStr.optional().describe("记账日期，不填为今天"),
  amount: z.coerce.number().positive().describe("金额（元，正数）"),
  direction: Direction.optional().describe("默认 expense 支出"),
  item: S.min(1).describe("项目名称，如「地铁」「瑞幸咖啡」"),
  category1: S.optional().describe(
    "一级分类，从 get_dictionaries 里选；不填记为「其他」",
  ),
  category2: S.optional().describe("二级分类；不填记为「待分类」"),
  accountId: AccountId.optional().describe(
    '付款账户 id；"none" 表示不记账户；不填则用默认付款账户，没有默认账户就不记账户',
  ),
  tagNames: TagNames.optional(),
  tagIds: TagIds.optional(),
  note: Note.optional(),
})

function pick(source, keys) {
  const picked = {}
  for (const key of keys)
    if (source[key] !== undefined && source[key] !== null)
      picked[key] = source[key]
  return picked
}

tool(
  "create_transactions",
  "记账",
  "在轻账里新增一笔或多笔账目，会真实写入数据。分类从 get_dictionaries 里选；支出金额传正数即可，方向由 direction 决定。记错了用 update_transaction 改或 delete_transactions 删除。",
  {
    records: z
      .array(TxnRecordInput)
      .min(1)
      .describe("要记的账目，可一次记多笔"),
  },
  WRITE,
  async ({ records }) => {
    const body = records.map((record) =>
      pick(record, [
        "date",
        "amount",
        "direction",
        "item",
        "category1",
        "category2",
        "accountId",
        "tagNames",
        "tagIds",
        "note",
      ]),
    )
    const data = await api("/api/transactions", {
      method: "POST",
      body: { records: body },
    })
    const created = data.records || []
    return reply(
      [
        `已记 ${created.length} 笔：`,
        ...created.map((row) => `- ${txnLine(row)}`),
      ].join("\n"),
      { records: created.map(txnView) },
    )
  },
)

tool(
  "update_transaction",
  "改账目",
  "修改轻账里的一笔账目，只传要改的字段，其余保持不变。会真实写入数据。",
  {
    id: IntId.describe("账目 id"),
    date: DateStr.optional(),
    amount: z.coerce.number().positive().optional().describe("金额（正数）"),
    direction: Direction.optional().describe("改成支出还是收入"),
    item: S.min(1).optional().describe("项目名称"),
    category1: S.optional().describe("一级分类"),
    category2: S.optional().describe("二级分类"),
    accountId: AccountId.optional().describe(
      '付款账户 id；"none" 改为不记账户',
    ),
    tagNames: z
      .array(S.min(1))
      .optional()
      .describe("替换为这些标签（按名字）；传空数组 [] 清空标签"),
    tagIds: z
      .array(S.min(1))
      .optional()
      .describe("替换为这些标签（按 id）；传空数组 [] 清空标签"),
    note: S.max(500).optional().describe("备注；传空字符串清空"),
  },
  WRITE,
  async ({ id, ...changes }) => {
    const body = pick(changes, [
      "date",
      "amount",
      "direction",
      "item",
      "category1",
      "category2",
      "accountId",
      "tagNames",
      "tagIds",
      "note",
    ])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/transactions/${id}`, { method: "PUT", body })
    return reply(`已修改：${txnLine(data.record)}`, {
      record: txnView(data.record),
    })
  },
)

tool(
  "bulk_categorize",
  "批量改账目分类",
  "把多笔账目一次性改到同一个「一级/二级」分类。会真实写入数据，不影响金额、日期等其他字段。",
  {
    ids: TxnIds,
    category1: S.min(1).describe("一级分类"),
    category2: S.min(1).describe("二级分类"),
  },
  WRITE,
  async ({ ids, category1, category2 }) => {
    const data = await api("/api/transactions/bulk-categorize", {
      method: "POST",
      body: { ids, category1, category2 },
    })
    return reply(
      `已把 ${data.updated} 笔账目（${ids.join("、")}）改为「${category1}/${category2}」`,
      { updated: data.updated, ids, category1, category2 },
    )
  },
)

tool(
  "delete_transactions",
  "删除账目",
  "把账目移入回收站（软删除），不影响分类和项目的其他账目；30 天内可用 restore_transactions 恢复，到期自动清除。",
  { ids: TxnIds },
  WRITE,
  async ({ ids }) => {
    const removed = []
    const missing = []
    for (const id of ids) {
      const data = await api(`/api/transactions/${id}`, { method: "DELETE" })
      ;(data.ok ? removed : missing).push(id)
    }
    return reply(
      `已移入回收站 ${removed.length} 笔：${removed.join("、") || "无"}${missing.length ? `；以下编号不存在或已在回收站：${missing.join("、")}` : ""}`,
      { deleted: removed, missing },
    )
  },
)

tool(
  "restore_transactions",
  "从回收站恢复账目",
  "把回收站里的账目恢复为正常账目。id 从 list_trash 拿。",
  { ids: TxnIds },
  WRITE,
  async ({ ids }) => {
    const data = await api("/api/trash/restore", {
      method: "POST",
      body: { ids },
    })
    return reply(`已从回收站恢复 ${data.restored} 笔：${ids.join("、")}`, {
      restored: data.restored,
      ids,
    })
  },
)

tool(
  "purge_transactions",
  "彻底删除回收站账目",
  "把回收站里指定的账目永久删除，不可恢复。只对已在回收站里的账目有效；调用前确认用户确实要彻底删除。",
  { ids: TxnIds.describe("要彻底删除的账目 id，需已在回收站里") },
  DESTROY,
  async ({ ids }) => {
    const data = await api("/api/trash/purge", {
      method: "POST",
      body: { ids },
    })
    return reply(`已彻底删除 ${data.purged} 笔：${ids.join("、")}`, {
      purged: data.purged,
      ids,
    })
  },
)

tool(
  "empty_trash",
  "清空回收站",
  "把回收站里的全部账目永久删除，不可恢复。调用前先用 list_trash 看清内容并取得用户同意，再把 confirm 传 true。",
  {
    confirm: z.boolean().describe("确认清空：必须显式传 true，否则不会执行"),
  },
  DESTROY,
  async ({ confirm }) => {
    if (confirm !== true)
      fail("清空回收站不可恢复，需要用户确认后把 confirm 传 true")
    const data = await api("/api/trash", { method: "DELETE" })
    return reply(`回收站已清空，永久删除 ${data.purged} 笔`, {
      purged: data.purged,
    })
  },
)

// ======== 账户与资金 ========

tool(
  "create_account",
  "新建账户",
  "在轻账里新建一个资产、信用或贷款账户，会真实写入数据。往来对象（人）用 create_lending_contact 建。",
  {
    name: S.min(1).max(80).describe("账户名称"),
    type: AccountType,
    openingBalance: z.coerce
      .number()
      .min(0)
      .optional()
      .describe("期初可用额度（信用/贷款填欠款额），默认 0"),
    balanceDate: DateStr.optional().describe("额度起算日，默认今天"),
    isDefault: z
      .boolean()
      .optional()
      .describe("是否设为日常默认付款账户，默认 false"),
  },
  WRITE,
  async ({ name, type, openingBalance, balanceDate, isDefault }) => {
    const data = await api("/api/finance/accounts", {
      method: "POST",
      body: pick({ name, type, openingBalance, balanceDate, isDefault }, [
        "name",
        "type",
        "openingBalance",
        "balanceDate",
        "isDefault",
      ]),
    })
    const account = accountView(data)
    return reply(`已新建账户：${accountLine(account)}`, { account })
  },
)

tool(
  "update_account",
  "修改账户",
  "修改账户名称、期初额度，或设置/取消默认付款账户、启用/停用。只传要改的字段。",
  {
    id: AccountId.describe("账户 id"),
    name: S.min(1).max(80).optional(),
    openingBalance: z.coerce
      .number()
      .min(0)
      .optional()
      .describe("期初可用额度"),
    isDefault: z.boolean().optional().describe("是否设为默认付款账户"),
    enabled: z.boolean().optional().describe("true 启用 / false 停用"),
  },
  WRITE,
  async ({ id, ...changes }) => {
    const body = pick(changes, [
      "name",
      "openingBalance",
      "isDefault",
      "enabled",
    ])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/finance/accounts/${encode(id)}`, {
      method: "PATCH",
      body,
    })
    const account = accountView(data)
    return reply(`已修改账户：${accountLine(account)}`, { account })
  },
)

tool(
  "reconcile_account",
  "校准账户余额",
  "按实际可用额度校准账户：轻账会记一笔差额（额度校准），把账户余额对齐到你给的实际值。校准记录可用 delete_adjustment 撤销。",
  {
    id: AccountId.describe("账户 id"),
    balance: z.coerce.number().describe("账户当前实际的可用余额/额度"),
    note: Note.optional().describe("默认「余额校准」"),
  },
  WRITE,
  async ({ id, balance, note }) => {
    const data = await api(`/api/finance/accounts/${encode(id)}/reconcile`, {
      method: "POST",
      body: pick({ balance, note }, ["balance", "note"]),
    })
    return reply(
      `已校准：调整 ${signed(data.adjusted)}，当前余额 ¥${money(data.balance)}${data.id ? `（校准记录 id=${data.id}，可用 delete_adjustment 撤销）` : "（与账面一致，无需调整）"}`,
      data,
    )
  },
)

tool(
  "delete_account",
  "删除账户",
  "删除一个余额为零且没有账目、转账、校准、往来记录的账户。不满足条件时轻账会拒绝并说明原因。",
  { id: AccountId.describe("账户 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/finance/accounts/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已删除账户 id=${data.id}`, data)
  },
)

tool(
  "create_transfer",
  "记一笔转账",
  "记录两个账户之间的资金转移（转账、还信用卡、贷款放款等，轻账按账户类型自动判断），会真实写入数据。可用 delete_transfer 撤销。",
  {
    date: DateStr.describe("转账日期"),
    amount: z.coerce.number().positive().describe("金额（元）"),
    fromAccountId: AccountId.describe("转出账户 id"),
    toAccountId: AccountId.describe("转入账户 id"),
    note: Note.optional(),
  },
  WRITE,
  async ({ date, amount, fromAccountId, toAccountId, note }) => {
    const data = await api("/api/finance/transfers", {
      method: "POST",
      body: pick({ date, amount, fromAccountId, toAccountId, note }, [
        "date",
        "amount",
        "fromAccountId",
        "toAccountId",
        "note",
      ]),
    })
    const transfer = transferView(data)
    return reply(`已记录：${transferLine(transfer)}`, { transfer })
  },
)

tool(
  "delete_transfer",
  "撤销一笔转账",
  "撤销一笔账户间的资金移动（转账、放款、还款本金），账户余额随之还原。属于人情往来的资金移动要用 delete_lending_entry 或 reverse_lending_settlement。",
  { id: Id.describe("资金移动 id，从 get_finance 的最近资金移动里拿") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/finance/transfers/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已撤销资金移动 id=${data.id}`, data)
  },
)

tool(
  "delete_adjustment",
  "撤销额度校准",
  "撤销一次账户额度校准，账户余额随之还原。校准记录 id 在 reconcile_account 的返回里。",
  { id: Id.describe("校准记录 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/finance/adjustments/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已撤销额度校准 id=${data.id}`, data)
  },
)

tool(
  "create_repayment",
  "记一笔还款",
  "记录用资产或信用账户偿还信用卡/贷款：本金做一笔转账，利息和手续费（大于 0 时）自动记一笔「财务费用」支出。会真实写入数据。",
  {
    date: DateStr.describe("还款日期"),
    principal: z.coerce.number().positive().describe("偿还本金（元）"),
    fromAccountId: AccountId.describe("付款账户 id（不能是贷款账户）"),
    toAccountId: AccountId.describe("收款账户 id，必须是信用账户或贷款账户"),
    interest: z.coerce
      .number()
      .min(0)
      .optional()
      .describe("利息（元），默认 0"),
    fee: z.coerce.number().min(0).optional().describe("手续费（元），默认 0"),
    note: Note.optional(),
  },
  WRITE,
  async ({
    date,
    principal,
    fromAccountId,
    toAccountId,
    interest,
    fee,
    note,
  }) => {
    const data = await api("/api/finance/repayments", {
      method: "POST",
      body: pick(
        { date, principal, fromAccountId, toAccountId, interest, fee, note },
        [
          "date",
          "principal",
          "fromAccountId",
          "toAccountId",
          "interest",
          "fee",
          "note",
        ],
      ),
    })
    const transfer = transferView(data.transfer)
    return reply(
      `已记录还款：${transferLine(transfer)}｜本金 ¥${money(data.principal)}｜利息 ¥${money(data.interest)}｜手续费 ¥${money(data.fee)}${data.expense ? `｜另记支出 #${data.expense.id}「${data.expense.item}」¥${money(data.expense.amount)}` : ""}`,
      {
        transfer,
        expense: data.expense,
        principal: Number(data.principal),
        interest: Number(data.interest),
        fee: Number(data.fee),
      },
    )
  },
)

// ======== 人情往来 ========

tool(
  "create_lending_contact",
  "新建往来对象",
  "新建一个人情往来对象（借你钱或你欠钱的人）。会真实写入数据。",
  { name: S.min(1).max(80).describe("往来对象名称") },
  WRITE,
  async ({ name }) => {
    const data = await api("/api/lending/contacts", {
      method: "POST",
      body: { name },
    })
    const account = accountView(data)
    return reply(`已新建往来对象：${accountLine(account)}`, {
      contact: accountView(data),
    })
  },
)

tool(
  "update_lending_contact",
  "修改往来对象",
  "修改往来对象的名称或启用/停用。",
  {
    id: ContactId.describe("往来对象 id"),
    name: S.min(1).max(80).optional(),
    enabled: z.boolean().optional().describe("true 启用 / false 停用"),
  },
  WRITE,
  async ({ id, name, enabled }) => {
    const body = pick({ name, enabled }, ["name", "enabled"])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/lending/contacts/${encode(id)}`, {
      method: "PATCH",
      body,
    })
    const account = accountView(data)
    return reply(`已修改往来对象：${accountLine(account)}`, {
      contact: account,
    })
  },
)

tool(
  "delete_lending_contact",
  "删除往来对象",
  "删除一个结清且没有任何往来记录的往来对象。还有记录时轻账会拒绝并说明原因。",
  { id: ContactId.describe("往来对象 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/lending/contacts/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已删除往来对象 id=${data.id}`, data)
  },
)

tool(
  "create_lending_entry",
  "记一笔人情往来",
  "记一笔垫付、代付或借入，会真实写入数据并联动账户资金。kind：advance 垫付（你先替对方付钱，对方欠你，应收）/ covered 代付（对方替你付钱，你欠对方，应付，同时记一笔支出）/ borrow 借入（对方向你的账户转钱，你欠对方，应付）。可用 delete_lending_entry 撤销。",
  {
    kind: z
      .enum(["advance", "covered", "borrow"])
      .describe(
        "advance 垫付（应收）/ covered 代付（应付，记支出）/ borrow 借入（应付）",
      ),
    amount: z.coerce.number().positive().describe("这次往来的总金额（元）"),
    date: DateStr.optional().describe("默认今天"),
    item: S.max(80).optional().describe("项目名，默认「垫付」「代付」「借入」"),
    note: Note.optional(),
    dueDate: DateStr.optional().describe("约定的归还日期"),
    contactId: ContactId.optional().describe(
      "往来对象 id；和 contactName 二选一",
    ),
    contactName: S.optional().describe("往来对象名称，不存在时自动新建"),
    accountId: AccountId.optional().describe(
      "advance / borrow 时自己用的资金账户 id（不能是往来对象）",
    ),
    selfAmount: z.coerce
      .number()
      .min(0)
      .optional()
      .describe("advance 时自己那份的金额，会单独记一笔自己的支出"),
    category1: S.min(1)
      .max(40)
      .optional()
      .describe("连带记的那笔支出的一级分类；covered 或填了 selfAmount 时必填"),
    category2: S.min(1)
      .max(40)
      .optional()
      .describe("连带记的那笔支出的二级分类；covered 或填了 selfAmount 时必填"),
    tagNames: TagNames.optional().describe("连带记的那笔支出的标签"),
    tagIds: TagIds.optional().describe("连带记的那笔支出的标签"),
  },
  WRITE,
  async (input) => {
    const needsCategory =
      input.kind === "covered" || Number(input.selfAmount) > 0
    if (needsCategory && !(input.category1 && input.category2))
      fail("这种往来会连带记一笔自己的支出，需要同时给 category1 和 category2")
    const data = await api("/api/lending/entries", {
      method: "POST",
      body: pick(input, [
        "kind",
        "amount",
        "date",
        "item",
        "note",
        "dueDate",
        "contactId",
        "contactName",
        "accountId",
        "selfAmount",
        "category1",
        "category2",
        "tagNames",
        "tagIds",
      ]),
    })
    const entry = entryView(data)
    return reply(`已记录往来：${entryLine(entry)}`, { entry })
  },
)

tool(
  "delete_lending_entry",
  "撤销一笔人情往来",
  "撤销一笔往来及其关联的资金移动和支出账目（账目进回收站）。会真实改动数据。",
  { id: Id.describe("往来明细 id，从 get_lending 拿") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/lending/entries/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已撤销往来 id=${data.id}`, data)
  },
)

tool(
  "settle_lending",
  "结算人情往来",
  "记录收回或还钱：按某一笔结算（给 entryId），或按人结算（给 contactId 或 contactName，对方同时有应收和应付时要给 direction），钱按时间从早到晚逐笔冲抵。会真实写入数据并联动账户，可用 reverse_lending_settlement 撤销某次结算。",
  {
    amount: z.coerce
      .number()
      .positive()
      .describe("结算金额（元），不能超过待结清金额"),
    accountId: AccountId.describe(
      "自己的资金账户 id：收款就是钱进这个账户，还钱就是从这个账户出",
    ),
    date: DateStr.optional().describe("默认今天"),
    entryId: Id.optional().describe("只结算这一笔往来；不给则按往来对象结算"),
    contactId: ContactId.optional().describe("往来对象 id；按人结算时给"),
    contactName: S.optional().describe(
      "往来对象名称；按人结算时和 contactId 二选一",
    ),
    direction: z
      .enum(["receivable", "payable"])
      .optional()
      .describe(
        "按人结算且对方同时有应收应付时必填：receivable 收回 / payable 还钱",
      ),
    note: Note.optional(),
  },
  WRITE,
  async (input) => {
    const data = await api("/api/lending/settlements", {
      method: "POST",
      body: pick(input, [
        "amount",
        "accountId",
        "date",
        "entryId",
        "contactId",
        "contactName",
        "direction",
        "note",
      ]),
    })
    const settled = data.settled || []
    return reply(
      `已结算：${data.contactName}｜${LENDING_TEXT[data.direction] || data.direction}｜${data.date}｜¥${money(data.amount)}\n${settled.map((row) => `- 往来 id=${row.entryId}「${row.item}」冲抵 ¥${money(row.amount)}${row.cleared ? "，已结清" : ""}（结算记录 id=${row.id}）`).join("\n") || "（没有冲抵任何往来）"}`,
      data,
    )
  },
)

tool(
  "reverse_lending_settlement",
  "撤销一次往来结算",
  "撤销某一次结算，对应的往来恢复为未结清，资金移动一并撤销。结算记录 id 在 settle_lending 的返回里。",
  { id: Id.describe("结算记录 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/lending/settlements/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已撤销结算 id=${data.id}`, data)
  },
)

// ======== 标签 ========

tool(
  "create_tag",
  "新建标签",
  "新建一个消费标签，会真实写入数据。记账时直接写 tagNames 也会自动建标签。",
  {
    name: S.min(1).max(40).describe("标签名"),
    color: Color.optional().describe("标签颜色，默认 #0f766e"),
  },
  WRITE,
  async ({ name, color }) => {
    const data = await api("/api/tags", {
      method: "POST",
      body: pick({ name, color }, ["name", "color"]),
    })
    const tag = tagView(data)
    return reply(`已新建标签：${tag.name}｜id=${tag.id}`, { tag })
  },
)

tool(
  "update_tag",
  "修改标签",
  "修改标签的名称、颜色，或启用/停用。",
  {
    id: Id.describe("标签 id"),
    name: S.min(1).max(40).optional(),
    color: Color.optional(),
    enabled: z.boolean().optional().describe("true 启用 / false 停用"),
  },
  WRITE,
  async ({ id, name, color, enabled }) => {
    const body = pick({ name, color, enabled }, ["name", "color", "enabled"])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/tags/${encode(id)}`, { method: "PATCH", body })
    const tag = tagView(data)
    return reply(
      `已修改标签：${tag.name}｜${tag.enabled ? "启用" : "停用"}｜id=${tag.id}`,
      { tag },
    )
  },
)

tool(
  "delete_tag",
  "删除标签",
  "删除一个标签，账目本身保留，只是不再带这个标签。会真实改动数据。",
  { id: Id.describe("标签 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/tags/${encode(id)}`, { method: "DELETE" })
    return reply(
      `已删除标签 id=${data.id}，从 ${data.detachedTransactions} 笔账目上摘除`,
      data,
    )
  },
)

// ======== 每月购物计划 ========

tool(
  "create_shopping_income",
  "加购物计划收入",
  "给某个月的购物计划加一笔收入（工资、奖金等），会真实写入数据。",
  {
    month: MonthStr.optional().describe("月份，默认当月"),
    name: S.min(1).max(80).describe("收入名称，如「工资」"),
    amount: z.coerce.number().positive().describe("金额（元）"),
    note: Note.optional(),
  },
  WRITE,
  async (input) => {
    const data = await api("/api/shopping/incomes", {
      method: "POST",
      body: pick(input, ["month", "name", "amount", "note"]),
    })
    return reply(`已加入收入：${shoppingLine(data)}`, { income: data })
  },
)

tool(
  "update_shopping_income",
  "改购物计划收入",
  "修改某笔购物计划收入的月份、名称、金额或备注，只传要改的字段。",
  {
    id: Id.describe("收入 id"),
    month: MonthStr.optional(),
    name: S.min(1).max(80).optional(),
    amount: z.coerce.number().positive().optional(),
    note: S.max(500).optional(),
  },
  WRITE,
  async ({ id, ...changes }) => {
    const body = pick(changes, ["month", "name", "amount", "note"])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/shopping/incomes/${encode(id)}`, {
      method: "PATCH",
      body,
    })
    return reply(`已修改收入：${shoppingLine(data)}`, { income: data })
  },
)

tool(
  "delete_shopping_income",
  "删除购物计划收入",
  "删除某笔购物计划收入，会真实改动数据。",
  { id: Id.describe("收入 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/shopping/incomes/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已删除购物计划收入 id=${data.id}`, data)
  },
)

tool(
  "copy_previous_shopping_incomes",
  "复制上月收入到本月",
  "把上个月的购物计划收入原样复制到指定月份（该月必须还没有收入）。",
  { month: MonthStr.describe("目标月份，从它的上一个月复制") },
  WRITE,
  async ({ month }) => {
    const data = await api("/api/shopping/incomes/copy-previous", {
      method: "POST",
      body: { month },
    })
    return reply(
      `已把 ${data.from} 的 ${data.copied} 笔收入复制到 ${data.month}：\n${(data.incomes || []).map((row) => `- ${shoppingLine(row)}`).join("\n")}`,
      data,
    )
  },
)

tool(
  "create_shopping_item",
  "加购物计划物品",
  "给某个月的购物计划加一件计划购买的物品，会真实写入数据。",
  {
    month: MonthStr.optional().describe("月份，默认当月"),
    name: S.min(1).max(80).describe("物品名称"),
    amount: z.coerce.number().positive().describe("金额（元）"),
    purchased: z.boolean().optional().describe("是否已购买，默认 false"),
    note: Note.optional(),
  },
  WRITE,
  async (input) => {
    let data = await api("/api/shopping/items", {
      method: "POST",
      body: pick(input, ["month", "name", "amount", "note"]),
    })
    if (input.purchased === true)
      data = await api(`/api/shopping/items/${encode(data.id)}`, {
        method: "PATCH",
        body: { purchased: true },
      })
    return reply(`已加入物品：${shoppingLine(data)}`, { item: data })
  },
)

tool(
  "update_shopping_item",
  "改购物计划物品",
  "修改某件计划物品的月份、名称、金额、备注或购买状态，只传要改的字段。",
  {
    id: Id.describe("物品 id"),
    month: MonthStr.optional(),
    name: S.min(1).max(80).optional(),
    amount: z.coerce.number().positive().optional(),
    purchased: z
      .boolean()
      .optional()
      .describe("true 标记为已购买 / false 恢复为待购"),
    note: S.max(500).optional(),
  },
  WRITE,
  async ({ id, ...changes }) => {
    const body = pick(changes, ["month", "name", "amount", "purchased", "note"])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/shopping/items/${encode(id)}`, {
      method: "PATCH",
      body,
    })
    return reply(`已修改物品：${shoppingLine(data)}`, { item: data })
  },
)

tool(
  "delete_shopping_item",
  "删除购物计划物品",
  "删除某件计划物品，会真实改动数据。",
  { id: Id.describe("物品 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/shopping/items/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已删除购物计划物品 id=${data.id}`, data)
  },
)

// ======== 定期账单 ========

const RecurringFields = {
  frequency: z
    .enum(["daily", "weekly", "monthly", "yearly"])
    .describe("daily 每天 / weekly 每周 / monthly 每月 / yearly 每年"),
  interval: z.coerce
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("间隔几个周期，默认 1"),
  dayOfMonth: z.coerce
    .number()
    .int()
    .min(1)
    .max(31)
    .optional()
    .describe("每月/每年几号，默认取开始日期的日"),
  startDate: DateStr.describe("开始日期（首次生成日）"),
  endDate: DateStr.optional().describe("结束日期，不填长期有效"),
  amount: z.coerce.number().positive().describe("金额（元）"),
  direction: Direction.optional().describe("默认 expense 支出"),
  item: S.min(1).max(80).describe("项目名称，如「房租」"),
  category1: S.min(1).max(40).describe("一级分类"),
  category2: S.min(1).max(40).describe("二级分类"),
  accountId: S.optional().describe('记账用的账户 id；"none" 或不填为不记账户'),
  note: S.max(500).optional(),
  autoCreate: z
    .boolean()
    .optional()
    .describe("到点是否自动记账，默认 true；false 则到点生成待确认记录"),
  enabled: z.boolean().optional().describe("是否启用，默认 true"),
}

tool(
  "create_recurring_rule",
  "新建定期账单",
  "新建一条定期账单规则（房租、订阅、工资等），到点由轻账自动记账或生成待确认记录。会真实写入数据。",
  RecurringFields,
  WRITE,
  async (input) => {
    const data = await api("/api/recurring", {
      method: "POST",
      body: pick(input, Object.keys(RecurringFields)),
    })
    const rule = ruleView(data)
    return reply(`已新建定期账单：${ruleLine(rule)}`, { rule })
  },
)

tool(
  "update_recurring_rule",
  "修改定期账单",
  "修改一条定期账单规则，只传要改的字段，其余沿用原值。",
  {
    id: Id.describe("规则 id"),
    ...Object.fromEntries(
      Object.entries(RecurringFields).map(([key, schema]) => [
        key,
        schema.optional(),
      ]),
    ),
    nextRunDate: DateStr.optional().describe("手动调整下次生成日期"),
  },
  WRITE,
  async ({ id, ...changes }) => {
    const body = pick(changes, [...Object.keys(RecurringFields), "nextRunDate"])
    if (!Object.keys(body).length) fail("至少提供一个要修改的字段")
    const data = await api(`/api/recurring/${encode(id)}`, {
      method: "PATCH",
      body,
    })
    const rule = ruleView(data)
    return reply(`已修改定期账单：${ruleLine(rule)}`, { rule })
  },
)

tool(
  "delete_recurring_rule",
  "删除定期账单",
  "删除一条定期账单规则，已经生成的账目不受影响。",
  { id: Id.describe("规则 id") },
  DESTROY,
  async ({ id }) => {
    const data = await api(`/api/recurring/${encode(id)}`, { method: "DELETE" })
    return reply(`已删除定期账单 id=${data.id}`, data)
  },
)

tool(
  "skip_recurring",
  "跳过下一期",
  "跳过某条定期账单的下一次生成，下次日期顺延一个周期。",
  { id: Id.describe("规则 id") },
  WRITE,
  async ({ id }) => {
    const data = await api(`/api/recurring/${encode(id)}/skip`, {
      method: "POST",
      body: {},
    })
    const rule = ruleView(data)
    return reply(`已跳过下一期：${ruleLine(rule)}`, { rule })
  },
)

tool(
  "generate_recurring_now",
  "立即生成一期账目",
  "不管是否到点，立刻按规则的下次生成日期记一笔账目，下次日期顺延一个周期。会真实写入数据。",
  { id: Id.describe("规则 id") },
  WRITE,
  async ({ id }) => {
    const data = await api(`/api/recurring/${encode(id)}/generate`, {
      method: "POST",
      body: {},
    })
    return reply(
      `已生成：${data.status === "created" ? `记了一笔账目 #${data.transactionId}` : `状态 ${data.status}`}`,
      data,
    )
  },
)

tool(
  "confirm_recurring_pending",
  "确认待生成的定期账单",
  "把一条待确认的定期账单生成记录确认为真实账目。待确认记录 id 从 list_recurring 拿。",
  { id: Id.describe("待确认生成记录的 id") },
  WRITE,
  async ({ id }) => {
    const data = await api(`/api/recurring/pending/${encode(id)}/confirm`, {
      method: "POST",
      body: {},
    })
    return reply(`已确认为账目：${txnLine(data.transaction)}`, {
      generation: data.generation,
      transaction: txnView(data.transaction),
    })
  },
)

tool(
  "dismiss_recurring_pending",
  "忽略待生成的定期账单",
  "把一条待确认的定期账单生成记录标记为跳过，不记账。",
  { id: Id.describe("待确认生成记录的 id") },
  WRITE,
  async ({ id }) => {
    const data = await api(`/api/recurring/pending/${encode(id)}/dismiss`, {
      method: "POST",
      body: {},
    })
    return reply(`已忽略，本次不记账（记录 id=${data.id}）`, data)
  },
)

// ======== 预算、分类和项目 ========

tool(
  "create_budget",
  "设预算",
  "给某个月设一笔预算：不给 category1 是当月总预算，给了就是该一级分类的预算。会真实写入数据。",
  {
    month: MonthStr,
    amount: z.coerce.number().positive().describe("预算金额（元）"),
    category1: S.optional().describe(
      "一级分类名，从 get_dictionaries 里选；不填为当月总预算",
    ),
  },
  WRITE,
  async ({ month, amount, category1 }) => {
    const data = await api("/api/management/budgets", {
      method: "POST",
      body: pick({ month, amount, category1 }, [
        "month",
        "amount",
        "category1",
      ]),
    })
    const budget = budgetView(data)
    return reply(
      `已设预算：${budget.month}｜${budget.category1 || "总预算"}｜¥${money(budget.amount)}｜id=${budget.id}`,
      { budget },
    )
  },
)

tool(
  "update_budget",
  "改预算",
  "修改一笔预算。月份和金额必填（沿用原值就原样再传一次），category1 不传表示改成总预算。",
  {
    id: Id.describe("预算 id，从 get_management 拿"),
    month: MonthStr,
    amount: z.coerce.number().positive().describe("预算金额（元）"),
    category1: S.optional().describe("一级分类名；不传表示总预算"),
  },
  WRITE,
  async ({ id, month, amount, category1 }) => {
    const data = await api(`/api/management/budgets/${encode(id)}`, {
      method: "PATCH",
      body: pick({ month, amount, category1 }, [
        "month",
        "amount",
        "category1",
      ]),
    })
    const budget = budgetView(data)
    return reply(
      `已修改预算：${budget.month}｜${budget.category1 || "总预算"}｜¥${money(budget.amount)}｜id=${budget.id}`,
      { budget },
    )
  },
)

tool(
  "delete_budget",
  "删除预算",
  "删除一笔预算，不影响账目。",
  { id: Id.describe("预算 id") },
  DESTROY,
  async ({ id }) => {
    await api(`/api/management/budgets/${encode(id)}`, { method: "DELETE" })
    return reply(`已删除预算 id=${id}`, { id, deleted: true })
  },
)

tool(
  "copy_previous_budgets",
  "复制上月预算到本月",
  "把上个月的预算原样复制到指定月份，该月已有的预算不会被覆盖。",
  { month: MonthStr.describe("目标月份，从它的上一个月复制") },
  WRITE,
  async ({ month }) => {
    const data = await api("/api/management/budgets/copy-previous", {
      method: "POST",
      body: { month },
    })
    return reply(
      `已把 ${data.from} 的预算复制到 ${data.to}：新增 ${data.copied} 条，已存在跳过 ${data.skipped} 条`,
      data,
    )
  },
)

tool(
  "get_period_budgets",
  "查周期预算",
  "查询与某个月有交集的周期预算（某天之前的预算）：起止日期、已用、剩余、还有几天、每天还能花多少。月份不填为当月。",
  { month: MonthStr.optional().describe("月份，默认当月") },
  READ,
  async ({ month }) => {
    const data = await api(
      `/api/management/period-budgets${queryString({ month: month || thisMonth() })}`,
    )
    const periodBudgets = (data.periodBudgets || []).map(periodBudgetView)
    const lines = [
      `${data.month} 的周期预算${periodBudgets.length ? "" : "：（无）"}`,
      ...periodBudgets.map((row) => `- ${periodBudgetLine(row)}`),
    ]
    return reply(lines.join("\n"), {
      month: data.month,
      today: data.today,
      periodBudgets,
    })
  },
)

tool(
  "create_period_budget",
  "设周期预算",
  "设一笔「某天之前」的预算：从 startDate 到 endDate（含当天）最多花 amount。endDate 和 days 二选一，days 表示含开始当天一共多少天。不给 category1 是总预算，给了就是该一级分类的预算。会真实写入数据。",
  {
    startDate: DateStr.optional().describe("开始日期，默认今天"),
    endDate: DateStr.optional().describe("结束日期（含当天），和 days 二选一"),
    days: z.coerce
      .number()
      .int()
      .min(1)
      .max(3660)
      .optional()
      .describe("天数（含开始当天），和 endDate 二选一"),
    amount: z.coerce.number().positive().describe("预算金额（元）"),
    category1: S.optional().describe(
      "一级分类名，从 get_dictionaries 里选；不填为总预算",
    ),
  },
  WRITE,
  async ({ startDate, endDate, days, amount, category1 }) => {
    const start = startDate || today()
    const end =
      endDate || (days ? addDaysText(start, Number(days) - 1) : undefined)
    if (!end) fail("endDate 和 days 至少填一个")
    const data = await api("/api/management/period-budgets", {
      method: "POST",
      body: pick(
        { startDate: start, endDate: end, amount, category1 },
        ["startDate", "endDate", "amount", "category1"],
      ),
    })
    const view =
      (await periodBudgetAfterWrite(data)) || periodBudgetView(data)
    return reply(
      `已设周期预算：${view.category1 || "总预算"}｜${view.startDate} 到 ${view.endDate}｜¥${money(view.amount)}｜id=${view.id}${view.phase ? `｜${periodBudgetPace(view)}` : ""}`,
      { periodBudget: view },
    )
  },
)

tool(
  "update_period_budget",
  "改周期预算",
  "修改一笔周期预算，只传要改的字段：startDate、endDate、amount、category1（传分类名就改成该分类预算，传空字符串改成总预算）。",
  {
    id: Id.describe("周期预算 id，从 get_period_budgets 拿"),
    startDate: DateStr.optional().describe("新的开始日期"),
    endDate: DateStr.optional().describe("新的结束日期（含当天）"),
    amount: z.coerce.number().positive().optional().describe("新的预算金额（元）"),
    category1: S.optional().describe("新的一级分类名；传空字符串表示改成总预算"),
  },
  WRITE,
  async ({ id, startDate, endDate, amount, category1 }) => {
    const body = pick(
      { startDate, endDate, amount, category1: category1 || null },
      ["startDate", "endDate", "amount"],
    )
    if (category1 !== undefined) body.category1 = category1 || null
    if (!Object.keys(body).length) fail("至少传一个要修改的字段")
    const data = await api(`/api/management/period-budgets/${encode(id)}`, {
      method: "PATCH",
      body,
    })
    const view =
      (await periodBudgetAfterWrite(data)) || periodBudgetView(data)
    return reply(
      `已修改周期预算：${view.category1 || "总预算"}｜${view.startDate} 到 ${view.endDate}｜¥${money(view.amount)}｜id=${view.id}${view.phase ? `｜${periodBudgetPace(view)}` : ""}`,
      { periodBudget: view },
    )
  },
)

tool(
  "delete_period_budget",
  "删除周期预算",
  "删除一笔周期预算，不影响账目和月预算。",
  { id: Id.describe("周期预算 id") },
  DESTROY,
  async ({ id }) => {
    await api(`/api/management/period-budgets/${encode(id)}`, {
      method: "DELETE",
    })
    return reply(`已删除周期预算 id=${id}`, { id, deleted: true })
  },
)

tool(
  "create_category",
  "新建分类",
  "新建一个「一级/二级」分类，会真实写入数据。记账时写了新的分类组合也会自动建。",
  {
    category1: S.min(1).max(40).describe("一级分类名"),
    category2: S.min(1).max(40).describe("二级分类名"),
    primaryIcon: Icon.optional().describe("一级分类图标名，默认沿用同级的"),
    secondaryIcon: Icon.optional().describe("二级分类图标名，默认 tag"),
  },
  WRITE,
  async (input) => {
    const data = await api("/api/management/categories", {
      method: "POST",
      body: pick(input, [
        "category1",
        "category2",
        "primaryIcon",
        "secondaryIcon",
      ]),
    })
    const category = categoryView(data)
    return reply(`已新建分类：${categoryLine(category)}`, { category })
  },
)

tool(
  "update_category",
  "改分类名",
  "修改一个分类的一级/二级名称，该分类下的历史账目会一并改到新分类。想保留旧分类、只挪账目请用 merge_category。",
  {
    id: Id.describe("分类 id，从 get_management 拿"),
    category1: S.min(1).max(40).describe("新的一级分类名"),
    category2: S.min(1).max(40).describe("新的二级分类名"),
    primaryIcon: Icon.optional(),
    secondaryIcon: Icon.optional(),
  },
  WRITE,
  async ({ id, ...input }) => {
    const data = await api(`/api/management/categories/${encode(id)}`, {
      method: "PATCH",
      body: pick(input, [
        "category1",
        "category2",
        "primaryIcon",
        "secondaryIcon",
      ]),
    })
    const category = categoryView(data.category)
    return reply(
      `已改分类：${categoryLine(category)}｜联动改了 ${data.updatedTransactions} 笔账目`,
      { category, updatedTransactions: data.updatedTransactions },
    )
  },
)

tool(
  "merge_category",
  "合并分类",
  "把一个分类下的全部账目并入另一个分类，原分类停用并标记为已合并。用于清理意思重复的分类，会真实改动历史账目的分类。",
  {
    id: Id.describe("要被合并掉的分类 id"),
    targetId: Id.describe("保留下来的目标分类 id"),
  },
  DESTROY,
  async ({ id, targetId }) => {
    const data = await api(`/api/management/categories/${encode(id)}/merge`, {
      method: "POST",
      body: { targetId },
    })
    const target = categoryView(data.target)
    return reply(
      `已把分类 id=${id} 并入「${target.category1}/${target.category2}」（id=${target.id}），改了 ${data.updatedTransactions} 笔账目`,
      { target, updatedTransactions: data.updatedTransactions },
    )
  },
)

tool(
  "delete_category",
  "删除二级分类",
  "删除一个没有任何账目（回收站里也没有）在用的二级分类。仍被使用或被预算引用时轻账会拒绝并说明原因。",
  { id: Id.describe("分类 id") },
  DESTROY,
  async ({ id }) => {
    await api(`/api/management/categories/${encode(id)}`, { method: "DELETE" })
    return reply(`已删除分类 id=${id}`, { id, deleted: true })
  },
)

tool(
  "rename_primary_category",
  "一级分类改名",
  "给一级分类改名，它下面的二级分类、历史账目和预算会一并改名。目标名不能是已存在的一级分类。",
  {
    from: S.min(1).max(40).describe("现在的一级分类名"),
    to: S.min(1).max(40).describe("新名称"),
  },
  WRITE,
  async ({ from, to }) => {
    const data = await api("/api/management/categories/primary/rename", {
      method: "PATCH",
      body: { from, to },
    })
    return reply(
      `已把一级分类「${from}」改名为「${to}」：联动 ${data.categories} 个二级分类、${data.updatedTransactions} 笔账目、${data.updatedBudgets} 条预算`,
      data,
    )
  },
)

tool(
  "update_primary_category_icon",
  "改一级分类图标",
  "修改一级分类的图标，它下面所有二级分类一并更换。",
  {
    name: S.min(1).max(40).describe("一级分类名"),
    primaryIcon: Icon.describe("图标名"),
  },
  WRITE,
  async ({ name, primaryIcon }) => {
    const data = await api(
      `/api/management/categories/primary/${encode(name)}/icon`,
      { method: "PATCH", body: { primaryIcon } },
    )
    return reply(
      `已把「${name}」的图标改为 ${data.primaryIcon}（${data.categories} 个分类）`,
      data,
    )
  },
)

tool(
  "delete_primary_category",
  "删除一级分类",
  "删除整个一级分类及其下所有二级分类。要求它们都没有账目和预算在用，否则轻账会拒绝并说明原因。",
  { name: S.min(1).max(40).describe("一级分类名") },
  DESTROY,
  async ({ name }) => {
    const data = await api(
      `/api/management/categories/primary/${encode(name)}`,
      { method: "DELETE" },
    )
    return reply(
      `已删除一级分类「${name}」及其 ${data.deleted} 个二级分类`,
      data,
    )
  },
)

tool(
  "create_project",
  "新建项目字典",
  "往项目字典里手动加一个项目名（记账时的 item 选项）。项目字典只能增和停用，不能删除。",
  { name: S.min(1).describe("项目名称") },
  WRITE,
  async ({ name }) => {
    const data = await api("/api/management/projects", {
      method: "POST",
      body: { name },
    })
    return reply(`已新建项目「${data.name}」｜id=${data.id}`, {
      project: { id: data.id, name: data.name, enabled: Boolean(data.enabled) },
    })
  },
)

tool(
  "set_enabled",
  "启用或停用基础资料",
  "启用或停用一个项目、二级分类、标签或账户。停用后不再出现在选项里，历史数据保留。",
  {
    type: z
      .enum(["projects", "categories", "tags", "accounts"])
      .describe(
        "projects 项目 / categories 二级分类 / tags 标签 / accounts 账户",
      ),
    id: Id.describe("对应资料的 id"),
    enabled: z.boolean().describe("true 启用 / false 停用"),
  },
  WRITE,
  async ({ type, id, enabled }) => {
    const data = await api(`/api/management/${type}/${encode(id)}/enabled`, {
      method: "PATCH",
      body: { enabled },
    })
    const name =
      data.name || (data.category1 ? `${data.category1}/${data.category2}` : id)
    const result =
      type === "accounts"
        ? accountView(data)
        : type === "categories"
          ? categoryView(data)
          : { id: data.id, name: data.name, enabled: Boolean(data.enabled) }
    return reply(
      `已${enabled ? "启用" : "停用"}「${name}」｜id=${data.id}`,
      result,
    )
  },
)

const transport = new StdioServerTransport()
await server.connect(transport)
console.error(`qingzhang-mcp 已启动，目标：${BASE}`)
