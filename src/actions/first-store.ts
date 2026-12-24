"use server";

import { z } from "zod";
import { createUserSession, registerWorkspaceAccount, setAuthCookie } from "@/lib/auth";
import { needsFirstStore } from "@/lib/first-store";
import { getPasswordProblem } from "@/lib/password-policy";
import { Result } from "@/types/globals";

const firstStoreSchema = z.object({
  storeName: z.string().trim().min(2, "Enter the name of your store.").max(120),
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]{3,40}$/, "Use 3 to 40 letters, digits, dots or dashes as username."),
  email: z.string().trim().email("Enter a valid email address.").max(200),
  password: z.string().max(200),
});

/** Create the store of a newly installed desktop app, and sign its owner in. */
export async function createFirstStore(
  data: z.input<typeof firstStoreSchema>,
): Promise<Result<{ success: true }>> {
  if (!(await needsFirstStore())) return Result.fail("This app already has a store. Sign in.");
  const parsed = firstStoreSchema.safeParse(data);
  if (!parsed.success) return Result.fail(parsed.error.issues[0].message);
  const problem = getPasswordProblem(parsed.data.password, parsed.data);
  if (problem) return Result.fail(problem);
  try {
    const { tenant, user } = await registerWorkspaceAccount(parsed.data);
    await setAuthCookie(
      await createUserSession({
        userId: user.id,
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        username: user.username,
        role: "admin",
      }),
    );
    return Result.ok({ success: true });
  } catch (error) {
    console.error("Could not create the first store:", error);
    return Result.fail("The store could not be created. Try again.");
  }
}
