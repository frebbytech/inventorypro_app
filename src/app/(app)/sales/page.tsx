import PageContainer from "@/components/layout/page-container";

import { CartProvider } from "@/components/providers/cart-provider";
import CartSummary from "@/components/sales/CartSummary";
import { searchParamsCache } from "@/lib/searchparams";
import { SearchParams } from "nuqs/server";
import { getPageMetadata } from "@/lib/metadata";
import { Metadata } from "next";
import { Suspense } from "react";
import ResponsivePanelWrapper from "@/components/sales/ResponsivePanelWrapper";
import SalesSkeleton from "@/components/custom/skeleton/SalesSkeleton";
import { getCategories } from "@/actions/product-category";
import { getCurrentUser } from "@/actions/_actions";
import { loadList } from "@/lib/lists";
// import { MobilePOSView } from "@/components/sales/MobilePOSView";
import ProductTable from "@/sections/sales/product-tables";

type PageProps = {
  searchParams: Promise<SearchParams>;
};

export const metadata: Metadata = getPageMetadata("/sales");

export default async function Page({ searchParams }: PageProps) {
  const resolvedSearchParams = await searchParams;
  searchParamsCache.parse(resolvedSearchParams);

  const [productCategories, products] = await Promise.all([
    getCategories(),
    getCurrentUser().then((user) => loadList("products", user, searchParamsCache.all())),
  ]);

  const categoriesLabels = productCategories.data?.map((category) => {
    return {
      label: category.name,
      value: category.name,
    };
  });

  return (
    <CartProvider>
      <div>
        {/* Suspense handles the background streaming behavior cleanly */}
        <Suspense fallback={<SalesSkeleton />}>
          <>
            {/* <div className="hidden md:block"> */}
            <div>
              <ResponsivePanelWrapper
                productListing={
                  <ProductTable
                    data={products.records}
                    totalData={products.total_records}
                    categoryList={categoriesLabels || []}
                  />
                }
                cartSummary={<CartSummary />}
              />
            </div>
            {/* <MobilePOSView
              data={products.records}
              totalData={products.total_records}
              categoryList={categoriesLabels || []}
            /> */}
          </>
        </Suspense>
      </div>
    </CartProvider>
  );
}
