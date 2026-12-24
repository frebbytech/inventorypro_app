"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { reportBrowserError } from "@/lib/report-error";

export interface ErrorScreenProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export function ErrorScreen({
  error,
  reset,
  message = "This page could not be shown. Your saved work is safe.",
  backHref = "/",
  backLabel = "Go to the start page",
}: ErrorScreenProps & { message?: string; backHref?: string; backLabel?: string }) {
  useEffect(() => {
    console.error(error);
    reportBrowserError(error);
  }, [error]);

  return (
    <div
      role="alert"
      className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <h1 className="text-xl font-semibold text-foreground">Something went wrong</h1>
      <p className="max-w-md text-sm text-muted-foreground">{message}</p>
      {error.digest ? (
        <p className="text-xs text-muted-foreground">Error code: {error.digest}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap justify-center gap-3">
        <Button onClick={reset}>Try again</Button>
        <Button variant="outline" asChild>
          <Link href={backHref}>{backLabel}</Link>
        </Button>
      </div>
    </div>
  );
}
