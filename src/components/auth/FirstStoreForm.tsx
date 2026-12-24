"use client";

import { useState, type FormEvent } from "react";
import { createFirstStore } from "@/actions/first-store";
import Logo from "@/components/custom/Logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-policy";

const FIELDS = [
  { name: "storeName", label: "Store name", type: "text", autoComplete: "organization" },
  { name: "username", label: "Username", type: "text", autoComplete: "username" },
  { name: "email", label: "Email address", type: "email", autoComplete: "email" },
  { name: "password", label: "Password", type: "password", autoComplete: "new-password" },
] as const;

/** The first screen of a newly installed desktop app. */
export default function FirstStoreForm() {
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "");
    setError(null);
    if (value("password") !== value("repeat")) {
      setError("The two passwords are not the same.");
      return;
    }
    setIsSaving(true);
    try {
      const result = await createFirstStore({
        storeName: value("storeName"),
        username: value("username"),
        email: value("email"),
        password: value("password"),
      });
      if (result.success) {
        // A full load, so that every part of the app starts with the new store.
        window.location.assign("/");
        return;
      }
      setError(result.message ?? "The store could not be created. Try again.");
    } catch {
      setError("The store could not be created. Try again.");
    }
    setIsSaving(false);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <form onSubmit={handleSubmit} className="w-full max-w-sm space-y-5">
        <div className="h-9 w-9 overflow-hidden rounded-full">
          <Logo />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold text-foreground">Set up your store</h1>
          <p className="text-sm text-muted-foreground">
            Your sales and products are kept on this computer. Write the password down in a safe
            place, because nobody else can open your store.
          </p>
        </div>
        {error ? (
          <p role="alert" className="rounded-lg border border-destructive/50 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {FIELDS.map(({ name, label, ...input }) => (
          <div key={name} className="space-y-2">
            <Label htmlFor={name}>{label}</Label>
            <Input id={name} name={name} required disabled={isSaving} {...input} />
            {name === "password" ? (
              <p className="text-xs text-muted-foreground">
                At least {MIN_PASSWORD_LENGTH} characters.
              </p>
            ) : null}
          </div>
        ))}
        <div className="space-y-2">
          <Label htmlFor="repeat">Repeat the password</Label>
          <Input
            id="repeat"
            name="repeat"
            type="password"
            autoComplete="new-password"
            required
            disabled={isSaving}
          />
        </div>
        <Button type="submit" className="w-full" disabled={isSaving}>
          {isSaving ? "Creating your store..." : "Create store"}
        </Button>
      </form>
    </main>
  );
}
