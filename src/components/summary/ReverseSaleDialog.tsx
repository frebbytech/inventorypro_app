"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { reverseProductSale } from "@/actions/sales";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

type ReversalKind = "refunded" | "cancelled";

export function ReverseSaleDialog({ saleId }: { saleId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ReversalKind>("refunded");
  const [reason, setReason] = useState("");
  const [restock, setRestock] = useState(true);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const result = await reverseProductSale({ saleId, kind, reason, restock });
      if (!result.success) {
        toast.error("The sale was not changed", { description: result.message });
        return;
      }
      toast.success(kind === "refunded" ? "Sale refunded" : "Sale cancelled");
      setOpen(false);
      router.refresh();
    } catch {
      toast.error("The sale was not changed", {
        description: "Check your connection and try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">Refund or cancel</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Refund or cancel this sale</DialogTitle>
          <DialogDescription>
            The sale stays on record with your name and reason, and no longer counts in
            your totals. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <RadioGroup
            value={kind}
            onValueChange={(value) => setKind(value as ReversalKind)}
            aria-label="What happened"
          >
            <div className="flex items-center gap-3">
              <RadioGroupItem value="refunded" id="reverse-refunded" />
              <Label htmlFor="reverse-refunded">
                Refund: the customer gets the money back
              </Label>
            </div>
            <div className="flex items-center gap-3">
              <RadioGroupItem value="cancelled" id="reverse-cancelled" />
              <Label htmlFor="reverse-cancelled">
                Cancel: the sale was entered by mistake
              </Label>
            </div>
          </RadioGroup>

          <div className="space-y-2">
            <Label htmlFor="reverse-reason">Reason</Label>
            <Textarea
              id="reverse-reason"
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>

          <div className="flex items-center justify-between gap-6">
            <Label htmlFor="reverse-restock">Put the items back into stock</Label>
            <Switch id="reverse-restock" checked={restock} onCheckedChange={setRestock} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
            Keep sale
          </Button>
          <Button
            variant="destructive"
            onClick={save}
            disabled={saving || reason.trim() === ""}
          >
            {saving ? "Saving…" : kind === "refunded" ? "Refund sale" : "Cancel sale"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
