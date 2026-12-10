import type { Prisma, PrismaClient } from "@prisma/client"

const DAY_MS = 86_400_000
export const MAX_PERIOD_DAYS = 3660

export type PeriodBudgetRow = {
  id: string
  startDate: Date
  endDate: Date
  category1: string | null
  amount: Prisma.Decimal
}

export type PeriodBudgetView = {
  id: string
  startDate: string
  endDate: string
  category1: string | null
  amount: number
  used: number
  remaining: number
  usageRate: number
  status: "normal" | "warning" | "over"
  phase: "upcoming" | "active" | "ended"
  totalDays: number
  elapsedDays: number
  remainingDays: number
  daysBeforeStart: number
  dailyAmount: number
  dailyRemaining: number | null
}

const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`)
const dateString = (value: Date) => value.toISOString().slice(0, 10)

/** 校验 YYYY-MM-DD 且是真实存在的日期（拒绝 2026-02-30），无效时返回空串。 */
export function dateText(value: unknown) {
  const text = String(value || "")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return ""
  const date = utcDate(text)
  if (Number.isNaN(date.getTime())) return ""
  return dateString(date) === text ? text : ""
}

export function dayDiff(start: string, end: string) {
  return Math.round((utcDate(end).getTime() - utcDate(start).getTime()) / DAY_MS)
}

export function addDays(value: string, days: number) {
  const date = utcDate(value)
  date.setUTCDate(date.getUTCDate() + days)
  return dateString(date)
}

/** 某个月的起止日期（含首尾）。 */
export function monthRange(month: string) {
  const start = `${month}-01`
  const next = utcDate(start)
  next.setUTCMonth(next.getUTCMonth() + 1)
  next.setUTCDate(next.getUTCDate() - 1)
  return { start, end: dateString(next) }
}

export function periodBudgetDates(
  start: string,
  end: string,
  today: string,
) {
  const totalDays = dayDiff(start, end) + 1
  if (today < start)
    return {
      totalDays,
      elapsedDays: 0,
      remainingDays: totalDays,
      daysBeforeStart: dayDiff(today, start),
      phase: "upcoming" as const,
    }
  if (today > end)
    return {
      totalDays,
      elapsedDays: totalDays,
      remainingDays: 0,
      daysBeforeStart: 0,
      phase: "ended" as const,
    }
  return {
    totalDays,
    elapsedDays: dayDiff(start, today) + 1,
    remainingDays: dayDiff(today, end) + 1,
    daysBeforeStart: 0,
    phase: "active" as const,
  }
}

type PeriodExpenseRow = {
  date: string
  category1: string
  amount: number
}

async function periodExpenses(
  prisma: PrismaClient,
  ledgerId: string,
  start: string,
  end: string,
): Promise<PeriodExpenseRow[]> {
  const rows = await prisma.transaction.groupBy({
    by: ["date", "category1"],
    where: {
      ledgerId,
      deletedAt: null,
      date: { gte: utcDate(start), lte: utcDate(end) },
      amount: { lt: 0 },
    },
    _sum: { amount: true },
  })
  return rows.map((row) => ({
    date: dateString(row.date),
    category1: row.category1,
    amount: Math.abs(Number(row._sum.amount || 0)),
  }))
}

/**
 * 给一批周期预算补上执行情况。已花口径与月预算一致：
 * 区间内未删除、金额为负的账目取绝对值求和，分类预算再按一级分类过滤。
 */
export async function periodBudgetViews(
  prisma: PrismaClient,
  ledgerId: string,
  rows: PeriodBudgetRow[],
  today: string,
): Promise<PeriodBudgetView[]> {
  if (!rows.length) return []
  const start = rows
    .map((row) => dateString(row.startDate))
    .reduce((min, value) => (value < min ? value : min))
  const end = rows
    .map((row) => dateString(row.endDate))
    .reduce((max, value) => (value > max ? value : max))
  const expenses = await periodExpenses(prisma, ledgerId, start, end)
  return rows.map((row) => {
    const startDate = dateString(row.startDate)
    const endDate = dateString(row.endDate)
    const amount = Number(row.amount)
    const used = expenses
      .filter(
        (expense) =>
          expense.date >= startDate &&
          expense.date <= endDate &&
          (!row.category1 || expense.category1 === row.category1),
      )
      .reduce((sum, expense) => sum + expense.amount, 0)
    const usageRate = amount > 0 ? used / amount : 0
    const remaining = Number((amount - used).toFixed(2))
    const dates = periodBudgetDates(startDate, endDate, today)
    return {
      id: row.id,
      startDate,
      endDate,
      category1: row.category1,
      amount,
      used: Number(used.toFixed(2)),
      remaining,
      usageRate,
      status: usageRate > 1 ? "over" : usageRate >= 0.8 ? "warning" : "normal",
      ...dates,
      dailyAmount: Number((amount / dates.totalDays).toFixed(2)),
      dailyRemaining:
        dates.phase === "active"
          ? Number((Math.max(remaining, 0) / dates.remainingDays).toFixed(2))
          : null,
    }
  })
}
