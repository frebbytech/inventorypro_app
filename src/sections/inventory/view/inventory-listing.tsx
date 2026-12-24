
import PageContainer from "@/components/layout/page-container";
import InventoryTable from "../inventory-tables";
import { Heading } from "@/components/ui/heading";
import { Separator } from "@/components/ui/separator";
import { searchParamsCache } from "@/lib/searchparams";
import { loadList } from "@/lib/lists";
import { getCurrentUser } from "@/actions/_actions";

export default async function InventoryListingPage() {
  // Showcasing the use of search params cache in nested RSCs
  const { records, total_records: total } = await loadList(
    "inventory",
    await getCurrentUser(),
    searchParamsCache.all(),
  );

  return (
    <PageContainer>
      <div className="space-y-6">
        <div className="flex items-start justify-between">
          <Heading
            title={`Inventory (${total})`}
            description="Track, monitor, and update inventory levels to ensure accurate stock availability and reduce shortages."
          />
        </div>
        <InventoryTable
          data={records}
          totalData={total}
        />
      </div>
    </PageContainer>
  );
}
