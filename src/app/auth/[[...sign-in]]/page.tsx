import { Metadata } from "next";
import FirstStoreForm from "@/components/auth/FirstStoreForm";
import SignInForm from "@/components/auth/SignInForm";
import { needsFirstStore } from "@/lib/first-store";
import { getPageMetadata } from "@/lib/metadata";

export const metadata: Metadata = getPageMetadata("/auth/sign-in");
export const dynamic = "force-dynamic";

export default async function SignInPage() {
  return (await needsFirstStore()) ? <FirstStoreForm /> : <SignInForm />;
}
