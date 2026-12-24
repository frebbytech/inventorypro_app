"use client";

import { ErrorScreen, type ErrorScreenProps } from "@/components/error-screen";

export default function SuperAdminError(props: ErrorScreenProps) {
  return <ErrorScreen {...props} backHref="/super-admin" backLabel="Go to the overview" />;
}
