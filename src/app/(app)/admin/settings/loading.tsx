import PageContainer from "@/components/layout/page-container";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";

// Mirrors the settings page: heading, tab bar, then the Business tab (the default).
const TAB_WIDTHS = ["w-14", "w-10", "w-[88px]", "w-20", "w-14", "w-20", "w-[101px]", "w-14", "w-[98px]"];
const ROW = "grid gap-4 px-5 py-5 sm:px-6 md:grid-cols-[14rem_1fr]";

function RowLabel({ hint = false }: { hint?: boolean }) {
  return (
    <div className="space-y-2">
      <Skeleton className="h-4 w-28" />
      {hint && <Skeleton className="h-4 w-44 max-w-full" />}
    </div>
  );
}

export default function SettingsLoading() {
  return (
    <PageContainer>
      <div className="space-y-6" aria-busy="true">
        <Heading
          title="Settings"
          description="Manage your application preferences and business information"
        />

        <div className="space-y-6">
          <div className="no-scrollbar flex h-12 items-center gap-8 overflow-x-auto rounded-xl border bg-card px-[22px] md:w-fit">
            {TAB_WIDTHS.map((width, i) => (
              <Skeleton key={i} className={`h-4 shrink-0 ${width}`} />
            ))}
          </div>

          <section className="rounded-xl border bg-card">
            <header className="space-y-2 border-b px-5 py-4 sm:px-6">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-4 w-72 max-w-full" />
            </header>

            <div className="divide-y">
              {/* Logo */}
              <div className={ROW}>
                <RowLabel hint />
                <div className="flex items-center gap-4">
                  <Skeleton className="size-20 shrink-0 rounded-lg" />
                  <Skeleton className="h-9 w-28" />
                </div>
              </div>

              {/* Business name */}
              <div className={ROW}>
                <RowLabel />
                <Skeleton className="h-12 w-full max-w-md rounded-xl" />
              </div>

              {/* Address */}
              <div className={ROW}>
                <RowLabel />
                <Skeleton className="h-20 w-full max-w-md rounded-xl" />
              </div>

              {/* Contact */}
              <div className={ROW}>
                <RowLabel hint />
                <div className="grid max-w-xl gap-4 sm:grid-cols-2">
                  {[0, 1].map((i) => (
                    <div key={i} className="space-y-2">
                      <Skeleton className="h-4 w-16" />
                      <Skeleton className="h-12 w-full rounded-xl" />
                    </div>
                  ))}
                </div>
              </div>

              {/* Tax rate */}
              <div className={ROW}>
                <RowLabel hint />
                <Skeleton className="h-12 w-40 rounded-xl" />
              </div>

              <div className="flex justify-end px-5 py-4 sm:px-6">
                <Skeleton className="h-10 w-32" />
              </div>
            </div>
          </section>
        </div>
      </div>
    </PageContainer>
  );
}
