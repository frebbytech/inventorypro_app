"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { updatePlatformMobileServerUrl } from "@/actions/super-admin";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { PlatformMobileServerConfig } from "@/types/super-admin";

interface PlatformServerUrlCardProps {
  initialConfig: PlatformMobileServerConfig;
}

/* -------------------------------------------------------------------------- */
/*  Helpers (module scope)                                                    */
/* -------------------------------------------------------------------------- */

const dateFormat = new Intl.DateTimeFormat("en-GH", { dateStyle: "medium" });

function formatDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : dateFormat.format(date);
}

const errorMessage = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

// Hosts a phone outside your own network can't reach.
const LOCAL_HOST = /^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]$)|\.local$/i;

type UrlCheck = { url: string; warning?: string } | { error: string };

/**
 * Checks and tidies what was typed. This address is read by every tenant's
 * mobile app, so a typo here stops syncing for all of them at once. Blank is
 * allowed: it means "detect the address automatically".
 */
function checkServerUrl(raw: string): UrlCheck {
  const value = raw.trim();
  if (!value) return { url: "" };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { error: "Enter a full address, like https://api.example.com." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { error: "The address must start with https:// (or http://)." };
  }

  // Keep the origin and any path; drop a trailing slash, query and fragment.
  const url = parsed.origin + parsed.pathname.replace(/\/+$/, "");

  const warnings: string[] = [];
  if (parsed.protocol === "http:") {
    warnings.push("Plain http isn't encrypted, and phones often refuse to connect to it.");
  }
  if (LOCAL_HOST.test(parsed.hostname)) {
    warnings.push("This looks like a local or private address that phones outside your network can't reach.");
  }
  return { url, warning: warnings.join(" ") || undefined };
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

export default function PlatformServerUrlCard({ initialConfig }: PlatformServerUrlCardProps) {
  const [config, setConfig] = useState<PlatformMobileServerConfig>(initialConfig);
  const [urlInput, setUrlInput] = useState(initialConfig.serverUrl);
  const [currentOrigin, setCurrentOrigin] = useState("");
  const [saving, setSaving] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [pending, setPending] = useState<{ url: string; warning?: string } | null>(null);

  const lastSavedRef = useRef(initialConfig.serverUrl);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The parent hands down a new config object every time it reloads (after any
  // tenant is created, edited or suspended). Replacing the text box each time
  // would wipe a half-typed address, so the box only follows the saved value
  // when the person hasn't started editing it.
  useEffect(() => {
    setConfig(initialConfig);
    setUrlInput((current) => (current.trim() === lastSavedRef.current ? initialConfig.serverUrl : current));
    lastSavedRef.current = initialConfig.serverUrl;
  }, [initialConfig]);

  useEffect(() => {
    setCurrentOrigin(window.location.origin.replace(/\/+$/, ""));
    return () => clearTimeout(copyTimer.current);
  }, []);

  const check = useMemo(() => checkServerUrl(urlInput), [urlInput]);
  const isValid = "url" in check;
  const dirty = isValid && check.url !== config.serverUrl;
  const warning = isValid ? check.warning : undefined;

  function clearMessages() {
    setError(null);
    setSuccessMsg(null);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isValid || !dirty || saving) return;
    clearMessages();
    setPending({ url: check.url, warning: check.warning });
  }

  async function applyChange(url: string) {
    setSaving(true);
    clearMessages();
    try {
      const res = await updatePlatformMobileServerUrl(url);
      if (!res.success || !res.data) {
        setError(res.message || "Couldn't save the server address.");
        return;
      }
      lastSavedRef.current = res.data.serverUrl;
      setConfig(res.data);
      setUrlInput(res.data.serverUrl);
      setSuccessMsg(
        res.data.serverUrl
          ? "Saved. Every tenant's mobile app will now use this address."
          : "Cleared. Mobile apps will detect the address automatically."
      );
    } catch (err) {
      setError(errorMessage(err, "Couldn't save the server address."));
    } finally {
      setSaving(false);
      setPending(null);
    }
  }

  async function handleCopy() {
    const value = urlInput.trim() || currentOrigin;
    if (!value) return;

    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopyState("idle"), 1800);
  }

  const updated = formatDate(config.updatedAt);
  const showUseCurrent = Boolean(currentOrigin) && urlInput.trim() !== currentOrigin;

  return (
    <section className="rounded-xl border bg-card" aria-labelledby="platform-server-title">
      <header className="flex flex-col gap-2 border-b px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 id="platform-server-title" className="text-base font-semibold tracking-tight">
              Mobile sync server
            </h2>
            <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  config.configuredBySuperAdmin ? "bg-emerald-500" : "bg-muted-foreground/40"
                )}
              />
              {config.configuredBySuperAdmin ? "Set manually" : "Detected automatically"}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            One address for every tenant. Mobile apps read it when they sign in and sync, so tenants never
            type a server address themselves.
          </p>
        </div>

        {updated && (
          <p className="shrink-0 text-sm text-muted-foreground">
            Updated {updated}
            {config.updatedBy ? ` by @${config.updatedBy}` : ""}
          </p>
        )}
      </header>

      <form onSubmit={handleSubmit} className="space-y-4 px-5 py-5 sm:px-6">
        {error && (
          <p role="alert" className="rounded-md border border-l-4 border-l-destructive px-3 py-2 text-sm">
            {error}
          </p>
        )}
        {successMsg && (
          <p role="status" className="rounded-md border border-l-4 border-l-emerald-500 px-3 py-2 text-sm">
            {successMsg}
          </p>
        )}

        <div className="space-y-2">
          <Label htmlFor="platform-mobile-server-url">Server address</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="platform-mobile-server-url"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                clearMessages();
              }}
              placeholder={currentOrigin || "https://your-server.example.com"}
              aria-invalid={!isValid}
              aria-describedby="platform-server-hint"
              className="font-mono"
              disabled={saving}
            />

            <div className="flex gap-2">
              {showUseCurrent && (
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  disabled={saving}
                  onClick={() => {
                    setUrlInput(currentOrigin);
                    clearMessages();
                  }}
                >
                  Use current host
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                className="shrink-0"
                onClick={handleCopy}
                disabled={!urlInput.trim() && !currentOrigin}
              >
                {copyState === "copied" ? "Copied" : copyState === "failed" ? "Couldn't copy" : "Copy"}
              </Button>
            </div>
          </div>

          <p
            id="platform-server-hint"
            className={cn(
              "text-sm",
              !isValid ? "text-destructive" : warning ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
            )}
          >
            {!isValid
              ? check.error
              : (warning ?? "Leave blank to let mobile apps detect the address automatically.")}
          </p>
        </div>

        <div className="flex items-center justify-end gap-2">
          {config.configuredBySuperAdmin && (
            <Button type="button" variant="outline" disabled={saving} onClick={() => setPending({ url: "" })}>
              Use automatic detection
            </Button>
          )}
          <Button type="submit" disabled={saving || !dirty || !isValid}>
            {saving ? "Saving…" : "Save address"}
          </Button>
        </div>
      </form>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && !saving && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.url ? "Change the sync server for every tenant?" : "Switch to automatic detection?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Every tenant's mobile app reads this address when it signs in and syncs. A wrong address stops
              syncing for all of them until it's fixed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <dl className="space-y-2 rounded-lg border px-4 py-3 text-sm">
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-muted-foreground">Now</dt>
              <dd className="min-w-0 truncate font-mono">{config.serverUrl || "Automatic detection"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <dt className="text-muted-foreground">Change to</dt>
              <dd className="min-w-0 truncate font-mono font-medium">{pending?.url || "Automatic detection"}</dd>
            </div>
          </dl>

          {pending?.warning && <p className="text-sm text-amber-600 dark:text-amber-400">{pending.warning}</p>}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(e) => {
                e.preventDefault();
                if (pending) void applyChange(pending.url);
              }}
            >
              {saving ? "Saving…" : "Confirm change"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

// "use client";

// import React, { useEffect, useState } from "react";
// import {
//   AlertCircle,
//   Check,
//   CheckCircle2,
//   Copy,
//   Globe,
//   RotateCcw,
//   Server,
// } from "lucide-react";
// import { updatePlatformMobileServerUrl } from "@/actions/super-admin";
// import type { PlatformMobileServerConfig } from "@/types/super-admin";
// import { Button } from "@/components/ui/button";
// import { Input } from "@/components/ui/input";
// import { Label } from "@/components/ui/label";

// interface PlatformServerUrlCardProps {
//   initialConfig: PlatformMobileServerConfig;
// }

// export default function PlatformServerUrlCard({
//   initialConfig,
// }: PlatformServerUrlCardProps) {
//   const [config, setConfig] =
//     useState<PlatformMobileServerConfig>(initialConfig);
//   const [urlInput, setUrlInput] = useState<string>(initialConfig.serverUrl);
//   const [currentOrigin, setCurrentOrigin] = useState<string>("");
//   const [saving, setSaving] = useState(false);
//   const [copied, setCopied] = useState(false);
//   const [error, setError] = useState<string | null>(null);
//   const [successMsg, setSuccessMsg] = useState<string | null>(null);

//   useEffect(() => {
//     setConfig(initialConfig);
//     setUrlInput(initialConfig.serverUrl);
//   }, [initialConfig]);

//   useEffect(() => {
//     if (typeof window !== "undefined" && window.location?.origin) {
//       setCurrentOrigin(window.location.origin.replace(/\/+$/, ""));
//     }
//   }, []);

//   async function handleSave(e: React.FormEvent) {
//     e.preventDefault();
//     setError(null);
//     setSuccessMsg(null);
//     setSaving(true);
//     try {
//       const res = await updatePlatformMobileServerUrl(urlInput);
//       if (!res.success || !res.data) {
//         setError(res.message || "Failed to save static server URL.");
//         return;
//       }
//       setConfig(res.data);
//       setUrlInput(res.data.serverUrl);
//       setSuccessMsg(
//         res.data.serverUrl
//           ? "Saved global static server URL for all mobile tenants."
//           : "Cleared custom static URL; mobile will use automatic host fallback.",
//       );
//     } catch (err: unknown) {
//       setError(
//         err instanceof Error ? err.message : "Failed to save server URL.",
//       );
//     } finally {
//       setSaving(false);
//     }
//   }

//   async function handleReset() {
//     setError(null);
//     setSuccessMsg(null);
//     setSaving(true);
//     try {
//       const res = await updatePlatformMobileServerUrl("");
//       if (!res.success || !res.data) {
//         setError(res.message || "Failed to reset server URL.");
//         return;
//       }
//       setConfig(res.data);
//       setUrlInput(res.data.serverUrl);
//       setSuccessMsg("Reset to automatic host fallback.");
//     } finally {
//       setSaving(false);
//     }
//   }

//   async function handleCopy() {
//     const valueToCopy = urlInput.trim() || currentOrigin;
//     if (!valueToCopy || typeof navigator === "undefined" || !navigator.clipboard) {
//       return;
//     }
//     try {
//       await navigator.clipboard.writeText(valueToCopy);
//       setCopied(true);
//       setTimeout(() => setCopied(false), 1800);
//     } catch {
//       // ignore clipboard errors
//     }
//   }

//   return (
//     <section className="rounded-lg border border-border bg-card p-5">
//       <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
//         <div className="flex items-start gap-3">
//           <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-primary/10 text-primary">
//             <Server className="h-4 w-4" />
//           </div>
//           <div>
//             <div className="flex flex-wrap items-center gap-2">
//               <h2 className="text-sm font-semibold text-foreground">
//                 Mobile Sync Server URL (Global Static Endpoint)
//               </h2>
//               <span
//                 className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
//                   config.configuredBySuperAdmin
//                     ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
//                     : "border-border bg-muted/50 text-muted-foreground"
//                 }`}
//               >
//                 <Globe className="h-3 w-3" />
//                 <span>
//                   {config.configuredBySuperAdmin
//                     ? "Super Admin Configured"
//                     : "Auto-Detect Fallback"}
//                 </span>
//               </span>
//             </div>
//             <p className="mt-1 text-xs text-muted-foreground">
//               Set the reusable backend URL once for every tenant. Mobile apps
//               fetch this URL automatically on sign-in and cloud sync—tenants
//               never need to enter a server address.
//             </p>
//           </div>
//         </div>

//         {config.updatedAt && (
//           <p className="shrink-0 font-mono text-[11px] text-muted-foreground">
//             Updated{" "}
//             {new Date(config.updatedAt).toLocaleDateString("en-US", {
//               month: "short",
//               day: "numeric",
//               year: "numeric",
//             })}
//             {config.updatedBy ? ` by @${config.updatedBy}` : ""}
//           </p>
//         )}
//       </div>

//       {error && (
//         <div
//           role="alert"
//           className="mt-3 flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
//         >
//           <AlertCircle className="h-3.5 w-3.5 shrink-0" />
//           <span>{error}</span>
//         </div>
//       )}

//       {successMsg && (
//         <div className="mt-3 flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
//           <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
//           <span>{successMsg}</span>
//         </div>
//       )}

//       <form
//         onSubmit={handleSave}
//         className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-end"
//       >
//         <div className="flex-1 space-y-1.5">
//           <Label htmlFor="platform-mobile-server-url" className="text-xs">
//             Static Backend URL
//           </Label>
//           <div className="flex gap-2">
//             <Input
//               id="platform-mobile-server-url"
//               type="url"
//               value={urlInput}
//               onChange={(e) => {
//                 setUrlInput(e.target.value);
//                 setError(null);
//                 setSuccessMsg(null);
//               }}
//               placeholder={
//                 currentOrigin || "https://your-inventorypro-server.com"
//               }
//               className="font-mono text-xs"
//               disabled={saving}
//             />
//             {currentOrigin && (
//               <Button
//                 type="button"
//                 variant="outline"
//                 size="sm"
//                 onClick={() => {
//                   setUrlInput(currentOrigin);
//                   setError(null);
//                   setSuccessMsg(null);
//                 }}
//                 disabled={saving}
//                 className="shrink-0 text-xs"
//               >
//                 Use Current Host
//               </Button>
//             )}
//             <Button
//               type="button"
//               variant="outline"
//               size="sm"
//               onClick={handleCopy}
//               disabled={!urlInput.trim() && !currentOrigin}
//               className="shrink-0 gap-1.5 px-2.5 text-xs"
//               title="Copy server URL"
//             >
//               {copied ? (
//                 <Check className="h-3.5 w-3.5 text-emerald-600" />
//               ) : (
//                 <Copy className="h-3.5 w-3.5" />
//               )}
//               <span className="hidden md:inline">
//                 {copied ? "Copied" : "Copy"}
//               </span>
//             </Button>
//           </div>
//         </div>

//         <div className="flex items-center gap-2">
//           {config.configuredBySuperAdmin && (
//             <Button
//               type="button"
//               variant="outline"
//               size="sm"
//               onClick={handleReset}
//               disabled={saving}
//               className="gap-1.5 text-xs"
//               title="Clear custom override and fall back to host auto-detection"
//             >
//               <RotateCcw className="h-3.5 w-3.5" />
//               <span>Reset</span>
//             </Button>
//           )}
//           <Button type="submit" size="sm" disabled={saving} className="text-xs">
//             {saving ? "Saving..." : "Save Static URL"}
//           </Button>
//         </div>
//       </form>
//     </section>
//   );
// }
