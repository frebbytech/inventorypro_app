"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { reportBrowserError } from "@/lib/report-error";

/** The last resort, for when the layout of the whole site fails. It cannot use its styles. */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => reportBrowserError(error), [error]);

  return (
    <html lang="en">
      <body style={{ fontFamily: "sans-serif", padding: "3rem", textAlign: "center" }}>
        <h1>Something went wrong</h1>
        <p>The app could not be shown. Your saved work is safe.</p>
        {error.digest ? <p>Error code: {error.digest}</p> : null}
        <button onClick={() => reset()}>Try again</button>
      </body>
    </html>
  );
}
