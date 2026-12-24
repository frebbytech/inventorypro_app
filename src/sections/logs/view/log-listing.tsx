import { Breadcrumbs } from "@/components/breadcrumbs";
import PageContainer from "@/components/layout/page-container";
import LogTable from "../logs-tables";
import { Heading } from "@/components/ui/heading";
import { Separator } from "@/components/ui/separator";
import { searchParamsCache } from "@/lib/searchparams";
import { loadList } from "@/lib/lists";
import { getCurrentUser } from "@/actions/_actions";

import { Suspense } from "react";
import TableSkeleton from "@/components/custom/skeleton/TableSkeleton";
// import type { SearchParams } from "nuqs/server";

export default async function LogListingPage() {
  // Showcasing the use of search params cache in nested RSCs
  const { records, total_records: total } = await loadList(
    "logs",
    await getCurrentUser(),
    searchParamsCache.all(),
  );

  return (
    <PageContainer>
      <div className="space-y-6">
        <Heading
          title={`Activity Logs (${total})`}
          description="Detailed insights into user actions, resources accessed, and activity timestamps."
        />
        <Suspense fallback={<TableSkeleton />}>
          <LogTable data={records} totalData={total} />
        </Suspense>
      </div>
    </PageContainer>
  );
}
