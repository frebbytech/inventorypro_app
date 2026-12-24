import PageContainer from "@/components/layout/page-container";
import EmployeeTable from "../employee-tables";
import { buttonVariants } from "@/components/ui/button";
import { Heading } from "@/components/ui/heading";
import { searchParamsCache } from "@/lib/searchparams";
import { cn } from "@/lib/utils";
import { Plus } from "lucide-react";
import Link from "next/link";
import { loadList } from "@/lib/lists";
import { getCurrentUser } from "@/actions/_actions";
import { Suspense } from "react";
import TableSkeleton from "@/components/custom/skeleton/TableSkeleton";

export default async function EmployeeListingPage() {
  // Showcasing the use of search params cache in nested RSCs
  const { records, total_records: total } = await loadList(
    "users",
    await getCurrentUser(),
    searchParamsCache.all(),
  );

  return (
    <PageContainer>
      <div className="space-y-6">
        <Heading
          title={`Employee (${total})`}
          description="Organize, update, and manage employee profiles, roles, and permissions to maintain efficient workforce management."
        button={   <Link
            href={"/admin/employee/new"}
            className={cn(buttonVariants({ variant: "default" }))}
          >
            <Plus className="mr-2 h-4 w-4" /> New Employee
          </Link>}
        />


        <Suspense fallback={<TableSkeleton />}>
          <EmployeeTable data={records} totalData={total} />
        </Suspense>
      </div>
    </PageContainer>
  );
}
