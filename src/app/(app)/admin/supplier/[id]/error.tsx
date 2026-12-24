"use client";

import { ErrorScreen, type ErrorScreenProps } from "@/components/error-screen";

export default function SupplierError(props: ErrorScreenProps) {
  return (
    <ErrorScreen
      {...props}
      message="This supplier could not be shown."
      backHref="/admin/supplier"
      backLabel="Back to suppliers"
    />
  );
}
