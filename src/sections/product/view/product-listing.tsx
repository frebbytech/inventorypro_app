import PageContainer from "@/components/layout/page-container";
import ProductTable from "../product-tables";
import { Heading } from "@/components/ui/heading";
import { searchParamsCache } from "@/lib/searchparams";
import { loadList } from "@/lib/lists";
import { getCurrentUser } from "@/actions/_actions";
import { AddProduct } from "@/components/admin/products/AddProduct";
import { getCategories } from "@/actions/product-category";
import TableSkeleton from "@/components/custom/skeleton/TableSkeleton";
import { Suspense } from "react";
import { BulkImportDialog } from "@/components/admin/import/BulkImportDialog";
// import type { SearchParams } from "nuqs/server";

export default async function ProductListingPage() {
  // Showcasing the use of search params cache in nested RSCs
  const productCategories = await getCategories();
  const { records, total_records: total } = await loadList(
    "products",
    await getCurrentUser(),
    searchParamsCache.all(),
  );



  const categoriesLabels = productCategories.data?.map((category) => {
    return {
      label: category.name,
      value: category.name,
    };
  });

  return (
    <PageContainer>
      <div className="space-y-6">
        <Heading
          title={`Products (${total})`}
          description="Easily manage all product listings, descriptions, categories, and relevant details for seamless inventory."
          button={
            <div className="flex items-center justify-end gap-3">
              <BulkImportDialog
                initialType="products"
                availableCategories={productCategories?.data || []}
              />
              <AddProduct categories={productCategories?.data || []} />
            </div>
          }
        />


        <Suspense fallback={<TableSkeleton />}>
          <ProductTable
            data={records}
            totalData={total}
            categoryList={categoriesLabels || []}
          />
        </Suspense>
      </div>
    </PageContainer>
  );
}
