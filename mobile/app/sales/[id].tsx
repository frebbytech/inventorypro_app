import React, { useCallback, useEffect, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  FileDown,
  Printer,
  Receipt,
  RotateCcw,
  Share2,
  X,
} from "lucide-react-native";
import { useApiClient } from "@/api/ApiProvider";
import { useAuth } from "@/api/AuthProvider";
import {
  getStoredPrinterConfig,
  getStoredReceiptPaperSize,
  setStoredReceiptPaperSize,
  type StoredThermalPrinterConfig,
} from "@/api/tokenStorage";
import { EmptyState } from "@/components/EmptyState";
import { InlineErrorBanner } from "@/components/InlineErrorBanner";
import { LoadingState } from "@/components/LoadingState";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  Input,
  SegmentedTabs,
  useToast,
} from "@/components/ui";
import { useTheme } from "@/theme";
import type { PaperSize, SaleReceiptDetail } from "@/types/domain";
import {
  normalizeError,
  type NormalizedAppError,
} from "@/utils/errorHandler";
import {
  capitalizeLabel,
  formatCurrency,
  formatDateTime,
  formatNumber,
} from "@/utils/formatters";
import { hapticError, hapticLight, hapticSuccess } from "@/utils/haptics";
import {
  exportReceiptPdf,
  getReceiptPaperLayout,
  printReceipt,
  shareReceiptText,
} from "@/utils/receiptExport";
import { getStaffPermissions } from "@/utils/permissions";
import { printReceiptWithHardware } from "@/utils/thermalPrinter";

const REFUND_REASONS = [
  "Customer return",
  "Wrong item",
  "Damaged item",
  "Duplicate charge",
] as const;

const PAPER_OPTIONS: { value: PaperSize; label: string }[] = [
  { value: "thermal_58mm", label: "58mm Thermal" },
  { value: "thermal_80mm", label: "80mm Thermal" },
  { value: "a4", label: "A4 Sheet" },
];

export default function ReceiptDetailScreen() {
  const { id, autoPrint } = useLocalSearchParams<{
    id: string;
    autoPrint?: string;
  }>();
  const { theme } = useTheme();
  const api = useApiClient();
  const { store, user } = useAuth();
  const { canRefund } = getStaffPermissions(user?.role, store);
  const toast = useToast();
  const router = useRouter();
  const { colors, spacing, radii, typography, fontFamilies } = theme;

  const [receipt, setReceipt] = useState<SaleReceiptDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<NormalizedAppError | null>(null);
  const [paperSize, setPaperSize] = useState<PaperSize>(
    store?.paperSize ?? "thermal_80mm",
  );
  const [busyAction, setBusyAction] = useState<"share" | "print" | "pdf" | null>(
    null,
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [printerConfig, setPrinterConfig] =
    useState<StoredThermalPrinterConfig | null>(null);
  const [hardwareFallbackAvailable, setHardwareFallbackAvailable] =
    useState(false);
  const autoPrintTriggeredRef = React.useRef(false);

  // Refund modal state
  const [refundModalOpen, setRefundModalOpen] = useState(false);
  const [refundReason, setRefundReason] = useState("");
  const [restockItems, setRestockItems] = useState(true);
  const [refunding, setRefunding] = useState(false);
  const [refundError, setRefundError] = useState<NormalizedAppError | null>(null);

  useEffect(() => {
    void getStoredReceiptPaperSize().then((saved) => {
      if (saved) {
        setPaperSize(saved);
      } else if (store?.paperSize) {
        setPaperSize(store.paperSize);
      }
    });
    void getStoredPrinterConfig().then(setPrinterConfig);
  }, [store?.paperSize]);

  const handleChangePaperSize = (nextSize: PaperSize) => {
    void hapticLight();
    setPaperSize(nextSize);
    void setStoredReceiptPaperSize(nextSize);
  };

  const loadReceipt = useCallback(async () => {
    if (!id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getSaleReceiptById(String(id));
      setReceipt(res);
    } catch (err) {
      setLoadError(
        normalizeError(err, {
          fallback: "Could not load this receipt. Please try again.",
          context: "receipt-detail.load",
        }),
      );
    } finally {
      setLoading(false);
    }
  }, [api, id]);

  useEffect(() => {
    void loadReceipt();
  }, [loadReceipt]);

  const runExportAction = useCallback(
    async (kind: "share" | "print" | "pdf" | "os_print") => {
      if (!receipt || busyAction) return;
      void hapticLight();
      setBusyAction(kind === "os_print" ? "print" : kind);
      setFeedback(null);
      setHardwareFallbackAvailable(false);
      try {
        if (kind === "share") {
          await shareReceiptText(receipt, paperSize);
        } else if (kind === "os_print") {
          await printReceipt(receipt, paperSize);
        } else if (kind === "print") {
          const activeCfg = printerConfig ?? (await getStoredPrinterConfig());
          const printRes = await printReceiptWithHardware(
            receipt,
            paperSize,
            activeCfg,
          );
          if (printRes.channel !== "system") {
            void hapticSuccess();
            setFeedback({ type: "success", text: printRes.summary });
            toast.success("Receipt Printed", printRes.summary);
          }
        } else {
          await exportReceiptPdf(receipt, paperSize);
        }
      } catch (err) {
        void hapticError();
        const normalized = normalizeError(err, {
          fallback: "Unable to complete receipt export action.",
          context: `receipt-detail.export.${kind}`,
        });
        if (
          kind === "print" &&
          printerConfig &&
          printerConfig.transport !== "system"
        ) {
          setHardwareFallbackAvailable(true);
        }
        setFeedback({
          type: "error",
          text: normalized.userMessage,
        });
      } finally {
        setBusyAction(null);
      }
    },
    [receipt, busyAction, paperSize, printerConfig, toast],
  );

  useEffect(() => {
    if (
      autoPrint === "1" &&
      receipt &&
      !loading &&
      !autoPrintTriggeredRef.current
    ) {
      autoPrintTriggeredRef.current = true;
      void runExportAction("print");
    }
  }, [autoPrint, receipt, loading, runExportAction]);

  const handleConfirmRefund = async () => {
    if (!receipt || refunding) return;
    setRefunding(true);
    setRefundError(null);
    try {
      const updated = await api.refundSale(receipt.id, {
        reason: refundReason.trim(),
        restockItems,
      });
      void hapticSuccess();
      setReceipt(updated);
      setRefundModalOpen(false);
      setRefundReason("");
      const refundMsg = restockItems
        ? "Sale refunded and items restored to inventory."
        : "Sale marked as refunded without restocking.";
      setFeedback({
        type: "success",
        text: refundMsg,
      });
      toast.success("Sale refunded", refundMsg);
    } catch (err) {
      void hapticError();
      const normalized = normalizeError(err, {
        fallback: "Could not process refund right now. Please try again.",
        context: "receipt-detail.refund",
      });
      setRefundError(normalized);
      toast.error(
        "Refund failed",
        normalized.userMessage,
        undefined,
        normalized.requiresSignIn
          ? {
              label: "Sign In",
              onPress: () => {
                setRefundModalOpen(false);
                router.replace("/sign-in");
              },
            }
          : normalized.retryable
            ? { label: "Retry", onPress: () => void handleConfirmRefund() }
            : undefined,
      );
    } finally {
      setRefunding(false);
    }
  };

  if (loading) {
    return <LoadingState message="Loading receipt details..." />;
  }

  if (loadError && !receipt) {
    return (
      <View
        style={[
          styles.notFoundWrap,
          { backgroundColor: colors.background, padding: spacing.base },
        ]}
      >
        <InlineErrorBanner
          message={loadError.userMessage}
          category={loadError.category}
          onRetry={() => void loadReceipt()}
          retrying={loading}
          onSignIn={
            loadError.requiresSignIn
              ? () => router.replace("/sign-in")
              : undefined
          }
        />
      </View>
    );
  }

  if (!receipt) {
    return (
      <View
        style={[
          styles.notFoundWrap,
          { backgroundColor: colors.background, padding: spacing.base },
        ]}
      >
        <EmptyState
          icon={<Receipt size={36} color={colors.mutedForeground} />}
          title="Receipt not found"
          description="This transaction could not be found in the SQLite database."
          action={
            <Button
              title="Back to Sales"
              variant="outline"
              size="sm"
              onPress={() => router.back()}
            />
          }
        />
      </View>
    );
  }

  const isCompleted = receipt.status === "completed";
  const isRefunded = receipt.status === "refunded";
  const statusVariant = isCompleted
    ? "success"
    : isRefunded
      ? "warning"
      : "danger";

  const totalUnits = receipt.items.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <>
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={{
          padding: spacing.base,
          gap: spacing.base,
          paddingBottom: spacing["3xl"],
        }}
      >
        {feedback ? (
          <View
            style={[
              styles.feedbackBanner,
              {
                backgroundColor:
                  feedback.type === "success"
                    ? colors.successTint
                    : colors.dangerTint,
                borderColor:
                  feedback.type === "success"
                    ? colors.successBorder
                    : colors.dangerBorder,
                borderRadius: radii.xl,
                padding: spacing.md,
              },
            ]}
          >
            {feedback.type === "success" ? (
              <CheckCircle2 size={16} color={colors.successText} />
            ) : (
              <AlertCircle size={16} color={colors.dangerText} />
            )}
            <Text
              style={[
                typography.caption,
                {
                  color:
                    feedback.type === "success"
                      ? colors.successText
                      : colors.dangerText,
                  flex: 1,
                },
              ]}
            >
              {feedback.text}
            </Text>
          </View>
        ) : null}

        {/* Receipt Header & KPI Strip */}
        <Card>
          <View
            style={{
              padding: spacing.base,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: colors.border,
              gap: spacing.xs + 2,
            }}
          >
            <View style={styles.headerTop}>
              <Text
                style={[
                  typography.titleXsm,
                  typography.tabular,
                  { color: colors.foreground, flex: 1 },
                ]}
              >
                {receipt.receiptNo}
              </Text>
              <Badge
                label={capitalizeLabel(receipt.status)}
                variant={statusVariant}
              />
            </View>

            <Text style={[typography.body, { color: colors.mutedForeground }]}>
              {receipt.customerName}
              {receipt.customerPhone ? ` · ${receipt.customerPhone}` : ""}
            </Text>
            <Text style={[typography.caption, { color: colors.mutedForeground }]}>
              {formatDateTime(receipt.saleDate)} · Served by{" "}
              {receipt.attendantName}
            </Text>
          </View>

          {/* 4-cell KPI strip */}
          <View style={[styles.kpiStrip, { backgroundColor: colors.border }]}>
            <View style={styles.kpiRow}>
              <View
                style={[
                  styles.kpiCell,
                  { backgroundColor: colors.card, padding: spacing.md + 2 },
                ]}
              >
                <Text
                  style={[typography.caption, { color: colors.mutedForeground }]}
                >
                  Total
                </Text>
                <Text
                  style={[
                    typography.titleSm,
                    typography.tabular,
                    {
                      color: colors.foreground,
                      fontFamily: fontFamilies.bold,
                      marginTop: 4,
                    },
                  ]}
                >
                  {formatCurrency(receipt.totalAmount, receipt.currency)}
                </Text>
              </View>

              <View
                style={[
                  styles.kpiCell,
                  { backgroundColor: colors.card, padding: spacing.md + 2 },
                ]}
              >
                <Text
                  style={[typography.caption, { color: colors.mutedForeground }]}
                >
                  Items
                </Text>
                <Text
                  style={[
                    typography.titleSm,
                    typography.tabular,
                    { color: colors.foreground, marginTop: 4 },
                  ]}
                >
                  {formatNumber(totalUnits)} ({receipt.items.length} lines)
                </Text>
              </View>
            </View>

            <View style={styles.kpiRow}>
              <View
                style={[
                  styles.kpiCell,
                  { backgroundColor: colors.card, padding: spacing.md + 2 },
                ]}
              >
                <Text
                  style={[typography.caption, { color: colors.mutedForeground }]}
                >
                  Payment
                </Text>
                <Text
                  style={[
                    typography.subtitle,
                    { color: colors.foreground, marginTop: 4 },
                  ]}
                >
                  {capitalizeLabel(receipt.paymentMode)}
                </Text>
              </View>

              <View
                style={[
                  styles.kpiCell,
                  { backgroundColor: colors.card, padding: spacing.md + 2 },
                ]}
              >
                <Text
                  style={[typography.caption, { color: colors.mutedForeground }]}
                >
                  Amount paid
                </Text>
                <Text
                  style={[
                    typography.subtitle,
                    typography.tabular,
                    {
                      color: isRefunded
                        ? colors.warningText
                        : colors.foreground,
                      marginTop: 4,
                    },
                  ]}
                >
                  {formatCurrency(receipt.amountPaid, receipt.currency)}
                </Text>
              </View>
            </View>
          </View>
        </Card>

        {/* Quick Receipt Export Actions & Paper Format */}
        <View style={{ gap: spacing.sm }}>
          <View
            style={[
              styles.paperFormatRow,
              { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
            ]}
          >
            <Text
              style={[
                typography.micro,
                {
                  color: colors.mutedForeground,
                  fontFamily: fontFamilies.semibold,
                },
              ]}
            >
              PRINT FORMAT: {getReceiptPaperLayout(paperSize).label.toUpperCase()}
            </Text>
            <Badge
              label={
                printerConfig?.transport === "tcp" && paperSize !== "a4"
                  ? `ESC/POS LAN ${printerConfig.host || "TCP"}`
                  : printerConfig?.transport === "bluetooth" && paperSize !== "a4"
                    ? `ESC/POS BT ${printerConfig.bluetoothName || "Printer"}`
                    : "OS Print"
              }
              variant={
                printerConfig && printerConfig.transport !== "system" && paperSize !== "a4"
                  ? "secondary"
                  : "outline"
              }
            />
          </View>
          <SegmentedTabs<PaperSize>
            options={PAPER_OPTIONS}
            value={paperSize}
            onChange={handleChangePaperSize}
          />
          <View style={styles.actionRow}>
            <Button
              title="Share"
              variant="outline"
              size="default"
              loading={busyAction === "share"}
              disabled={busyAction !== null}
              leftIcon={<Share2 size={15} color={colors.foreground} />}
              style={{ flex: 1 }}
              onPress={() => void runExportAction("share")}
            />
            <Button
              title="Print"
              variant="outline"
              size="default"
              loading={busyAction === "print"}
              disabled={busyAction !== null}
              leftIcon={<Printer size={15} color={colors.foreground} />}
              style={{ flex: 1 }}
              onPress={() => void runExportAction("print")}
            />
            <Button
              title="PDF"
              variant="outline"
              size="default"
              loading={busyAction === "pdf"}
              disabled={busyAction !== null}
              leftIcon={<FileDown size={15} color={colors.foreground} />}
              style={{ flex: 1 }}
              onPress={() => void runExportAction("pdf")}
            />
          </View>
          {hardwareFallbackAvailable ? (
            <Button
              title="Fallback to OS Print / AirPrint"
              variant="secondary"
              size="sm"
              leftIcon={<Printer size={14} color={colors.foreground} />}
              onPress={() => void runExportAction("os_print")}
            />
          ) : null}
        </View>

        {/* Thermal-style Store Receipt & Itemized Breakdown */}
        <Card>
          <CardHeader bordered>
            <View style={styles.storeHeader}>
              <Text style={[typography.subtitle, { color: colors.foreground }]}>
                {receipt.storeName}
              </Text>
              <Text
                style={[typography.caption, { color: colors.mutedForeground }]}
              >
                {receipt.storeAddress}
                {receipt.storePhone ? ` · ${receipt.storePhone}` : ""}
              </Text>
              {receipt.storeEmail ? (
                <Text
                  style={[typography.caption, { color: colors.mutedForeground }]}
                >
                  {receipt.storeEmail}
                </Text>
              ) : null}
              {isRefunded ? (
                <View
                  style={[
                    styles.refundStamp,
                    {
                      backgroundColor: colors.warningTint,
                      borderColor: colors.warningBorder,
                      borderRadius: radii.md,
                    },
                  ]}
                >
                  <Text
                    style={[
                      typography.micro,
                      {
                        color: colors.warningText,
                        fontFamily: fontFamilies.bold,
                      },
                    ]}
                  >
                    REFUNDED TRANSACTION
                  </Text>
                </View>
              ) : null}
            </View>
          </CardHeader>

          <CardContent style={{ paddingTop: spacing.md, paddingBottom: 0 }}>
            <View
              style={[styles.tableHead, { borderBottomColor: colors.border }]}
            >
              <Text
                style={[
                  typography.micro,
                  { color: colors.mutedForeground, flex: 2.2 },
                ]}
              >
                ITEM
              </Text>
              <Text
                style={[
                  typography.micro,
                  {
                    color: colors.mutedForeground,
                    width: 38,
                    textAlign: "center",
                  },
                ]}
              >
                QTY
              </Text>
              <Text
                style={[
                  typography.micro,
                  { color: colors.mutedForeground, flex: 1, textAlign: "right" },
                ]}
              >
                PRICE
              </Text>
              <Text
                style={[
                  typography.micro,
                  {
                    color: colors.mutedForeground,
                    flex: 1.1,
                    textAlign: "right",
                  },
                ]}
              >
                TOTAL
              </Text>
            </View>

            {receipt.items.map((item, idx) => (
              <View
                key={item.id}
                style={[
                  styles.itemRow,
                  {
                    borderBottomWidth:
                      idx < receipt.items.length - 1
                        ? StyleSheet.hairlineWidth
                        : 0,
                    borderBottomColor: colors.border,
                    paddingVertical: spacing.md,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.bodyMedium,
                    { color: colors.foreground, flex: 2.2, paddingRight: 8 },
                  ]}
                >
                  {item.productName}
                </Text>
                <Text
                  style={[
                    typography.body,
                    typography.tabular,
                    {
                      color: colors.foreground,
                      width: 38,
                      textAlign: "center",
                    },
                  ]}
                >
                  {item.quantity}
                </Text>
                <Text
                  style={[
                    typography.body,
                    typography.tabular,
                    {
                      color: colors.mutedForeground,
                      flex: 1,
                      textAlign: "right",
                    },
                  ]}
                >
                  {item.unitPrice.toFixed(2)}
                </Text>
                <Text
                  style={[
                    typography.bodySemibold,
                    typography.tabular,
                    { color: colors.foreground, flex: 1.1, textAlign: "right" },
                  ]}
                >
                  {item.subtotal.toFixed(2)}
                </Text>
              </View>
            ))}
          </CardContent>

          <CardFooter style={{ gap: spacing.xs + 2 }}>
            <View style={styles.totalRow}>
              <Text
                style={[typography.body, { color: colors.mutedForeground }]}
              >
                Subtotal
              </Text>
              <Text
                style={[
                  typography.bodyMedium,
                  typography.tabular,
                  { color: colors.foreground },
                ]}
              >
                {formatCurrency(receipt.subtotal, receipt.currency)}
              </Text>
            </View>

            {receipt.discountAmount > 0 ? (
              <View style={styles.totalRow}>
                <Text
                  style={[typography.body, { color: colors.mutedForeground }]}
                >
                  Discount
                </Text>
                <Text
                  style={[
                    typography.bodyMedium,
                    typography.tabular,
                    { color: colors.successText },
                  ]}
                >
                  -{formatCurrency(receipt.discountAmount, receipt.currency)}
                </Text>
              </View>
            ) : null}

            {receipt.taxAmount > 0 ? (
              <View style={styles.totalRow}>
                <Text
                  style={[typography.body, { color: colors.mutedForeground }]}
                >
                  Tax ({(receipt.taxRate * 100).toFixed(1)}%)
                </Text>
                <Text
                  style={[
                    typography.bodyMedium,
                    typography.tabular,
                    { color: colors.foreground },
                  ]}
                >
                  {formatCurrency(receipt.taxAmount, receipt.currency)}
                </Text>
              </View>
            ) : null}

            <View
              style={[
                styles.totalRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border,
                  paddingTop: spacing.sm,
                  marginTop: spacing.xs,
                },
              ]}
            >
              <Text style={[typography.subtitle, { color: colors.foreground }]}>
                Total
              </Text>
              <Text
                style={[
                  typography.titleSm,
                  typography.tabular,
                  { color: colors.foreground, fontFamily: fontFamilies.bold },
                ]}
              >
                {formatCurrency(receipt.totalAmount, receipt.currency)}
              </Text>
            </View>
          </CardFooter>
        </Card>

        {receipt.notes ? (
          <View
            style={[
              styles.noteBox,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                borderRadius: radii.xl,
                padding: spacing.md,
              },
            ]}
          >
            <Text style={[typography.micro, { color: colors.mutedForeground }]}>
              TRANSACTION NOTES
            </Text>
            <Text
              style={[
                typography.caption,
                { color: colors.foreground, marginTop: 4 },
              ]}
            >
              {receipt.notes}
            </Text>
          </View>
        ) : null}

        {/* Refund Sale Section */}
        {!isRefunded && canRefund ? (
          <Card>
            <CardContent
              style={{
                paddingTop: spacing.base,
                gap: spacing.sm,
              }}
            >
              <View style={styles.refundCardHead}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text
                    style={[
                      typography.bodySemibold,
                      { color: colors.foreground },
                    ]}
                  >
                    Need to reverse this sale?
                  </Text>
                  <Text
                    style={[
                      typography.caption,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    Refunding marks the receipt as refunded and can restore{" "}
                    {totalUnits} {totalUnits === 1 ? "unit" : "units"} back to
                    stock.
                  </Text>
                </View>
              </View>
              <Button
                title="Process Refund"
                variant="destructive"
                leftIcon={<RotateCcw size={15} color={colors.destructiveForeground} />}
                onPress={() => {
                  setRefundError(null);
                  setRestockItems(true);
                  setRefundModalOpen(true);
                }}
              />
            </CardContent>
          </Card>
        ) : null}
      </ScrollView>

      {/* Refund Confirmation Modal */}
      <Modal
        visible={refundModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!refunding) setRefundModalOpen(false);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                borderRadius: radii["2xl"],
                padding: spacing.base,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[typography.titleXsm, { color: colors.foreground }]}>
                Refund {receipt.receiptNo}
              </Text>
              <Pressable accessibilityRole="button"
                onPress={() => !refunding && setRefundModalOpen(false)}
                hitSlop={14}
                accessibilityLabel="Close refund dialog"
              >
                <X size={20} color={colors.mutedForeground} />
              </Pressable>
            </View>

            <Text
              style={[
                typography.body,
                { color: colors.mutedForeground, marginTop: 4 },
              ]}
            >
              Total value:{" "}
              <Text
                style={[
                  typography.bodySemibold,
                  typography.tabular,
                  { color: colors.foreground },
                ]}
              >
                {formatCurrency(receipt.totalAmount, receipt.currency)}
              </Text>
            </Text>

            <View style={{ marginTop: spacing.md, gap: spacing.xs }}>
              <Text
                style={[
                  typography.caption,
                  { color: colors.foreground, fontFamily: fontFamilies.semibold },
                ]}
              >
                Refund reason
              </Text>
              <View style={styles.reasonChips}>
                {REFUND_REASONS.map((reason) => {
                  const selected = refundReason === reason;
                  return (
                    <Pressable accessibilityRole="button" accessibilityState={{ selected: selected }}
                      key={reason}
                      onPress={() =>
                        setRefundReason(selected ? "" : reason)
                      }
                      style={[
                        styles.reasonChip,
                        {
                          backgroundColor: selected
                            ? colors.primaryTint
                            : colors.cardMuted,
                          borderColor: selected
                            ? colors.primary
                            : colors.border,
                          borderRadius: radii.lg,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: selected
                              ? colors.primaryText
                              : colors.foreground,
                          },
                        ]}
                      >
                        {reason}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Input
                value={refundReason}
                onChangeText={setRefundReason}
                placeholder="Or enter a custom reason..."
              />
            </View>

            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: restockItems }}
              onPress={() => setRestockItems((v) => !v)}
              style={[
                styles.restockToggle,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.cardMuted,
                  borderRadius: radii.xl,
                  marginTop: spacing.md,
                  padding: spacing.md,
                },
              ]}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    borderColor: restockItems ? colors.primary : colors.border,
                    backgroundColor: restockItems
                      ? colors.primary
                      : "transparent",
                    borderRadius: radii.sm,
                  },
                ]}
              >
                {restockItems ? (
                  <Check size={12} color={colors.primaryForeground} />
                ) : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    typography.bodyMedium,
                    { color: colors.foreground },
                  ]}
                >
                  Restock returned items
                </Text>
                <Text
                  style={[typography.caption, { color: colors.mutedForeground }]}
                >
                  Add {totalUnits} {totalUnits === 1 ? "unit" : "units"} back
                  into product inventory
                </Text>
              </View>
            </Pressable>

            {refundError ? (
              <View style={{ marginTop: spacing.md }}>
                <InlineErrorBanner
                  message={refundError.userMessage}
                  category={refundError.category}
                  onRetry={
                    refundError.retryable
                      ? () => void handleConfirmRefund()
                      : undefined
                  }
                  retrying={refunding}
                  onSignIn={
                    refundError.requiresSignIn
                      ? () => {
                          setRefundModalOpen(false);
                          router.replace("/sign-in");
                        }
                      : undefined
                  }
                  onDismiss={() => setRefundError(null)}
                />
              </View>
            ) : null}

            <View style={[styles.modalActions, { marginTop: spacing.base }]}>
              <Button
                title="Cancel"
                variant="outline"
                style={{ flex: 1 }}
                disabled={refunding}
                onPress={() => setRefundModalOpen(false)}
              />
              <Button
                title={refunding ? "Refunding..." : "Confirm Refund"}
                variant="destructive"
                style={{ flex: 1.2 }}
                loading={refunding}
                disabled={refundReason.trim() === ""}
                onPress={() => void handleConfirmRefund()}
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  notFoundWrap: {
    flex: 1,
    justifyContent: "center",
  },
  feedbackBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
  },
  headerTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  kpiStrip: {
    gap: 1,
  },
  kpiRow: {
    flexDirection: "row",
    gap: 1,
  },
  kpiCell: {
    flex: 1,
  },
  paperFormatRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  actionRow: {
    flexDirection: "row",
    gap: 10,
  },
  storeHeader: {
    alignItems: "center",
    gap: 2,
  },
  refundStamp: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginTop: 8,
  },
  tableHead: {
    flexDirection: "row",
    alignItems: "center",
    paddingBottom: 8,
    borderBottomWidth: 1,
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  totalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  noteBox: {
    borderWidth: 1,
  },
  refundCardHead: {
    flexDirection: "row",
    alignItems: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(2, 6, 23, 0.60)",
    justifyContent: "center",
    padding: 20,
  },
  modalSheet: {
    borderWidth: 1,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  reasonChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 4,
  },
  reasonChip: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  restockToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  modalActions: {
    flexDirection: "row",
    gap: 10,
  },
});

export { ErrorBoundary } from "@/components/ErrorBoundary";
