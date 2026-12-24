import PageContainer from "@/components/layout/page-container";
import { Heading } from "@/components/ui/heading";
import { Skeleton } from "@/components/ui/skeleton";

// Mirrors the Compose tab: the form on the left, recipients and preview on the right.
function Choices({ hint = false }: { hint?: boolean }) {
  return (
    <div className="space-y-3 px-5 py-5 sm:px-6">
      <div className="space-y-2">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-56 max-w-full" />
      </div>
      <div className="grid grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-2 rounded-lg border px-3 py-2.5">
            <Skeleton className="h-4 w-20 max-w-full" />
            {hint && <Skeleton className="h-3 w-16 max-w-full" />}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function MessagesLoading() {
  return (
    <PageContainer>
      <div className="space-y-6 pb-8" aria-busy="true">
        <div>
          <Heading
            title="Messages & Broadcasts"
            description="Send targeted Email, SMS, or internal In-App messages to suppliers, customers, or employees based on notification preferences."
          />
        </div>

        <div className="space-y-6">
          {/* Compose / History tabs */}
          <div className="flex h-12 w-fit items-center gap-6 rounded-xl border bg-card px-4">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-14" />
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <section className="self-start rounded-xl border bg-card lg:col-span-7">
              <div className="divide-y">
                <Choices hint />
                <Choices />

                {/* Subject and message */}
                <div className="space-y-4 px-5 py-5 sm:px-6">
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-16" />
                    <Skeleton className="h-12 w-full rounded-xl" />
                  </div>
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-36 w-full rounded-xl" />
                  </div>
                </div>

                <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-10 w-36" />
                </div>
              </div>
            </section>

            <div className="space-y-6 lg:col-span-5">
              {/* Recipients */}
              <section className="rounded-xl border bg-card">
                <header className="space-y-3 border-b px-5 py-4">
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-4 w-64 max-w-full" />
                  </div>
                  <Skeleton className="h-12 w-full rounded-xl" />
                </header>
                <div className="border-b bg-muted/30 px-4 py-2.5">
                  <Skeleton className="h-4 w-28" />
                </div>
                <div className="divide-y">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="flex items-center gap-3 px-4 py-2.5">
                      <Skeleton className="size-4 shrink-0 rounded-sm" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-4 w-48 max-w-full" />
                      </div>
                    </div>
                  ))}
                </div>
                <footer className="border-t px-5 py-3">
                  <Skeleton className="h-4 w-44" />
                </footer>
              </section>

              {/* Preview */}
              <section className="rounded-xl border bg-card">
                <header className="space-y-2 border-b px-5 py-4">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-4 w-44" />
                </header>
                <div className="p-5">
                  <Skeleton className="h-24 w-full rounded-lg" />
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
