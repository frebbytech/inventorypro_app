import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  History,
  Keyboard,
  Layers,
  Minus,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react-native";
import { useApiClient } from "@/api/ApiProvider";
import { useAuth } from "@/api/AuthProvider";
import {
  getStoredHidScannerEnabled,
  setStoredHidScannerEnabled,
} from "@/api/tokenStorage";
import { DemoBanner } from "@/components/DemoBanner";
import { EmptyState } from "@/components/EmptyState";
import { HidScannerBanner } from "@/components/HidScannerBanner";
import { InlineErrorBanner } from "@/components/InlineErrorBanner";
import { LoadingState } from "@/components/LoadingState";
import { LowStockToast } from "@/components/LowStockToast";
import { ProductCard } from "@/components/ProductCard";
import { Button, Card, Input, SegmentedTabs, useToast } from "@/components/ui";
import { useHidBarcodeScanner } from "@/hooks/useHidBarcodeScanner";
import { getContrastingForeground, useTheme } from "@/theme";
import {
  LOW_STOCK_THRESHOLD,
  type ProductItem,
  type StockStatusFilter,
} from "@/types/domain";
import {
  normalizeError,
  type NormalizedAppError,
} from "@/utils/errorHandler";
import { hapticError, hapticLight, hapticSuccess } from "@/utils/haptics";

const THRESHOLD_PRESETS = [3, 5, 10, 15, 25] as const;

function normalizeCategoryNames(rawCategories: unknown): string[] {
  if (!Array.isArray(rawCategories)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of rawCategories) {
    const clean = String(item ?? "").trim();
    const lower = clean.toLowerCase();
    if (!clean || lower === "all" || lower === "all categories" || seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    result.push(clean);
  }
  return result;
}

export default function InventoryScreen() {
  const params = useLocalSearchParams<{ stock?: string }>();
  const { theme } = useTheme();
  const api = useApiClient();
  const { store, syncVersion, updateStockThreshold } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const { colors, spacing, radii, typography, fontFamilies } = theme;

  const storeThreshold = store?.stockAlertThreshold || LOW_STOCK_THRESHOLD;

  const [query, setQuery] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [stockStatus, setStockStatus] = useState<StockStatusFilter>(
    params.stock === "low_stock" ||
      params.stock === "out_of_stock" ||
      params.stock === "in_stock"
      ? params.stock
      : "all",
  );

  // Configurable low-stock threshold (persisted to SQLite settings)
  const [threshold, setThreshold] = useState<number>(storeThreshold);
  const [thresholdInput, setThresholdInput] = useState<string>(
    String(storeThreshold),
  );
  const [showThresholdConfig, setShowThresholdConfig] = useState(false);
  const [thresholdError, setThresholdError] = useState<string | null>(null);
  const [savingThreshold, setSavingThreshold] = useState(false);

  // Low-stock toast state
  const [toastVisible, setToastVisible] = useState(false);
  const toastDismissedManuallyRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [catalogForCounts, setCatalogForCounts] = useState<ProductItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<NormalizedAppError | null>(null);
  const [hidScannerEnabled, setHidScannerEnabled] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);

  useEffect(() => {
    void getStoredHidScannerEnabled().then(setHidScannerEnabled);
  }, []);

  // Sync local threshold if store profile refreshes
  useEffect(() => {
    setThreshold(storeThreshold);
    setThresholdInput(String(storeThreshold));
  }, [storeThreshold]);

  useEffect(() => {
    if (
      params.stock === "low_stock" ||
      params.stock === "out_of_stock" ||
      params.stock === "in_stock" ||
      params.stock === "all"
    ) {
      setStockStatus(params.stock);
    }
  }, [params.stock]);

  const loadCategories = useCallback(async () => {
    try {
      const next = await api.getCategories();
      setCategories(normalizeCategoryNames(next));
    } catch {
      // Keep existing category filters; "All Categories" button stays visible
    }
  }, [api]);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  const showLowStockToast = useCallback((force = false) => {
    if (toastDismissedManuallyRef.current && !force) {
      return;
    }
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToastVisible(true);
    toastTimerRef.current = setTimeout(() => {
      setToastVisible(false);
    }, 7000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const loadProducts = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);

      try {
        const [filtered, allForQuery] = await Promise.all([
          api.getProducts({
            query,
            category: selectedCategory,
            stockStatus,
            threshold,
          }),
          stockStatus === "all"
            ? Promise.resolve(null)
            : api.getProducts({
                query,
                category: selectedCategory,
                threshold,
              }),
        ]);
        setProducts(filtered);
        setCatalogForCounts(allForQuery ?? filtered);
      } catch (err) {
        setLoadError(
          normalizeError(err, {
            fallback: "Could not load your product catalog. Please try again.",
            context: "inventory.loadProducts",
          }),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [api, query, selectedCategory, stockStatus, threshold],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadProducts();
    }, 100);
    return () => clearTimeout(timer);
  }, [loadProducts]);

  const loadProductsRef = useRef(loadProducts);
  loadProductsRef.current = loadProducts;

  useFocusEffect(
    useCallback(() => {
      void loadCategories();
      void loadProducts(products.length > 0);
    }, [loadCategories, loadProducts, products.length]),
  );

  useEffect(() => {
    if (syncVersion > 0) {
      void loadCategories();
      void loadProductsRef.current(true);
    }
  }, [syncVersion, loadCategories]);

  const counts = useMemo(() => {
    let low = 0;
    let out = 0;
    let inStock = 0;
    for (const item of catalogForCounts) {
      if (item.stockQuantity <= 0) {
        out += 1;
      } else if (item.stockQuantity < threshold) {
        low += 1;
      } else {
        inStock += 1;
      }
    }
    return {
      all: catalogForCounts.length,
      inStock,
      low,
      out,
      flagged: low + out,
    };
  }, [catalogForCounts, threshold]);

  // Show the Low Stock toast automatically when items are below the configured threshold
  useEffect(() => {
    if (!loading && counts.flagged > 0 && stockStatus === "all") {
      showLowStockToast(false);
    } else if (counts.flagged === 0) {
      setToastVisible(false);
    }
  }, [loading, counts.flagged, stockStatus, showLowStockToast]);

  const stockFilterOptions = useMemo<
    { value: StockStatusFilter; label: string }[]
  >(
    () => [
      { value: "all", label: "All" },
      { value: "in_stock", label: "In Stock" },
      { value: "low_stock", label: `Low (${counts.low})` },
      { value: "out_of_stock", label: `Out (${counts.out})` },
    ],
    [counts.low, counts.out],
  );

  const applyNewThreshold = async (nextValue: number) => {
    const clean = Math.trunc(nextValue);
    if (!Number.isFinite(clean) || clean < 1 || clean > 9999) {
      setThresholdError("Enter a whole number between 1 and 9,999.");
      return;
    }

    setThresholdError(null);
    setThreshold(clean);
    setThresholdInput(String(clean));
    toastDismissedManuallyRef.current = false;

    setSavingThreshold(true);
    try {
      await updateStockThreshold(clean);
      showLowStockToast(true);
      toast.success(
        "Threshold updated",
        `Low-stock alerts now trigger below ${clean} units.`,
      );
    } catch (err) {
      const normalized = normalizeError(err, {
        fallback: "Could not save threshold setting. Please try again.",
        context: "inventory.updateThreshold",
      });
      setThresholdError(normalized.userMessage);
      toast.error(
        "Threshold update failed",
        normalized.userMessage,
        undefined,
        normalized.requiresSignIn
          ? { label: "Sign In", onPress: () => router.push("/sign-in") }
          : normalized.retryable
            ? { label: "Retry", onPress: () => void applyNewThreshold(clean) }
            : undefined,
      );
    } finally {
      setSavingThreshold(false);
    }
  };

  const handleApplyInputThreshold = () => {
    const parsed = Number.parseInt(thresholdInput.trim(), 10);
    if (Number.isNaN(parsed)) {
      setThresholdError("Enter a valid numeric threshold.");
      return;
    }
    void applyNewThreshold(parsed);
  };

  const handleJumpToLowStock = () => {
    if (counts.low > 0) {
      setStockStatus("low_stock");
    } else if (counts.out > 0) {
      setStockStatus("out_of_stock");
    } else {
      setStockStatus("low_stock");
    }
    setToastVisible(false);
  };

  const resetFilters = () => {
    setQuery("");
    setSelectedCategory("All");
    setStockStatus("all");
  };

  const handleHidInventoryScan = useCallback(
    async (rawBarcode: string) => {
      const code = rawBarcode.trim();
      if (!code) return;
      const lower = code.toLowerCase();
      let matched =
        products.find((p) => p.barcode.trim().toLowerCase() === lower) ??
        catalogForCounts.find((p) => p.barcode.trim().toLowerCase() === lower) ??
        null;
      if (!matched) {
        matched = await api.lookupProductByBarcode(code).catch(() => null);
      }

      if (matched) {
        void hapticSuccess();
        toast.success("Product matched", `Opening ${matched.name}`);
        router.push({
          pathname: "/product/[id]",
          params: { id: matched.id },
        });
        return;
      }

      void hapticError();
      setQuery(code);
      toast.warning(
        "Barcode not found",
        `Filtered inventory for "${code}". Tap Add to register this SKU.`,
      );
    },
    [products, catalogForCounts, api, toast, router],
  );

  const hidScanner = useHidBarcodeScanner({
    enabled: hidScannerEnabled,
    suspended: searchFocused || showThresholdConfig,
    onScan: (code) => {
      void handleHidInventoryScan(code);
    },
  });

  const handleToggleHidScanner = () => {
    const next = !hidScannerEnabled;
    void hapticLight();
    setHidScannerEnabled(next);
    void setStoredHidScannerEnabled(next);
    if (next) {
      toast.info(
        "HID Scanner Mode On",
        "Scan any item with a Bluetooth or USB-C barcode gun to open it.",
      );
    }
  };

  const allCategoriesActive = selectedCategory === "All";

  return (
    <SafeAreaView
      edges={["top"]}
      style={[styles.safe, { backgroundColor: colors.background }]}
    >
      <DemoBanner
        title="Inventory"
        subtitle={`${products.length} matching ${products.length === 1 ? "product" : "products"} · Alert < ${threshold} units`}
      />

      {/* Search, Threshold & Filter Controls */}
      <View
        style={[
          styles.controls,
          {
            backgroundColor: colors.background,
            paddingHorizontal: spacing.base,
            paddingTop: spacing.md,
            paddingBottom: spacing.sm,
            gap: spacing.sm + 2,
          },
        ]}
      >
        <View style={styles.searchActionRow}>
          <View style={{ flex: 1 }}>
            <Input
              value={query}
              onChangeText={setQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder="Search name, category, or barcode..."
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              leftIcon={<Search size={18} color={colors.mutedForeground} />}
              rightSlot={
                query.length > 0 ? (
                  <Pressable accessibilityRole="button"
                    onPress={() => setQuery("")}
                    hitSlop={14}
                    accessibilityLabel="Clear search"
                  >
                    <X size={16} color={colors.mutedForeground} />
                  </Pressable>
                ) : null
              }
            />
          </View>
          <Button
            variant={hidScannerEnabled ? "default" : "outline"}
            size="icon"
            style={{ height: 44, width: 44 }}
            accessibilityLabel="Toggle Bluetooth or USB HID barcode scanner mode"
            leftIcon={
              <Keyboard
                size={18}
                color={
                  hidScannerEnabled ? colors.primaryForeground : colors.foreground
                }
              />
            }
            onPress={handleToggleHidScanner}
          />
          <Button
            title="Add"
            leftIcon={<Plus size={16} color={colors.primaryForeground} />}
            onPress={() => router.push("/product/new")}
          />
          {/* <Button
            variant="outline"
            size="icon"
            style={{ height: 44, width: 44 }}
            accessibilityLabel="Import products from Excel or CSV"
            leftIcon={<FileSpreadsheet size={18} color={colors.foreground} />}
            onPress={() =>
              router.push({
                pathname: "/product/new",
                params: { mode: "import" },
              })
            }
          /> */}
        </View>

        <HidScannerBanner
          scanner={hidScanner}
          enabled={hidScannerEnabled}
          suspended={searchFocused || showThresholdConfig}
          contextHint="Scan any SKU to inspect stock or restock immediately"
        />

        <SegmentedTabs
          options={stockFilterOptions}
          value={stockStatus}
          onChange={setStockStatus}
        />

        <View style={styles.catalogToolsRow}>
          <Button
            title="Categories"
            variant="outline"
            size="sm"
            style={{ flex: 1 }}
            leftIcon={<Layers size={14} color={colors.foreground} />}
            onPress={() => router.push("/categories")}
          />
          <Button
            title="Restock History"
            variant="outline"
            size="sm"
            style={{ flex: 1 }}
            leftIcon={<History size={14} color={colors.foreground} />}
            onPress={() => router.push("/restocks")}
          />
        </View>

        {/* Low-Stock Status & Configurable Threshold Bar */}
        <View
          style={[
            styles.thresholdBar,
            {
              backgroundColor: colors.card,
              borderColor:
                counts.flagged > 0 ? colors.warningBorder : colors.border,
              borderRadius: radii.xl,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.xs + 3,
            },
          ]}
        >
          <Pressable accessibilityRole="button"
            onPress={() => {
              if (counts.flagged > 0) {
                if (stockStatus === "low_stock" || stockStatus === "out_of_stock") {
                  setStockStatus("all");
                } else {
                  handleJumpToLowStock();
                }
              } else {
                setShowThresholdConfig((v) => !v);
              }
            }}
            style={styles.thresholdSummaryPress}
          >
            <AlertTriangle
              size={15}
              color={counts.flagged > 0 ? colors.warningText : colors.successText}
            />
            <Text
              numberOfLines={1}
              style={[
                typography.caption,
                typography.tabular,
                { color: colors.foreground, flex: 1 },
              ]}
            >
              {counts.flagged > 0
                ? `${counts.flagged} below ${threshold} units (${counts.low} low · ${counts.out} out)`
                : `All items stocked ≥ ${threshold} units`}
            </Text>
          </Pressable>

          {counts.flagged > 0 ? (
            <Pressable accessibilityRole="button"
              onPress={() => {
                if (
                  stockStatus === "low_stock" ||
                  stockStatus === "out_of_stock"
                ) {
                  setStockStatus("all");
                } else {
                  handleJumpToLowStock();
                }
              }}
              style={({ pressed }) => [
                styles.quickFilterPill,
                {
                  backgroundColor:
                    stockStatus === "low_stock" ||
                    stockStatus === "out_of_stock"
                      ? colors.warning
                      : colors.warningTint,
                  borderColor: colors.warningBorder,
                  borderRadius: radii.md,
                  paddingHorizontal: spacing.sm,
                  paddingVertical: spacing.xxs + 2,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text
                style={[
                  typography.micro,
                  {
                    color:
                      stockStatus === "low_stock" ||
                      stockStatus === "out_of_stock"
                        ? getContrastingForeground(colors.warning)
                        : colors.warningText,
                  },
                ]}
              >
                {stockStatus === "low_stock" || stockStatus === "out_of_stock"
                  ? "Show All"
                  : counts.low > 0
                    ? "Low Stock"
                    : "Out of Stock"}
              </Text>
            </Pressable>
          ) : null}

          <Pressable accessibilityRole="button" accessibilityState={{ selected: Boolean(showThresholdConfig) }}
            onPress={() => setShowThresholdConfig((v) => !v)}
            accessibilityLabel="Configure low stock threshold"
            style={({ pressed }) => [
              styles.configToggleBtn,
              {
                backgroundColor: showThresholdConfig
                  ? colors.primaryTint
                  : colors.muted,
                borderColor: showThresholdConfig
                  ? colors.primary
                  : colors.border,
                borderRadius: radii.md,
                paddingHorizontal: spacing.sm,
                paddingVertical: spacing.xxs + 2,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <SlidersHorizontal
              size={12}
              color={
                showThresholdConfig ? colors.primaryText : colors.mutedForeground
              }
            />
            <Text
              style={[
                typography.micro,
                typography.tabular,
                {
                  color: showThresholdConfig
                    ? colors.primaryText
                    : colors.foreground,
                },
              ]}
            >
              &lt; {threshold}
            </Text>
          </Pressable>
        </View>

        {/* Expandable Configurable Threshold Card */}
        {showThresholdConfig ? (
          <Card>
            <View style={{ padding: spacing.md, gap: spacing.sm + 2 }}>
              <View style={styles.configHeader}>
                <View style={{ flex: 1 }}>
                  <Text
                    style={[
                      typography.bodySemibold,
                      { color: colors.foreground },
                    ]}
                  >
                    Configurable Low-Stock Threshold
                  </Text>
                  <Text
                    style={[
                      typography.caption,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    Highlights and filters items with stock below this count
                  </Text>
                </View>
                <Pressable accessibilityRole="button"
                  onPress={() => setShowThresholdConfig(false)}
                  hitSlop={14}
                  accessibilityLabel="Close threshold settings"
                >
                  <X size={16} color={colors.mutedForeground} />
                </Pressable>
              </View>

              <View style={styles.stepperRow}>
                <Button
                  variant="outline"
                  size="icon"
                  disabled={savingThreshold || threshold <= 1}
                  accessibilityLabel="Decrease threshold"
                  leftIcon={<Minus size={16} color={colors.foreground} />}
                  onPress={() => void applyNewThreshold(Math.max(1, threshold - 1))}
                />

                <View style={{ flex: 1 }}>
                  <Input
                    value={thresholdInput}
                    onChangeText={(txt) => {
                      setThresholdInput(txt.replace(/[^0-9]/g, ""));
                      setThresholdError(null);
                    }}
                    keyboardType="number-pad"
                    returnKeyType="done"
                    onSubmitEditing={handleApplyInputThreshold}
                    placeholder="5"
                    style={[typography.tabular, { textAlign: "center" }]}
                  />
                </View>

                <Button
                  variant="outline"
                  size="icon"
                  disabled={savingThreshold}
                  accessibilityLabel="Increase threshold"
                  leftIcon={<Plus size={16} color={colors.foreground} />}
                  onPress={() => void applyNewThreshold(threshold + 1)}
                />

                <Button
                  title="Apply"
                  size="sm"
                  loading={savingThreshold}
                  leftIcon={<Check size={14} color={colors.primaryForeground} />}
                  onPress={handleApplyInputThreshold}
                />
              </View>

              <View style={styles.presetRow}>
                {THRESHOLD_PRESETS.map((preset) => {
                  const active = threshold === preset;
                  return (
                    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }}
                      key={preset}
                      onPress={() => void applyNewThreshold(preset)}
                      style={({ pressed }) => [
                        styles.presetChip,
                        {
                          borderRadius: radii.full,
                          borderColor: active ? colors.primary : colors.border,
                          backgroundColor: active
                            ? colors.primaryTint
                            : colors.muted,
                          paddingHorizontal: spacing.md,
                          paddingVertical: spacing.xs + 1,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          typography.caption,
                          typography.tabular,
                          {
                            fontFamily: active
                              ? fontFamilies.semibold
                              : fontFamilies.medium,
                            color: active
                              ? colors.primaryText
                              : colors.mutedForeground,
                          },
                        ]}
                      >
                        &lt; {preset}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {thresholdError ? (
                <Text
                  style={[typography.caption, { color: colors.dangerText }]}
                >
                  {thresholdError}
                </Text>
              ) : null}
            </View>
          </Card>
        ) : null}

        {/* Category Filter Bar with Always-Visible "All Categories" Button */}
        <View style={[styles.categoryFilterBar, { gap: spacing.sm }]}>
          <Pressable
            onPress={() => setSelectedCategory("All")}
            accessibilityRole="button"
            accessibilityLabel="Show all categories"
            accessibilityState={{ selected: allCategoriesActive }}
            style={({ pressed }) => [
              styles.catChip,
              {
                borderRadius: radii.full,
                borderColor: allCategoriesActive ? colors.primary : colors.border,
                backgroundColor: allCategoriesActive
                  ? colors.primaryTint
                  : colors.card,
                paddingHorizontal: spacing.md,
                paddingVertical: spacing.xs + 2,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text
              style={[
                typography.caption,
                {
                  fontFamily: allCategoriesActive
                    ? fontFamilies.semibold
                    : fontFamilies.medium,
                  color: allCategoriesActive
                    ? colors.primaryText
                    : colors.mutedForeground,
                },
              ]}
            >
              All Categories
            </Text>
          </Pressable>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ flex: 1 }}
            contentContainerStyle={{ gap: spacing.sm, paddingRight: spacing.xs }}
          >
            {categories.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <Pressable
                  key={cat}
                  onPress={() => setSelectedCategory(cat)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.catChip,
                    {
                      borderRadius: radii.full,
                      borderColor: active ? colors.primary : colors.border,
                      backgroundColor: active ? colors.primaryTint : colors.card,
                      paddingHorizontal: spacing.md,
                      paddingVertical: spacing.xs + 2,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      typography.caption,
                      {
                        fontFamily: active
                          ? fontFamilies.semibold
                          : fontFamilies.medium,
                        color: active ? colors.primaryText : colors.mutedForeground,
                      },
                    ]}
                  >
                    {cat}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {loadError ? (
          <InlineErrorBanner
            message={loadError.userMessage}
            category={loadError.category}
            onRetry={() => void loadProducts(products.length > 0)}
            retrying={loading || refreshing}
            onSignIn={
              loadError.requiresSignIn
                ? () => router.replace("/sign-in")
                : undefined
            }
            onDismiss={() => setLoadError(null)}
          />
        ) : null}
      </View>

      {loading && products.length === 0 ? (
        <LoadingState message="Loading product catalog..." />
      ) : (
        <FlatList
          data={products}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{
            padding: spacing.base,
            paddingTop: spacing.xs,
            gap: spacing.md,
            paddingBottom: toastVisible ? 92 : spacing["2xl"],
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                toastDismissedManuallyRef.current = false;
                void loadCategories();
                void loadProducts(true);
              }}
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
          renderItem={({ item }) => (
            <ProductCard
              product={item}
              alertThreshold={threshold}
              onPress={() =>
                router.push({
                  pathname: "/product/[id]",
                  params: { id: item.id },
                })
              }
            />
          )}
          ListEmptyComponent={
            <EmptyState
              icon={<Package size={36} color={colors.mutedForeground} />}
              title="No products found"
              description={
                stockStatus === "low_stock"
                  ? `No products currently have between 1 and ${threshold - 1} units in stock.`
                  : "No products match your search query or stock filter. Adjust filters or threshold to see more items."
              }
              action={
                <Button
                  title="Reset filters"
                  variant="outline"
                  size="sm"
                  onPress={resetFilters}
                />
              }
            />
          }
        />
      )}

      <LowStockToast
        visible={toastVisible && counts.flagged > 0}
        lowCount={counts.low}
        outCount={counts.out}
        threshold={threshold}
        isFiltered={stockStatus === "low_stock" || stockStatus === "out_of_stock"}
        onFilterLowStock={handleJumpToLowStock}
        onDismiss={() => {
          toastDismissedManuallyRef.current = true;
          setToastVisible(false);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  controls: {
    width: "100%",
  },
  searchActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  thresholdBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
  },
  thresholdSummaryPress: {
    minHeight: 44,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
  },
  quickFilterPill: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
  },
  configToggleBtn: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
  },
  configHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  stepperRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  presetRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  presetChip: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
  },
  categoryFilterBar: {
    flexDirection: "row",
    alignItems: "center",
  },
  catChip: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
  },
  catalogToolsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});

export { ErrorBoundary } from "@/components/ErrorBoundary";
