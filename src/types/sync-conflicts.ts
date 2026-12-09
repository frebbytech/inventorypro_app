export type SyncConflictStatus = "open" | "applied" | "discarded";

export interface SyncConflictStockPreviewItem {
  productId: string;
  productName: string;
  requestedQty: number;
  currentStock: number;
  deficitQty: number;
  unitPrice: number;
  missingProduct: boolean;
}

export interface SyncConflictItem {
  id: string;
  tenantId: string;
  clientMutationId: string;
  reportedByUserId: string | null;
  reportedByName: string;
  entityType: string;
  operation: string;
  operationLabel: string;
  endpoint: string;
  method: string;
  payload: Record<string, unknown>;
  payloadJson: string;
  conflictReason: string;
  httpStatus: number;
  status: SyncConflictStatus;
  resolvedByUserId: string | null;
  resolvedByName: string | null;
  resolutionNote: string | null;
  resolvedSaleId: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  currency: string;
  estimatedTotal: number | null;
  customerName: string | null;
  paymentMode: string | null;
  stockPreview: SyncConflictStockPreviewItem[];
  totalDeficitUnits: number;
  canForceApply: boolean;
  forceApplyBlockedReason: string | null;
}

export interface ResolveSyncConflictResult {
  conflict: SyncConflictItem;
  alreadyResolvedByReplay: boolean;
  autoRestockedUnits: number;
  resolvedSaleId: string | null;
}
