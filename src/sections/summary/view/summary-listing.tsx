import PageContainer from "@/components/layout/page-container";
import { Heading } from "@/components/ui/heading";
import { Separator } from "@/components/ui/separator";
import { getCurrentUser } from "@/actions/_actions";
import { loadList, salesTotals } from "@/lib/lists";
import { searchParamsCache } from "@/lib/searchparams";
import SummaryTable from "../summary-tables";

export default async function SummaryListingPage() {
  const user = await getCurrentUser();
  const params = searchParamsCache.all();
  const [{ records }, totals] = await Promise.all([
    loadList("sales", user, params),
    user ? salesTotals(user, params) : { count: 0, revenue: 0 },
  ]);

  return (
    <PageContainer>
      <div className="space-y-6">
        <div className="flex items-start justify-between">
          <Heading
            title={`Sales Summary (${totals.count})`}
            description="Analyze detailed sales performance, trends, and summaries to gain insights for strategic planning."
          />
        </div>
        <Separator />

        <SummaryTable data={records} totals={totals} />
      </div>
    </PageContainer>
  );
}
