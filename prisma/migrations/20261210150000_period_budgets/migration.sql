-- CreateTable
CREATE TABLE "period_budgets" (
    "id" TEXT NOT NULL,
    "ledger_id" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "category1" VARCHAR(40),
    "amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "period_budgets_pkey" PRIMARY KEY ("id")
);

-- 同一起止日期、同一预算范围只能有一条。
CREATE UNIQUE INDEX "period_budgets_ledger_id_start_date_end_date_category1_key"
ON "period_budgets"("ledger_id", "start_date", "end_date", "category1");

-- PostgreSQL 把 NULL 视为互不相同，总预算需要单独的部分唯一索引。
CREATE UNIQUE INDEX "period_budgets_one_total_per_period_key"
ON "period_budgets"("ledger_id", "start_date", "end_date")
WHERE "category1" IS NULL;

-- CreateIndex
CREATE INDEX "period_budgets_ledger_id_start_date_end_date_idx"
ON "period_budgets"("ledger_id", "start_date", "end_date");

-- AddForeignKey
ALTER TABLE "period_budgets" ADD CONSTRAINT "period_budgets_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "ledgers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
