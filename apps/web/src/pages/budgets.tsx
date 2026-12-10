import {
  CalendarOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  MoreOutlined,
  PlusOutlined,
  WalletOutlined,
} from "@ant-design/icons"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Form,
  InputNumber,
  Progress,
  Row,
  Select,
  Space,
  Statistic,
  Tag,
  Typography,
} from "antd"
import dayjs from "dayjs"
import { useEffect, useMemo, useState } from "react"
import { useSearchParams } from "react-router-dom"
import { AmountCalculator } from "@/components/amount-calculator"
import { CategoryIcon } from "@/components/category-icon"
import { DatePicker } from "@/components/sheet-date-picker"
import {
  api,
  type PeriodBudget,
  type PeriodBudgetData,
} from "@/lib/api"
import { usePickerInputReadOnly } from "@/lib/use-viewport"

type Category = {
  id: string
  category1: string
  category2: string
  primaryIcon: string
  secondaryIcon: string
  enabled: boolean
}
type ManagementData = { categories: Category[] }
type Budget = {
  id: string
  month: string
  category1: string | null
  amount: number
  used: number
  remaining: number
  usageRate: number
  status: "normal" | "warning" | "over"
}
type BudgetData = {
  month: string
  monthExpense: number
  totalBudget: Budget | null
  categoryBudgets: Budget[]
}
const budgetMonthStorageKey = "qing-zhang-budget-month"

export function BudgetsPage() {
  const pickerInputReadOnly = usePickerInputReadOnly()
  const [params, setParams] = useSearchParams()
  const requestedMonth = params.get("month") || ""
  const storedMonth = sessionStorage.getItem(budgetMonthStorageKey) || ""
  const month = /^\d{4}-\d{2}$/.test(requestedMonth)
    ? requestedMonth
    : /^\d{4}-\d{2}$/.test(storedMonth)
      ? storedMonth
      : dayjs().format("YYYY-MM")
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Budget | null>(null)
  const [form] = Form.useForm()
  const [periodCreating, setPeriodCreating] = useState(false)
  const [periodEditing, setPeriodEditing] = useState<PeriodBudget | null>(
    null,
  )
  const [periodForm] = Form.useForm()
  const queryClient = useQueryClient()
  const { message, modal } = App.useApp()
  useEffect(() => {
    sessionStorage.setItem(budgetMonthStorageKey, month)
  }, [month])
  const { data: management } = useQuery({
    queryKey: ["management"],
    queryFn: () => api<ManagementData>("/api/management"),
  })
  const { data: periodData, isLoading: periodLoading } = useQuery({
    queryKey: ["period-budgets", month],
    queryFn: () =>
    api<PeriodBudgetData>(`/api/management/period-budgets?month=${month}`),
  })
  const { data, isLoading } = useQuery({
    queryKey: ["budgets", month],
    queryFn: () => api<BudgetData>(`/api/management/budgets?month=${month}`),
  })
  const categories = useMemo(
    () => [
      ...new Set(
        management?.categories
          .filter((row) => row.enabled)
          .map((row) => row.category1) || [],
      ),
    ],
    [management?.categories],
  )
  const primaryIcon = (name: string | null) =>
    management?.categories.find((row) => row.category1 === name)?.primaryIcon
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["budgets"] }),
      queryClient.invalidateQueries({ queryKey: ["period-budgets"] }),
      // 分析页（预算曲线）与首页（预算卡片）都读取预算数据，
      // 设置/删除预算后同步失效，避免需要刷新浏览器才能看到新曲线。
      queryClient.invalidateQueries({ queryKey: ["analytics"] }),
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
    ])
  const save = useMutation({
    mutationFn: (values: any) =>
      editing
        ? api(`/api/management/budgets/${editing.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              ...values,
              month: values.month.format("YYYY-MM"),
              category1:
                values.category1 === "__total__" ? null : values.category1,
            }),
          })
        : api("/api/management/budgets", {
            method: "POST",
            body: JSON.stringify({
              ...values,
              month: values.month.format("YYYY-MM"),
              category1:
                values.category1 === "__total__" ? null : values.category1,
            }),
          }),
    onSuccess: async () => {
      setCreating(false)
      setEditing(null)
      form.resetFields()
      await refresh()
      message.success(editing ? "预算已更新" : "预算已设置")
    },
    onError: (error: Error) => message.error(error.message),
  })
  const copy = useMutation({
    mutationFn: () =>
      api<{ copied: number; from: string }>(
        "/api/management/budgets/copy-previous",
        { method: "POST", body: JSON.stringify({ month }) },
      ),
    onSuccess: async (result) => {
      await refresh()
      message.success(
        result.copied
          ? `已从 ${result.from} 复制 ${result.copied} 条预算`
          : "本月已有相同预算，无需复制",
      )
    },
    onError: (error: Error) => message.error(error.message),
  })
  const changeMonth = (value: dayjs.Dayjs | null) =>
    value && setParams({ month: value.format("YYYY-MM") })
  const closePeriod = () => {
    setPeriodCreating(false)
    setPeriodEditing(null)
  }
  const openPeriodCreate = () => {
    const today = periodData?.today || dayjs().format("YYYY-MM-DD")
    setPeriodEditing(null)
    setPeriodCreating(true)
    periodForm.resetFields()
    periodForm.setFieldsValue({
      startDate: dayjs(today),
      endDate: dayjs(today).add(6, "day"),
      days: 7,
      category1: "__total__",
    })
  }
  const openPeriodEdit = (budget: PeriodBudget) => {
    setPeriodCreating(false)
    setPeriodEditing(budget)
    periodForm.resetFields()
    periodForm.setFieldsValue({
      startDate: dayjs(budget.startDate),
      endDate: dayjs(budget.endDate),
      days: budget.totalDays,
      category1: budget.category1 || "__total__",
      amount: budget.amount,
    })
  }
  const savePeriod = useMutation({
    mutationFn: (values: any) => {
      const body = JSON.stringify({
        startDate: values.startDate.format("YYYY-MM-DD"),
        endDate: values.endDate.format("YYYY-MM-DD"),
        amount: values.amount,
        category1: values.category1 === "__total__" ? null : values.category1,
      })
      return periodEditing
        ? api(`/api/management/period-budgets/${periodEditing.id}`, {
            method: "PATCH",
            body,
          })
        : api("/api/management/period-budgets", {
            method: "POST",
            body,
          })
    },
    onSuccess: async () => {
      closePeriod()
      await refresh()
      message.success(periodEditing ? "周期预算已更新" : "周期预算已设置")
    },
    onError: (error: Error) => message.error(error.message),
  })
  // 开始日期、结束日期、天数三者联动：改一个，另一个跟着变。
  const onPeriodValuesChange = (changed: Record<string, any>) => {
    if ("days" in changed) {
      const start = periodForm.getFieldValue("startDate")
      const days = Number(changed.days)
      if (start && Number.isInteger(days) && days >= 1 && days <= 3660)
        periodForm.setFieldsValue({
          endDate: start.add(days - 1, "day"),
        })
      return
    }
    if ("startDate" in changed && changed.startDate) {
      const start = changed.startDate
      const end = periodForm.getFieldValue("endDate")
      if (end && !end.isBefore(start, "day"))
        periodForm.setFieldsValue({ days: end.diff(start, "day") + 1 })
      else
        periodForm.setFieldsValue({
          endDate: start.add(
            Math.max(1, Number(periodForm.getFieldValue("days")) || 1) - 1,
            "day",
          ),
        })
      return
    }
    if ("endDate" in changed && changed.endDate) {
      const start = periodForm.getFieldValue("startDate")
      if (start && !changed.endDate.isBefore(start, "day"))
        periodForm.setFieldsValue({
          days: changed.endDate.diff(start, "day") + 1,
        })
    }
  }
  const removePeriod = (budget: PeriodBudget) =>
    modal.confirm({
      title: "删除周期预算",
      content: `确定删除 ${budget.startDate} 到 ${budget.endDate} 的${budget.category1 ? `“${budget.category1}”分类预算` : "总预算"}吗？`,
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        await api(`/api/management/period-budgets/${budget.id}`, {
          method: "DELETE",
        })
        await refresh()
        message.success("周期预算已删除")
      },
    })
  const openCreate = () => {
    const used = new Set(
      data?.categoryBudgets.map((row) => row.category1) || [],
    )
    const firstCategory = categories.find((name) => !used.has(name))
    setEditing(null)
    setCreating(true)
    form.resetFields()
    form.setFieldsValue({
      month: dayjs(`${month}-01`),
      category1: data?.totalBudget ? firstCategory : "__total__",
    })
  }
  const openEdit = (budget: Budget) => {
    setCreating(false)
    setEditing(budget)
    form.setFieldsValue({
      month: dayjs(`${budget.month}-01`),
      category1: budget.category1 || "__total__",
      amount: budget.amount,
    })
  }
  const remove = (budget: Budget) =>
    modal.confirm({
      title: "删除预算",
      content: `确定删除 ${budget.month} 的${budget.category1 ? `“${budget.category1}”分类预算` : "总预算"}吗？`,
      okText: "删除",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: async () => {
        await api(`/api/management/budgets/${budget.id}`, { method: "DELETE" })
        await refresh()
        message.success("预算已删除")
      },
    })
  const total = data?.totalBudget
  const categoryRemaining = Number(
    (
      data?.categoryBudgets.reduce(
        (sum, budget) => sum + budget.remaining,
        0,
      ) ?? 0
    ).toFixed(2),
  )
  const risk =
    total?.status === "over"
      ? {
          type: "error" as const,
          text: `本月已经超出预算 ¥${Math.abs(total.remaining).toFixed(2)}`,
        }
      : total?.status === "warning"
        ? {
            type: "warning" as const,
            text: `本月预算已使用 ${(total.usageRate * 100).toFixed(1)}%，请留意后续支出`,
          }
        : null
  return (
    <div className="page-stack budget-workspace">
      <Card className="budget-toolbar">
        <Flex align="center" justify="space-between" gap={12} wrap>
          <Flex vertical gap={3}>
            <Typography.Text strong>预算月份</Typography.Text>
            <Typography.Text type="secondary">
              每个月只设置一个总预算，分类预算按需添加。
            </Typography.Text>
          </Flex>
          <Flex gap={8} wrap>
            <DatePicker
              className="budget-month-picker"
              picker="month"
              allowClear={false}
              inputReadOnly={pickerInputReadOnly}
              value={dayjs(`${month}-01`)}
              onChange={changeMonth}
            />
            <Button
              icon={<CopyOutlined />}
              loading={copy.isPending}
              onClick={() => copy.mutate()}
            >
              复制上月
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              设置预算
            </Button>
          </Flex>
        </Flex>
      </Card>
      <Card
        className="budget-period-section"
        title={
          <Space>
            <CalendarOutlined />
            <span>周期预算</span>
          </Space>
        }
        extra={
          <Button icon={<PlusOutlined />} onClick={openPeriodCreate}>
            设周期预算
          </Button>
        }
        loading={periodLoading}
      >
        <Typography.Text type="secondary" className="budget-period-hint">
          自己定起止日期，比如「到 25 号之前」。只算这段时间的支出，和月预算各算各的。
        </Typography.Text>
        {periodData?.periodBudgets.length ? (
          <Row gutter={[16, 16]}>
            {periodData.periodBudgets.map((budget) => (
              <Col xs={24} md={12} xl={8} key={budget.id}>
                <PeriodBudgetCard
                  budget={budget}
                  icon={primaryIcon(budget.category1)}
                  onEdit={openPeriodEdit}
                  onDelete={removePeriod}
                />
              </Col>
            ))}
          </Row>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={`${month} 还没有周期预算`}
          >
            <Button onClick={openPeriodCreate}>设一个</Button>
          </Empty>
        )}
      </Card>
      <Card
        title={
          <Space>
            <WalletOutlined />
            <span>本月总预算</span>
          </Space>
        }
        loading={isLoading}
      >
        {risk && (
          <Alert
            className="budget-alert"
            type={risk.type}
            showIcon
            message={risk.text}
          />
        )}
        {total ? (
          <BudgetSummary budget={total} onEdit={openEdit} onDelete={remove} />
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={`${month} 尚未设置总预算`}
          >
            <Button type="primary" onClick={openCreate}>
              设置本月总预算
            </Button>
          </Empty>
        )}
      </Card>
      <Card
        title="分类预算"
        extra={
          <Flex vertical align="flex-end" gap={2}>
            {data?.categoryBudgets.length ? (
              <Typography.Text
                strong
                type={categoryRemaining < 0 ? "danger" : undefined}
              >
                剩余总和 {categoryRemaining < 0 ? "-" : ""}¥
                {Math.abs(categoryRemaining).toFixed(2)}
              </Typography.Text>
            ) : null}
            <Typography.Text type="secondary">
              可选 · 只控制需要重点关注的类别
            </Typography.Text>
          </Flex>
        }
        loading={isLoading}
      >
        {data?.categoryBudgets.length ? (
          <Row gutter={[16, 16]}>
            {data.categoryBudgets.map((budget) => (
              <Col xs={24} md={12} xl={8} key={budget.id}>
                <BudgetCategoryCard
                  budget={budget}
                  icon={primaryIcon(budget.category1)}
                  onEdit={openEdit}
                  onDelete={remove}
                />
              </Col>
            ))}
          </Row>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="本月还没有分类预算"
          >
            <Button onClick={openCreate}>添加分类预算</Button>
          </Empty>
        )}
      </Card>
      <Drawer
        className="responsive-drawer"
        title={editing ? "编辑预算" : "设置预算"}
        open={creating || Boolean(editing)}
        width={480}
        onClose={() => {
          setCreating(false)
          setEditing(null)
        }}
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button
              onClick={() => {
                setCreating(false)
                setEditing(null)
              }}
            >
              取消
            </Button>
            <Button
              type="primary"
              loading={save.isPending}
              onClick={() => form.submit()}
            >
              {editing ? "保存修改" : "保存预算"}
            </Button>
          </Flex>
        }
      >
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => save.mutate(values)}
        >
          <Form.Item name="month" label="月份" rules={[{ required: true }]}>
            <DatePicker
              picker="month"
              style={{ width: "100%" }}
              inputReadOnly={pickerInputReadOnly}
            />
          </Form.Item>
          <Form.Item
            name="category1"
            label="预算范围"
            rules={[{ required: true }]}
          >
            <Select
              options={[
                {
                  label: "整月总预算",
                  value: "__total__",
                  disabled: !editing && Boolean(data?.totalBudget),
                },
                ...categories.map((name) => ({
                  label: (
                    <span className="category-select-label">
                      <CategoryIcon name={primaryIcon(name)} size="small" />
                      {name}
                    </span>
                  ),
                  value: name,
                  disabled:
                    !editing &&
                    Boolean(
                      data?.categoryBudgets.some(
                        (row) => row.category1 === name,
                      ),
                    ),
                })),
              ]}
            />
          </Form.Item>
          <Form.Item
            name="amount"
            label="预算金额"
            rules={[{ required: true }]}
          >
            <AmountCalculator min={0.01} />
          </Form.Item>
        </Form>
      </Drawer>
      <Drawer
        className="responsive-drawer"
        title={periodEditing ? "编辑周期预算" : "设周期预算"}
        open={periodCreating || Boolean(periodEditing)}
        width={480}
        onClose={closePeriod}
        footer={
          <Flex justify="flex-end" gap={8}>
            <Button onClick={closePeriod}>取消</Button>
            <Button
              type="primary"
              loading={savePeriod.isPending}
              onClick={() => periodForm.submit()}
            >
              {periodEditing ? "保存修改" : "保存预算"}
            </Button>
          </Flex>
        }
      >
        <Form
          form={periodForm}
          layout="vertical"
          onFinish={(values) => savePeriod.mutate(values)}
          onValuesChange={(changed) => onPeriodValuesChange(changed)}
        >
          <Form.Item
            name="startDate"
            label="开始日期"
            rules={[{ required: true, message: "请选择开始日期" }]}
          >
            <DatePicker
              picker="date"
              style={{ width: "100%" }}
              allowClear={false}
              inputReadOnly={pickerInputReadOnly}
            />
          </Form.Item>
          <Form.Item
            name="endDate"
            label="到哪天为止（含当天）"
            dependencies={["startDate"]}
            rules={[
              { required: true, message: "请选择结束日期" },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  const start = getFieldValue("startDate")
                  return !value ||
                    !start ||
                    !value.isBefore(start, "day")
                    ? Promise.resolve()
                    : Promise.reject(new Error("结束日期不能早于开始日期"))
                },
              }),
            ]}
          >
            <DatePicker
              picker="date"
              style={{ width: "100%" }}
              allowClear={false}
              inputReadOnly={pickerInputReadOnly}
            />
          </Form.Item>
          <Form.Item
            name="days"
            label="天数"
            extra="改天数或改结束日期，另一个会跟着变"
            rules={[{ required: true, message: "请填写天数" }]}
          >
            <InputNumber
              min={1}
              max={3660}
              precision={0}
              style={{ width: "100%" }}
              addonAfter="天"
            />
          </Form.Item>
          <Form.Item
            noStyle
            shouldUpdate={(previous, next) =>
              previous.startDate !== next.startDate ||
              previous.endDate !== next.endDate
            }
          >
            {({ getFieldValue }) => {
              const start = getFieldValue("startDate")
              const end = getFieldValue("endDate")
              if (!start || !end || end.isBefore(start, "day")) return null
              return (
                <Typography.Paragraph type="secondary">
                  {start.format("M月D日")} 到 {end.format("M月D日")}，含首尾共{" "}
                  {end.diff(start, "day") + 1} 天。
                </Typography.Paragraph>
              )
            }}
          </Form.Item>
          <Form.Item
            name="category1"
            label="预算范围"
            rules={[{ required: true, message: "请选择预算范围" }]}
          >
            <Select
              options={[
                { label: "总预算（所有支出）", value: "__total__" },
                ...categories.map((name) => ({
                  label: (
                    <span className="category-select-label">
                      <CategoryIcon name={primaryIcon(name)} size="small" />
                      {name}
                    </span>
                  ),
                  value: name,
                })),
              ]}
            />
          </Form.Item>
          <Form.Item
            name="amount"
            label="预算金额"
            rules={[{ required: true, message: "请填写预算金额" }]}
          >
            <AmountCalculator min={0.01} />
          </Form.Item>
        </Form>
      </Drawer>
    </div>
  )
}

const shortDate = (value: string) => value.slice(5).replace("-", "/")

function periodPaceText(budget: PeriodBudget) {
  const over = Math.abs(budget.remaining)
  if (budget.phase === "ended")
    return budget.remaining >= 0
      ? `已结束，剩余 ¥${over.toFixed(2)}`
      : `已结束，超支 ¥${over.toFixed(2)}`
  if (budget.phase === "upcoming")
    return `${budget.daysBeforeStart} 天后开始 · 每天可花 ¥${budget.dailyAmount.toFixed(2)}`
  return budget.remaining > 0
    ? `还有 ${budget.remainingDays} 天 · 每天可花 ¥${budget.dailyRemaining?.toFixed(2)}`
    : `已超支 ¥${over.toFixed(2)}`
}

function periodStateLabel(budget: PeriodBudget) {
  if (budget.phase === "ended") return budget.remaining >= 0 ? "已结束" : "已超支"
  if (budget.phase === "upcoming") return "未开始"
  return budget.status === "over"
    ? "已超支"
    : budget.status === "warning"
      ? "接近上限"
      : "正常"
}

function periodTagColor(label: string) {
  if (label === "已超支") return "error"
  if (label === "接近上限") return "warning"
  if (label === "正常") return "success"
  return "default"
}

function PeriodBudgetCard({
  budget,
  icon,
  onEdit,
  onDelete,
}: {
  budget: PeriodBudget
  icon?: string
  onEdit: (budget: PeriodBudget) => void
  onDelete: (budget: PeriodBudget) => void
}) {
  const color = statusColor(budget.status)
  const label = periodStateLabel(budget)
  return (
    <Card
      size="small"
      className={`budget-period-card ${budget.phase} ${budget.status}`}
      title={
        <Flex align="center" gap={9}>
          {budget.category1 ? (
            <CategoryIcon name={icon} size="small" />
          ) : (
            <WalletOutlined />
          )}
          <span>{budget.category1 || "总预算"}</span>
        </Flex>
      }
      extra={
        <Dropdown
          menu={{
            items: [
              {
                key: "edit",
                icon: <EditOutlined />,
                label: "编辑",
                onClick: () => onEdit(budget),
              },
              {
                key: "delete",
                danger: true,
                icon: <DeleteOutlined />,
                label: "删除",
                onClick: () => onDelete(budget),
              },
            ],
          }}
        >
          <Button
            type="text"
            icon={<MoreOutlined />}
            aria-label={`${budget.category1 || "总预算"}周期预算操作`}
          />
        </Dropdown>
      }
    >
      <Typography.Text type="secondary" className="budget-period-range">
        {shortDate(budget.startDate)} → {shortDate(budget.endDate)} · 共{" "}
        {budget.totalDays} 天
      </Typography.Text>
      <Flex justify="space-between" align="baseline">
        <Typography.Text type="secondary">
          已花 ¥{budget.used.toFixed(2)}
        </Typography.Text>
        <Typography.Text strong>
          预算 ¥{budget.amount.toFixed(2)}
        </Typography.Text>
      </Flex>
      <Progress
        percent={Math.min(100, Number((budget.usageRate * 100).toFixed(1)))}
        showInfo={false}
        strokeColor={color}
        trailColor="#e3eae6"
        size="small"
      />
      <Flex justify="space-between" align="center" gap={8}>
        <Typography.Text
          type="secondary"
          className="budget-period-pace"
        >
          {periodPaceText(budget)}
        </Typography.Text>
        <Tag color={periodTagColor(label)}>{label}</Tag>
      </Flex>
    </Card>
  )
}

function BudgetSummary({
  budget,
  onEdit,
  onDelete,
}: {
  budget: Budget
  onEdit: (budget: Budget) => void
  onDelete: (budget: Budget) => void
}) {
  const color = statusColor(budget.status)
  return (
    <div className={`budget-summary ${budget.status}`}>
      <Flex
        justify="space-between"
        align="flex-start"
        gap={16}
        className="budget-summary-head"
      >
        <div>
          <Typography.Text className="section-label">
            MONTHLY SPENDING LIMIT
          </Typography.Text>
          <Typography.Title level={3}>
            ¥{budget.amount.toFixed(2)}
          </Typography.Title>
        </div>
        <Space>
          <Button
            type="text"
            icon={<EditOutlined />}
            onClick={() => onEdit(budget)}
          >
            编辑
          </Button>
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            onClick={() => onDelete(budget)}
          >
            删除
          </Button>
        </Space>
      </Flex>
      <Progress
        percent={Math.min(100, Number((budget.usageRate * 100).toFixed(1)))}
        showInfo={false}
        strokeColor={color}
        trailColor="#dfe8e3"
      />
      <Row gutter={[16, 12]}>
        <Col xs={12} md={8}>
          <Statistic
            title="已花"
            value={budget.used}
            precision={2}
            prefix="¥"
          />
        </Col>
        <Col xs={12} md={8}>
          <Statistic
            title={budget.remaining >= 0 ? "剩余" : "已超支"}
            value={Math.abs(budget.remaining)}
            precision={2}
            prefix="¥"
            valueStyle={budget.remaining < 0 ? { color } : undefined}
          />
        </Col>
        <Col xs={24} md={8}>
          <Statistic
            title="使用率"
            value={budget.usageRate * 100}
            precision={1}
            suffix="%"
            valueStyle={{ color }}
          />
        </Col>
      </Row>
    </div>
  )
}

function BudgetCategoryCard({
  budget,
  icon,
  onEdit,
  onDelete,
}: {
  budget: Budget
  icon?: string
  onEdit: (budget: Budget) => void
  onDelete: (budget: Budget) => void
}) {
  const color = statusColor(budget.status)
  return (
    <Card
      size="small"
      className={`budget-category-card ${budget.status}`}
      title={
        <Flex align="center" gap={9}>
          <CategoryIcon name={icon} size="small" />
          <span>{budget.category1}</span>
        </Flex>
      }
      extra={
        <Dropdown
          menu={{
            items: [
              {
                key: "edit",
                icon: <EditOutlined />,
                label: "编辑",
                onClick: () => onEdit(budget),
              },
              {
                key: "delete",
                danger: true,
                icon: <DeleteOutlined />,
                label: "删除",
                onClick: () => onDelete(budget),
              },
            ],
          }}
        >
          <Button
            type="text"
            icon={<MoreOutlined />}
            aria-label={`${budget.category1}预算操作`}
          />
        </Dropdown>
      }
    >
      <Flex justify="space-between" align="baseline">
        <Typography.Text type="secondary">
          已花 ¥{budget.used.toFixed(2)}
        </Typography.Text>
        <Typography.Text strong>¥{budget.amount.toFixed(2)}</Typography.Text>
      </Flex>
      <Progress
        percent={Math.min(100, Number((budget.usageRate * 100).toFixed(1)))}
        showInfo={false}
        strokeColor={color}
        trailColor="#e3eae6"
        size="small"
      />
      <Flex justify="space-between">
        <Typography.Text type="secondary">
          {budget.remaining >= 0
            ? `剩余 ¥${budget.remaining.toFixed(2)}`
            : `超支 ¥${Math.abs(budget.remaining).toFixed(2)}`}
        </Typography.Text>
        <Tag
          color={
            budget.status === "over"
              ? "error"
              : budget.status === "warning"
                ? "warning"
                : "success"
          }
        >
          {budget.status === "over"
            ? "已超支"
            : budget.status === "warning"
              ? "接近上限"
              : "正常"}
        </Tag>
      </Flex>
    </Card>
  )
}

function statusColor(status: Budget["status"]) {
  return status === "over"
    ? "#c65f43"
    : status === "warning"
      ? "#c99748"
      : "#176b62"
}
