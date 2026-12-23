import { redirect } from "next/navigation";
import {
  getSuperAdminBootstrapState,
  getSuperAdminSession,
} from "@/lib/super-admin";
import SuperAdminLoginForm from "@/components/super-admin/SuperAdminLoginForm";

export const dynamic = "force-dynamic";

export default async function SuperAdminLoginPage() {
  const session = await getSuperAdminSession();
  if (session) {
    redirect("/super-admin");
  }

  const bootstrapState = await getSuperAdminBootstrapState();

  return (
    <SuperAdminLoginForm
      bootstrapRequired={bootstrapState.bootstrapRequired}
      claimAllowed={bootstrapState.claimAllowed}
    />
  );
}
