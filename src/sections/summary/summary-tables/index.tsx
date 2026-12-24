"use client";

import { useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";

import { DateRangePicker } from "@/components/custom/DatePicker";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/table/data-table";
import { DataTableResetFilter } from "@/components/ui/table/data-table-reset-filter";
import { DataTableSearch } from "@/components/ui/table/data-table-search";
import { currencyFormatter } from "@/config/formatter";
import { cn } from "@/lib/utils";
import type { SaleSummaryView } from "@/types/globals";
import { columns } from "./columns";
import { useSummaryTableFilters } from "./use-summary-table-filters";

interface SummaryTableProps {
  data: SaleSummaryView[];
  totals: { count: number; revenue: number };
}

/* -------------------------------------------------------------------------- */
/*  Helpers (module scope)                                                    */
/* -------------------------------------------------------------------------- */

// Fixed locale avoids server/client hydration mismatches.
const countFormat = new Intl.NumberFormat("en-GH");
const dateFormat = new Intl.DateTimeFormat("en-GH", { dateStyle: "medium" });

function KpiCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col bg-card p-5 sm:p-6">
      <dt className="text-sm font-medium text-muted-foreground">{label}</dt>
      {children}
    </div>
  );
}

function Figure({ children }: { children: ReactNode }) {
  return (
    <dd className="mt-3 text-2xl font-semibold tracking-tight text-foreground tabular-nums sm:text-3xl">
      {children}
    </dd>
  );
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

export default function SummaryTable({ data, totals }: SummaryTableProps) {
  const router = useRouter();
  const [isRefreshing, startTransition] = useTransition();

  const { date, setDate, isAnyFilterActive, resetFilters, searchQuery, setPage, setSearchQuery } =
    useSummaryTableFilters();

  // Recomputed only when the exported rows change, not on every keystroke in the search box.
  const { count: recordsCount, revenue: totalSales } = totals;
  const averageSale = recordsCount > 0 ? totalSales / recordsCount : 0;

  const from = date?.from ? dateFormat.format(date.from) : null;
  const to = date?.to ? dateFormat.format(date.to) : null;

  const rangeLabel = from ? (to ? `${from} to ${to}` : `From ${from}`) : "All dates";
  const tableName = from
    ? `Sales Summary from ${from}${to ? ` to ${to}` : ""}`
    : "Sales Summary";

  return (
    <div className="space-y-6">
      <section aria-label="Sales totals">
        <dl className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-3">
          <KpiCell label="Total sales">
            <Figure>{currencyFormatter(totalSales)}</Figure>
            <dd className="mt-auto pt-4 text-sm text-muted-foreground">{rangeLabel}</dd>
          </KpiCell>

          <KpiCell label="Transactions">
            <Figure>{countFormat.format(recordsCount)}</Figure>
          </KpiCell>

          <KpiCell label="Average sale">
            <Figure>{currencyFormatter(averageSale)}</Figure>
          </KpiCell>
        </dl>
      </section>

      <div className="overflow-hidden rounded-xl border bg-card">
        <DataTable
          tableFilter={
            <div className="flex flex-col items-start justify-between gap-4 lg:flex-row lg:items-center">
              <div className="flex w-full flex-wrap items-center gap-3 lg:w-auto">
                <DataTableSearch
                  searchKey="name"
                  searchQuery={searchQuery}
                  setSearchQuery={setSearchQuery}
                  setPage={setPage}
                />
                <DateRangePicker date={date} setDate={setDate} />
                <DataTableResetFilter isFilterActive={isAnyFilterActive} onReset={resetFilters} />
              </div>

              <div className="flex w-full items-center gap-3 lg:w-auto">
                <span className="text-sm text-muted-foreground tabular-nums">
                  {countFormat.format(recordsCount)} {recordsCount === 1 ? "record" : "records"}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  disabled={isRefreshing}
                  onClick={() => startTransition(() => router.refresh())}
                >
                  <RefreshCw aria-hidden className={cn("size-4", isRefreshing && "animate-spin")} />
                  Refresh
                </Button>
              </div>
            </div>
          }
          columns={columns}
          data={data}
          totalItems={recordsCount}
          exportList="sales"
          tableName={tableName}
        />
      </div>
    </div>
  );
}
