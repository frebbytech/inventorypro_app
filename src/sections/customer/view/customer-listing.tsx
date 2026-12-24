
import PageContainer from "@/components/layout/page-container";
import CustomerTable from "../customer-tables";
import { Heading } from "@/components/ui/heading";
import { searchParamsCache } from "@/lib/searchparams";
import { loadList } from "@/lib/lists";
import { getCurrentUser } from "@/actions/_actions";
import { AddCustomer } from "@/components/admin/customers/AddCustomer";
import TableSkeleton from "@/components/custom/skeleton/TableSkeleton";
import { Suspense } from "react";

export default async function CustomerListingPage() {
  // Showcasing the use of search params cache in nested RSCs
  const { records, total_records: total } = await loadList(
    "customers",
    await getCurrentUser(),
    searchParamsCache.all(),
  );

  // console.log(data)

  return (
    <PageContainer>
      <div className="space-y-6">
        <Heading
          title={`Customers (${total})`}
          description="Access and manage detailed customer information to improve service and maintain customer relationships."
          button={<AddCustomer />}
        />

        {/* <Separator /> */}
        <Suspense fallback={<TableSkeleton />}>
          <CustomerTable data={records} totalData={total} />
        </Suspense>
      </div>
    </PageContainer>
  );
}
