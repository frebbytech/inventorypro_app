import PageContainer from "@/components/layout/page-container";
import SupplierTable from "../supplier-tables";
import { Heading } from "@/components/ui/heading";
import { Separator } from "@/components/ui/separator";
import { searchParamsCache } from "@/lib/searchparams";
import { loadList } from "@/lib/lists";
import { getCurrentUser } from "@/actions/_actions";
import AddSupplier from "@/components/admin/suppliers/AddSupplier";
import { Suspense } from "react";
import TableSkeleton from "@/components/custom/skeleton/TableSkeleton";

export default async function SupplierListingPage() {
  // Showcasing the use of search params cache in nested RSCs
  const { records, total_records: total } = await loadList(
    "suppliers",
    await getCurrentUser(),
    searchParamsCache.all(),
  );


  return (
    <PageContainer>
      <div className="space-y-6">
        <Heading
          title={`Suppliers (${total})`}
          description="Organize, track, and nurture supplier relationships to ensure a reliable supply chain and smooth procurement."
       button={ <AddSupplier />}
       />
       
        <Suspense fallback={<TableSkeleton />}>
          <SupplierTable data={records} totalData={total} />
        </Suspense>
      </div>
    </PageContainer>
  );
}
