import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common"
import { Prisma } from "@prisma/client"
import { PrismaService } from "../../infrastructure/prisma/prisma.service.js"
import { LedgerService } from "../../infrastructure/ledger/ledger.service.js"
import { CurrentUserService } from "../auth/current-user.service.js"
import { currentDate } from "../dashboard/dashboard.service.js"
import {
  MAX_PERIOD_DAYS,
  dateText,
  dayDiff,
  monthRange,
  periodBudgetViews,
} from "./period-budget.util.js"

const utcDate = (value: string) => new Date(`${value}T00:00:00.000Z`)

@Injectable()
export class ManagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currentUser: CurrentUserService,
    private readonly ledger: LedgerService,
  ) {}
  private async ledgerId() {
    return this.currentUser.ledgerId
  }
  private label(value: unknown) {
    return String(value || "")
      .trim()
      .slice(0, 40)
  }
  private icon(value: unknown, fallback: string) {
    const icon = String(value || "").trim()
    return /^[a-z0-9-]{1,40}$/.test(icon) ? icon : fallback
  }
  private monthText(value: unknown) {
    const month = String(value || "")
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new BadRequestException("请填写有效月份")
    return month
  }
  private monthDate(month: string) {
    return new Date(`${month}-01T00:00:00.000Z`)
  }
  private nextMonth(month: string) {
    const date = this.monthDate(month)
    date.setUTCMonth(date.getUTCMonth() + 1)
    return date
  }
  private previousMonth(month: string) {
    const date = this.monthDate(month)
    date.setUTCMonth(date.getUTCMonth() - 1)
    return date.toISOString().slice(0, 7)
  }
  private budgetStatus(amount: number, used: number) {
    const usageRate = amount > 0 ? used / amount : 0
    return {
      used: Number(used.toFixed(2)),
      remaining: Number((amount - used).toFixed(2)),
      usageRate,
      status: usageRate > 1 ? "over" : usageRate >= 0.8 ? "warning" : "normal",
    }
  }
  private async category(id: string) {
    const ledgerId = await this.ledgerId()
    const row = await this.prisma.category.findFirst({
      where: { id, ledgerId },
    })
    if (!row) throw new NotFoundException("分类不存在")
    return row
  }
  async overview() {
    const ledgerId = await this.ledgerId()
    const [accounts, projects, categories, budgets, periodBudgets, tags, usage] =
      await Promise.all([
        this.prisma.account.findMany({
          where: { ledgerId },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        }),
        this.prisma.project.findMany({
          where: { ledgerId },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        }),
        this.prisma.category.findMany({
          where: { ledgerId },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        }),
        this.prisma.budget.findMany({
          where: { ledgerId },
          orderBy: { month: "desc" },
        }),
        this.prisma.periodBudget.findMany({
          where: { ledgerId },
          orderBy: [{ endDate: "desc" }, { startDate: "desc" }],
        }),
        this.prisma.tag.findMany({
          where: { ledgerId },
          orderBy: { createdAt: "asc" },
        }),
        this.prisma.transaction.groupBy({
          by: ["categoryId"],
          where: { ledgerId, deletedAt: null },
          _count: { _all: true },
        }),
      ])
    const usageById = new Map(
      usage.map((row) => [row.categoryId, row._count._all]),
    )
    const categoryById = new Map(categories.map((row) => [row.id, row]))
    return {
      accounts: accounts.map((x) => ({
        ...x,
        openingBalance: Number(x.openingBalance),
      })),
      projects,
      categories: categories.map((row) => ({
        ...row,
        usageCount: usageById.get(row.id) || 0,
        mergedInto: row.mergedIntoId
          ? categoryById.get(row.mergedIntoId) && {
              id: row.mergedIntoId,
              category1: categoryById.get(row.mergedIntoId)!.category1,
              category2: categoryById.get(row.mergedIntoId)!.category2,
            }
          : null,
      })),
      budgets: budgets.map((x) => ({
        ...x,
        month: x.month.toISOString().slice(0, 7),
        amount: Number(x.amount),
      })),
      periodBudgets: periodBudgets.map((x) => ({
        id: x.id,
        startDate: x.startDate.toISOString().slice(0, 10),
        endDate: x.endDate.toISOString().slice(0, 10),
        category1: x.category1,
        amount: Number(x.amount),
      })),
      tags,
    }
  }
  async budgetOverview(value: unknown) {
    const ledgerId = await this.ledgerId()
    const month = this.monthText(value)
    const start = this.monthDate(month)
    const end = this.nextMonth(month)
    const [budgets, totalExpense, categoryExpenses] = await Promise.all([
      this.prisma.budget.findMany({
        where: { ledgerId, month: start },
        orderBy: [{ category1: "asc" }, { createdAt: "asc" }],
      }),
      this.prisma.transaction.aggregate({
        where: {
          ledgerId,
          deletedAt: null,
          date: { gte: start, lt: end },
          amount: { lt: 0 },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ["category1"],
        where: {
          ledgerId,
          deletedAt: null,
          date: { gte: start, lt: end },
          amount: { lt: 0 },
        },
        _sum: { amount: true },
      }),
    ])
    const monthExpense = Math.abs(Number(totalExpense._sum.amount || 0))
    const expenseByCategory = new Map(
      categoryExpenses.map((row) => [
        row.category1,
        Math.abs(Number(row._sum.amount || 0)),
      ]),
    )
    const enriched = budgets.map((row) => {
      const amount = Number(row.amount)
      const used = row.category1
        ? expenseByCategory.get(row.category1) || 0
        : monthExpense
      return { ...row, month, amount, ...this.budgetStatus(amount, used) }
    })
    return {
      month,
      monthExpense: Number(monthExpense.toFixed(2)),
      totalBudget: enriched.find((row) => !row.category1) || null,
      categoryBudgets: enriched.filter((row) => row.category1),
    }
  }
  private async validateBudgetInput(input: any, excludeId?: string) {
    const ledgerId = await this.ledgerId()
    const month = this.monthText(input.month)
    const category1 = this.label(input.category1) || null
    const amount = Number(input.amount)
    if (!Number.isFinite(amount) || amount <= 0)
      throw new BadRequestException("预算金额必须大于 0")
    if (category1) {
      const exists = await this.prisma.category.count({
        where: { ledgerId, category1, enabled: true },
      })
      if (!exists) throw new BadRequestException("所选一级分类不存在或已停用")
    }
    const duplicate = await this.prisma.budget.findFirst({
      where: {
        ledgerId,
        month: this.monthDate(month),
        category1,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    })
    if (duplicate)
      throw new BadRequestException(
        category1 ? `本月已经设置“${category1}”预算` : "本月总预算已经存在",
      )
    return { ledgerId, month, category1, amount }
  }
  async createBudget(input: any) {
    const value = await this.validateBudgetInput(input)
    return this.prisma.$transaction(async (database) => {
      const budget = await database.budget.create({
        data: {
          ledgerId: value.ledgerId,
          month: this.monthDate(value.month),
          category1: value.category1,
          amount: new Prisma.Decimal(value.amount),
        },
      })
      await database.auditLog.create({
        data: {
          action: "budget-create",
          entityType: "budget",
          entityId: budget.id,
          payload: {
            month: value.month,
            category1: value.category1,
            amount: value.amount,
          },
        },
      })
      return budget
    })
  }
  async updateBudget(id: string, input: any) {
    const ledgerId = await this.ledgerId()
    const current = await this.prisma.budget.findFirst({
      where: { id, ledgerId },
    })
    if (!current) throw new NotFoundException("预算不存在")
    const value = await this.validateBudgetInput(input, id)
    return this.prisma.$transaction(async (database) => {
      const budget = await database.budget.update({
        where: { id },
        data: {
          month: this.monthDate(value.month),
          category1: value.category1,
          amount: new Prisma.Decimal(value.amount),
        },
      })
      await database.auditLog.create({
        data: {
          action: "budget-update",
          entityType: "budget",
          entityId: id,
          payload: {
            month: value.month,
            category1: value.category1,
            amount: value.amount,
          },
        },
      })
      return budget
    })
  }
  async deleteBudget(id: string) {
    const ledgerId = await this.ledgerId()
    const budget = await this.prisma.budget.findFirst({
      where: { id, ledgerId },
    })
    if (!budget) throw new NotFoundException("预算不存在")
    await this.prisma.$transaction(async (database) => {
      await database.budget.delete({ where: { id } })
      await database.auditLog.create({
        data: {
          action: "budget-delete",
          entityType: "budget",
          entityId: id,
          payload: {
            month: budget.month.toISOString().slice(0, 7),
            category1: budget.category1,
            amount: Number(budget.amount),
          },
        },
      })
    })
    return { ok: true }
  }
  async copyPreviousBudgets(value: unknown) {
    const ledgerId = await this.ledgerId()
    const month = this.monthText(value)
    const previous = this.previousMonth(month)
    const source = await this.prisma.budget.findMany({
      where: { ledgerId, month: this.monthDate(previous) },
    })
    if (!source.length)
      throw new BadRequestException(`${previous} 没有可复制的预算`)
    const existing = await this.prisma.budget.findMany({
      where: { ledgerId, month: this.monthDate(month) },
      select: { category1: true },
    })
    const keys = new Set(existing.map((row) => row.category1 || "__total__"))
    const missing = source.filter(
      (row) => !keys.has(row.category1 || "__total__"),
    )
    const created = await this.prisma.$transaction(async (database) => {
      const result = await database.budget.createMany({
        data: missing.map((row) => ({
          ledgerId,
          month: this.monthDate(month),
          category1: row.category1,
          amount: row.amount,
        })),
        skipDuplicates: true,
      })
      await database.auditLog.create({
        data: {
          action: "budget-copy-previous",
          entityType: "budget",
          payload: {
            from: previous,
            to: month,
            copied: result.count,
            skipped: source.length - result.count,
          },
        },
      })
      return result.count
    })
    return {
      from: previous,
      to: month,
      copied: created,
      skipped: source.length - created,
    }
  }
  /** 与某个月有交集的周期预算及执行情况。 */
  async periodBudgetOverview(value: unknown) {
    const ledgerId = await this.ledgerId()
    const month = this.monthText(value)
    const range = monthRange(month)
    const today = currentDate()
    const rows = await this.prisma.periodBudget.findMany({
      where: {
        ledgerId,
        startDate: { lte: utcDate(range.end) },
        endDate: { gte: utcDate(range.start) },
      },
      orderBy: [{ endDate: "asc" }, { startDate: "asc" }, { category1: "asc" }],
    })
    return {
      month,
      today,
      periodBudgets: await periodBudgetViews(
        this.prisma,
        ledgerId,
        rows,
        today,
      ),
    }
  }
  private async validatePeriodBudgetInput(input: any, excludeId?: string) {
    const ledgerId = await this.ledgerId()
    const startDate = dateText(input.startDate)
    const endDate = dateText(input.endDate)
    if (!startDate || !endDate)
      throw new BadRequestException("请填写有效的开始日期和结束日期")
    const days = dayDiff(startDate, endDate)
    if (days < 0) throw new BadRequestException("结束日期不能早于开始日期")
    if (days >= MAX_PERIOD_DAYS)
      throw new BadRequestException("预算周期最长 10 年")
    const category1 = this.label(input.category1) || null
    const amount = Number(input.amount)
    if (!Number.isFinite(amount) || amount <= 0)
      throw new BadRequestException("预算金额必须大于 0")
    if (category1) {
      const exists = await this.prisma.category.count({
        where: { ledgerId, category1, enabled: true },
      })
      if (!exists) throw new BadRequestException("所选一级分类不存在或已停用")
    }
    const duplicate = await this.prisma.periodBudget.findFirst({
      where: {
        ledgerId,
        startDate: utcDate(startDate),
        endDate: utcDate(endDate),
        category1,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    })
    if (duplicate)
      throw new BadRequestException(
        category1
          ? `${startDate} 到 ${endDate} 已经设置过“${category1}”预算`
          : `${startDate} 到 ${endDate} 已经设置过总预算`,
      )
    return { ledgerId, startDate, endDate, category1, amount }
  }
  async createPeriodBudget(input: any) {
    const value = await this.validatePeriodBudgetInput(input)
    return this.prisma.$transaction(async (database) => {
      const budget = await database.periodBudget.create({
        data: {
          ledgerId: value.ledgerId,
          startDate: utcDate(value.startDate),
          endDate: utcDate(value.endDate),
          category1: value.category1,
          amount: new Prisma.Decimal(value.amount),
        },
      })
      await database.auditLog.create({
        data: {
          action: "period-budget-create",
          entityType: "period-budget",
          entityId: budget.id,
          payload: {
            startDate: value.startDate,
            endDate: value.endDate,
            category1: value.category1,
            amount: value.amount,
          },
        },
      })
      return budget
    })
  }
  /** 局部修改：没传的字段沿用原值。 */
  async updatePeriodBudget(id: string, input: any) {
    const ledgerId = await this.ledgerId()
    const current = await this.prisma.periodBudget.findFirst({
      where: { id, ledgerId },
    })
    if (!current) throw new NotFoundException("周期预算不存在")
    const patch = input && typeof input === "object" ? input : {}
    const keys = ["startDate", "endDate", "amount", "category1"]
    if (!keys.some((key) => key in patch))
      throw new BadRequestException("没有需要修改的内容")
    const value = await this.validatePeriodBudgetInput(
      {
        startDate:
          "startDate" in patch
            ? patch.startDate
            : current.startDate.toISOString().slice(0, 10),
        endDate:
          "endDate" in patch
            ? patch.endDate
            : current.endDate.toISOString().slice(0, 10),
        category1: "category1" in patch ? patch.category1 : current.category1,
        amount: "amount" in patch ? patch.amount : Number(current.amount),
      },
      id,
    )
    return this.prisma.$transaction(async (database) => {
      const budget = await database.periodBudget.update({
        where: { id },
        data: {
          startDate: utcDate(value.startDate),
          endDate: utcDate(value.endDate),
          category1: value.category1,
          amount: new Prisma.Decimal(value.amount),
        },
      })
      await database.auditLog.create({
        data: {
          action: "period-budget-update",
          entityType: "period-budget",
          entityId: id,
          payload: {
            startDate: value.startDate,
            endDate: value.endDate,
            category1: value.category1,
            amount: value.amount,
          },
        },
      })
      return budget
    })
  }
  async deletePeriodBudget(id: string) {
    const ledgerId = await this.ledgerId()
    const budget = await this.prisma.periodBudget.findFirst({
      where: { id, ledgerId },
    })
    if (!budget) throw new NotFoundException("周期预算不存在")
    await this.prisma.$transaction(async (database) => {
      await database.periodBudget.delete({ where: { id } })
      await database.auditLog.create({
        data: {
          action: "period-budget-delete",
          entityType: "period-budget",
          entityId: id,
          payload: {
            startDate: budget.startDate.toISOString().slice(0, 10),
            endDate: budget.endDate.toISOString().slice(0, 10),
            category1: budget.category1,
            amount: Number(budget.amount),
          },
        },
      })
    })
    return { ok: true }
  }
  async create(type: string, input: any) {
    const ledgerId = await this.ledgerId()
    const name = String(input.name || "").trim()
    if (type === "accounts") {
      return this.ledger.createAccount(input)
    }
    if (type === "projects") {
      if (!name) throw new BadRequestException("请填写项目名称")
      return this.prisma.project.create({ data: { ledgerId, name } })
    }
    if (type === "categories") {
      const category1 = String(input.category1 || "").trim(),
        category2 = String(input.category2 || "").trim()
      if (!category1 || !category2)
        throw new BadRequestException("请填写一级分类和二级分类")
      const sibling = await this.prisma.category.findFirst({
        where: { ledgerId, category1 },
        orderBy: { createdAt: "asc" },
      })
      const requestedPrimaryIcon = input.primaryIcon
        ? this.icon(input.primaryIcon, "folder")
        : null
      return this.prisma.$transaction(async (database) => {
        const category = await database.category.create({
          data: {
            ledgerId,
            category1,
            category2,
            primaryIcon:
              requestedPrimaryIcon || sibling?.primaryIcon || "folder",
            secondaryIcon: this.icon(input.secondaryIcon, "tag"),
          },
        })
        if (requestedPrimaryIcon)
          await database.category.updateMany({
            where: { ledgerId, category1 },
            data: { primaryIcon: requestedPrimaryIcon },
          })
        return category
      })
    }
    if (type === "budgets") return this.createBudget(input)
    if (type === "tags") {
      if (!name) throw new BadRequestException("请填写标签名称")
      return this.prisma.tag.create({
        data: { ledgerId, name, color: input.color || "#0f766e" },
      })
    }
    throw new Error("不支持的管理类型")
  }
  async setEnabled(type: string, id: string, enabled: boolean) {
    if (type === "accounts") return this.ledger.updateAccount(id, { enabled })
    if (type === "projects") {
      const ledgerId = await this.ledgerId()
      const project = await this.prisma.project.findFirst({
        where: { id, ledgerId },
      })
      if (!project) throw new NotFoundException("项目不存在")
      return this.prisma.project.update({ where: { id }, data: { enabled } })
    }
    if (type === "categories") {
      const category = await this.category(id)
      if (enabled && category.mergedIntoId)
        throw new BadRequestException("该分类已经合并，请使用合并后的目标分类")
      return this.prisma.category.update({ where: { id }, data: { enabled } })
    }
    if (type === "tags") {
      const ledgerId = await this.ledgerId()
      const tag = await this.prisma.tag.findFirst({ where: { id, ledgerId } })
      if (!tag) throw new NotFoundException("标签不存在")
      return this.prisma.tag.update({ where: { id }, data: { enabled } })
    }
    throw new Error("不支持的管理类型")
  }

  async updateCategory(id: string, input: Record<string, unknown>) {
    const source = await this.category(id)
    const category1 = this.label(input.category1)
    const category2 = this.label(input.category2)
    if (!category1 || !category2)
      throw new BadRequestException("请填写一级分类和二级分类")
    const primaryIcon = this.icon(input.primaryIcon, source.primaryIcon)
    const secondaryIcon = this.icon(input.secondaryIcon, source.secondaryIcon)
    if (source.mergedIntoId) throw new BadRequestException("已合并分类不能修改")
    if (
      source.category1 === category1 &&
      source.category2 === category2 &&
      source.primaryIcon === primaryIcon &&
      source.secondaryIcon === secondaryIcon
    )
      return { category: source, updatedTransactions: 0 }
    const duplicate = await this.prisma.category.findFirst({
      where: {
        ledgerId: source.ledgerId,
        category1,
        category2,
        id: { not: id },
      },
    })
    if (duplicate)
      throw new BadRequestException("目标分类已存在，请使用“合并分类”")
    return this.prisma.$transaction(async (database) => {
      const category = await database.category.update({
        where: { id },
        data: { category1, category2, primaryIcon, secondaryIcon },
      })
      await database.category.updateMany({
        where: { ledgerId: source.ledgerId, category1 },
        data: { primaryIcon },
      })
      const updated = await database.transaction.updateMany({
        where: { ledgerId: source.ledgerId, categoryId: id },
        data: { category1, category2 },
      })
      await database.auditLog.create({
        data: {
          action: "category-update",
          entityType: "category",
          entityId: id,
          payload: {
            from: { category1: source.category1, category2: source.category2 },
            to: { category1, category2 },
            updatedTransactions: updated.count,
          },
        },
      })
      return { category, updatedTransactions: updated.count }
    })
  }

  async updatePrimaryIcon(name: string, input: Record<string, unknown>) {
    const ledgerId = await this.ledgerId()
    const category1 = this.label(name)
    const primaryIcon = this.icon(input.primaryIcon, "folder")
    const result = await this.prisma.category.updateMany({
      where: { ledgerId, category1 },
      data: { primaryIcon },
    })
    if (!result.count) throw new NotFoundException("一级分类不存在")
    await this.prisma.auditLog.create({
      data: {
        action: "category-primary-icon-update",
        entityType: "category",
        payload: { category1, primaryIcon, categories: result.count },
      },
    })
    return { categories: result.count, primaryIcon }
  }

  async renamePrimary(input: Record<string, unknown>) {
    const ledgerId = await this.ledgerId()
    const from = this.label(input.from)
    const to = this.label(input.to)
    if (!from || !to) throw new BadRequestException("请填写原一级分类和新名称")
    if (from === to) throw new BadRequestException("新名称与原名称相同")
    const sourceCount = await this.prisma.category.count({
      where: { ledgerId, category1: from },
    })
    if (!sourceCount) throw new NotFoundException("一级分类不存在")
    const targetCount = await this.prisma.category.count({
      where: { ledgerId, category1: to },
    })
    if (targetCount)
      throw new BadRequestException(
        "目标一级分类已存在，请逐项移动或合并二级分类",
      )
    return this.prisma.$transaction(async (database) => {
      const categories = await database.category.updateMany({
        where: { ledgerId, category1: from },
        data: { category1: to },
      })
      const transactions = await database.transaction.updateMany({
        where: { ledgerId, category1: from },
        data: { category1: to },
      })
      const budgets = await database.budget.updateMany({
        where: { ledgerId, category1: from },
        data: { category1: to },
      })
      const periodBudgets = await database.periodBudget.updateMany({
        where: { ledgerId, category1: from },
        data: { category1: to },
      })
      await database.auditLog.create({
        data: {
          action: "category-primary-rename",
          entityType: "category",
          payload: {
            from,
            to,
            categories: categories.count,
            transactions: transactions.count,
            budgets: budgets.count,
            periodBudgets: periodBudgets.count,
          },
        },
      })
      return {
        categories: categories.count,
        updatedTransactions: transactions.count,
        updatedBudgets: budgets.count + periodBudgets.count,
      }
    })
  }

  async mergeCategory(id: string, targetId: string) {
    const source = await this.category(id)
    if (!targetId || targetId === id)
      throw new BadRequestException("请选择另一个目标分类")
    const target = await this.prisma.category.findFirst({
      where: { id: targetId, ledgerId: source.ledgerId },
    })
    if (!target) throw new NotFoundException("目标分类不存在")
    if (target.mergedIntoId)
      throw new BadRequestException("目标分类本身已被合并")
    return this.prisma.$transaction(async (database) => {
      const updated = await database.transaction.updateMany({
        where: { ledgerId: source.ledgerId, categoryId: id },
        data: {
          categoryId: target.id,
          category1: target.category1,
          category2: target.category2,
        },
      })
      await database.category.update({
        where: { id },
        data: { enabled: false, mergedIntoId: target.id },
      })
      if (!target.enabled)
        await database.category.update({
          where: { id: target.id },
          data: { enabled: true },
        })
      await database.auditLog.create({
        data: {
          action: "category-merge",
          entityType: "category",
          entityId: id,
          payload: {
            from: { category1: source.category1, category2: source.category2 },
            to: {
              id: target.id,
              category1: target.category1,
              category2: target.category2,
            },
            updatedTransactions: updated.count,
          },
        },
      })
      return { target, updatedTransactions: updated.count }
    })
  }

  async deleteCategory(id: string) {
    const category = await this.category(id)
    const [usageCount, trashedCount] = await Promise.all([
      this.prisma.transaction.count({
        where: { ledgerId: category.ledgerId, categoryId: id, deletedAt: null },
      }),
      this.prisma.transaction.count({
        where: {
          ledgerId: category.ledgerId,
          categoryId: id,
          deletedAt: { not: null },
        },
      }),
    ])
    if (usageCount)
      throw new BadRequestException(
        `该分类仍被 ${usageCount} 笔账目使用，请先停用或合并`,
      )
    if (trashedCount)
      throw new BadRequestException(
        `回收站里还有 ${trashedCount} 笔账目使用该分类，请先清空回收站`,
      )
    const siblingCount = await this.prisma.category.count({
      where: {
        ledgerId: category.ledgerId,
        category1: category.category1,
        id: { not: id },
      },
    })
    if (!siblingCount) {
      const [budgetCount, periodBudgetCount] = await Promise.all([
        this.prisma.budget.count({
          where: { ledgerId: category.ledgerId, category1: category.category1 },
        }),
        this.prisma.periodBudget.count({
          where: { ledgerId: category.ledgerId, category1: category.category1 },
        }),
      ])
      if (budgetCount + periodBudgetCount)
        throw new BadRequestException(
          `该一级分类仍被 ${budgetCount + periodBudgetCount} 条预算使用，不能删除最后一个二级分类`,
        )
    }
    await this.prisma.$transaction(async (database) => {
      await database.category.delete({ where: { id } })
      await database.auditLog.create({
        data: {
          action: "category-delete",
          entityType: "category",
          entityId: id,
          payload: {
            category1: category.category1,
            category2: category.category2,
          },
        },
      })
    })
    return { ok: true }
  }

  async deletePrimary(name: string) {
    const ledgerId = await this.ledgerId()
    const category1 = this.label(name)
    const categories = await this.prisma.category.findMany({
      where: { ledgerId, category1 },
      select: { id: true },
    })
    if (!categories.length) throw new NotFoundException("一级分类不存在")
    const ids = categories.map((row) => row.id)
    const [usageCount, trashedCount, budgetCount, periodBudgetCount] =
      await Promise.all([
        this.prisma.transaction.count({
          where: { ledgerId, categoryId: { in: ids }, deletedAt: null },
        }),
        this.prisma.transaction.count({
          where: { ledgerId, categoryId: { in: ids }, deletedAt: { not: null } },
        }),
        this.prisma.budget.count({ where: { ledgerId, category1 } }),
        this.prisma.periodBudget.count({ where: { ledgerId, category1 } }),
      ])
    const linkedBudgets = budgetCount + periodBudgetCount
    if (usageCount || linkedBudgets)
      throw new BadRequestException(
        `该一级分类仍关联 ${usageCount} 笔账目、${linkedBudgets} 条预算，请先停用或合并`,
      )
    if (trashedCount)
      throw new BadRequestException(
        `回收站里还有 ${trashedCount} 笔账目使用该一级分类，请先清空回收站`,
      )
    await this.prisma.$transaction(async (database) => {
      await database.category.deleteMany({
        where: { ledgerId, id: { in: ids } },
      })
      await database.auditLog.create({
        data: {
          action: "category-primary-delete",
          entityType: "category",
          payload: { category1, categories: ids.length },
        },
      })
    })
    return { ok: true, deleted: ids.length }
  }
}
