"use client";

import { useState } from "react";
import { toast } from "sonner";

import { updateSettings } from "@/actions/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/providers/SettingsProvider";
import type { Settings } from "@/types/globals";

const ROW = "flex items-center justify-between gap-6 px-5 py-4 sm:px-6";

export default function PermissionSettings({ settings }: { settings: Settings | null }) {
  const { refetchSettings } = useSettings();
  const [canRefund, setCanRefund] = useState(Boolean(settings?.members_can_refund));
  const [canAdjustStock, setCanAdjustStock] = useState(
    Boolean(settings?.members_can_adjust_stock),
  );
  const [discountLimit, setDiscountLimit] = useState(
    String(settings?.member_discount_limit_percent ?? 10),
  );
  const [saving, setSaving] = useState(false);

  const limit = Number(discountLimit);
  const limitIsValid =
    discountLimit.trim() !== "" && Number.isInteger(limit) && limit >= 0 && limit <= 100;

  async function save() {
    setSaving(true);
    try {
      const result = await updateSettings({
        members_can_refund: canRefund,
        members_can_adjust_stock: canAdjustStock,
        member_discount_limit_percent: limit,
      });
      if (!result.success) {
        toast.error("Couldn't save changes", { description: result.message });
        return;
      }
      await refetchSettings();
      toast.success("Changes saved");
    } catch {
      toast.error("Couldn't save changes", {
        description: "Check your connection and try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border bg-card" aria-labelledby="permissions-title">
      <header className="border-b px-5 py-4 sm:px-6">
        <h2 id="permissions-title" className="text-base font-semibold tracking-tight">
          Cashier permissions
        </h2>
        <p className="text-sm text-muted-foreground">
          Admins can always do all of this. Every refund and stock change is written to the
          audit log.
        </p>
      </header>

      <div className="divide-y">
        <div className={ROW}>
          <Label htmlFor="members-can-refund">Cashiers can refund and cancel sales</Label>
          <Switch
            id="members-can-refund"
            checked={canRefund}
            onCheckedChange={setCanRefund}
          />
        </div>
        <div className={ROW}>
          <Label htmlFor="members-can-adjust-stock">Cashiers can change stock counts</Label>
          <Switch
            id="members-can-adjust-stock"
            checked={canAdjustStock}
            onCheckedChange={setCanAdjustStock}
          />
        </div>
        <div className={ROW}>
          <div className="space-y-1">
            <Label htmlFor="member-discount-limit">
              Largest discount a cashier can give (%)
            </Label>
            {!limitIsValid && (
              <p role="alert" className="text-sm text-destructive">
                Enter a whole number from 0 to 100.
              </p>
            )}
          </div>
          <Input
            id="member-discount-limit"
            type="number"
            min={0}
            max={100}
            step={1}
            className="w-24 text-right"
            value={discountLimit}
            aria-invalid={!limitIsValid}
            onChange={(event) => setDiscountLimit(event.target.value)}
          />
        </div>
        <div className="flex justify-end px-5 py-4 sm:px-6">
          <Button onClick={save} disabled={saving || !limitIsValid}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>
    </section>
  );
}
