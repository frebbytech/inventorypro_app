import React, { useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  AlertTriangle,
  BarChart3,
  Building2,
  ChevronRight,
  Clock,
  Cloud,
  FileSpreadsheet,
  History,
  Layers,
  LogOut,
  Mail,
  PackagePlus,
  Phone,
  RefreshCw,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  Smartphone,
  Truck,
  UserCog,
  Users,
} from "lucide-react-native";
import { useAuth } from "@/api/AuthProvider";
import { DemoBanner } from "@/components/DemoBanner";
import { SignOutConfirmDialog } from "@/components/SignOutConfirmDialog";
import { SyncTransitionModal } from "@/components/SyncTransitionModal";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  useToast,
} from "@/components/ui";
import { useTheme } from "@/theme";
import { getUserErrorMessage } from "@/utils/errorHandler";
import { formatDateTime } from "@/utils/formatters";

export default function AccountScreen() {
  const { theme } = useTheme();
  const {
    user,
    store,
    workspaceMode,
    tenant,
    syncStatus,
    pendingOutboxCount,
    conflictOutboxCount,
    lastSyncedAt,
    syncError,
    triggerSyncNow,
    discardSyncConflicts,
    switchBackToMobileOnly,
  } = useAuth();
  const router = useRouter();
  const toast = useToast();
  const { colors, spacing, typography, radii, fontFamilies } = theme;

  const [logoutOpen, setLogoutOpen] = useState(false);
  const [transitionOpen, setTransitionOpen] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);

  const fullName = user
    ? [user.firstname, user.lastname].filter(Boolean).join(" ").trim() ||
      user.username
    : "Guest User";

  const initials = user
    ? [user.firstname?.[0], user.lastname?.[0]]
        .filter(Boolean)
        .join("")
        .toUpperCase() ||
      user.username?.slice(0, 2).toUpperCase() ||
      "U"
    : "U";

  const roleLabel =
    user?.role === "admin" ? "Administrator" : "Team Member";

  const handleManualSync = async () => {
    setSyncingNow(true);
    try {
      await triggerSyncNow();
    } catch (err) {
      toast.error(
        "Sync failed",
        getUserErrorMessage(
          err,
          "Could not complete sync right now.",
          "AccountScreen.handleManualSync",
        ),
      );
    } finally {
      setSyncingNow(false);
    }
  };

  const handleShareWorkspaceCode = async () => {
    if (!tenant?.slug) return;
    try {
      await Share.share({
        message: `InventoryPro Workspace Code for ${tenant.name}: ${tenant.slug}`,
      });
    } catch {
      // ignore cancelled share sheet
    }
  };

  const handleConfirmSwitchToMobileOnly = () => {
    const warning =
      pendingOutboxCount > 0
        ? `You have ${pendingOutboxCount} change${pendingOutboxCount === 1 ? "" : "s"} waiting to upload. They will be uploaded first, and the switch only happens if that works.`
        : "Switch back to local Mobile-Only storage? You will sign out of the cloud workspace on this device.";

    Alert.alert("Switch to Mobile-Only Mode", warning, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Switch Mode",
        style: "destructive",
        onPress: () => {
          switchBackToMobileOnly().catch((err: unknown) => {
            toast.error(
              "Could not switch",
              getUserErrorMessage(
                err,
                "Your changes are not uploaded yet. Please try again.",
                "AccountScreen.switchBackToMobileOnly",
              ),
            );
          });
        },
      },
    ]);
  };

  const menuItems: ReadonlyArray<{
    title: string;
    description: string;
    route:
      | "/customers"
      | "/suppliers"
      | "/employees"
      | "/reports"
      | "/categories"
      | "/restocks"
      | "/audit-logs"
      | "/sales/summary"
      | "/security"
      | "/settings";
    icon: React.ReactNode;
  }> = [
    {
      title: "Customers",
      description: "Directory, contact profiles, and customer order history",
      route: "/customers",
      icon: <Users size={18} color={colors.primaryText} />,
    },
    {
      title: "Suppliers",
      description: "Distributors, stock deliveries, and balances due",
      route: "/suppliers",
      icon: <Truck size={18} color={colors.primaryText} />,
    },
    {
      title: "Team & Cashiers",
      description: "Staff accounts, roles, and sales performance by operator",
      route: "/employees",
      icon: <UserCog size={18} color={colors.primaryText} />,
    },
    {
      title: "Daily Reports",
      description: "End-of-day revenue, profit, cashier mix & printable PDF",
      route: "/reports",
      icon: <FileSpreadsheet size={18} color={colors.primaryText} />,
    },
    {
      title: "Product Categories",
      description: "Organize catalog categories and active visibility",
      route: "/categories",
      icon: <Layers size={18} color={colors.primaryText} />,
    },
    {
      title: "Restock History",
      description: "Track stock deliveries, manual counts, and adjustments",
      route: "/restocks",
      icon: <PackagePlus size={18} color={colors.primaryText} />,
    },
    {
      title: "Audit Logs",
      description: "Activity trail of sign-ins, sales, and inventory updates",
      route: "/audit-logs",
      icon: <History size={18} color={colors.primaryText} />,
    },
    {
      title: "Sales Summary",
      description: "Revenue, profit margin, payment mix, and top products",
      route: "/sales/summary",
      icon: <BarChart3 size={18} color={colors.primaryText} />,
    },
    {
      title: "Security & 2FA",
      description: "Profile, password, two-factor auth & device sessions",
      route: "/security",
      icon: <ShieldCheck size={18} color={colors.primaryText} />,
    },
    {
      title: "Settings",
      description: `${store?.storeName || "Business info"}, alerts, hours & theme`,
      route: "/settings",
      icon: <Settings size={18} color={colors.primaryText} />,
    },
  ];

  const syncStatusLabel =
    workspaceMode === "mobile_only"
      ? "Local SQLite Only"
      : syncStatus === "live"
        ? "Live Connected"
        : syncStatus === "syncing"
          ? "Syncing..."
          : syncStatus === "reconnecting"
            ? "Reconnecting..."
            : syncStatus === "conflict"
              ? "Conflict Detected"
              : "Offline";

  return (
    <SafeAreaView
      edges={["top"]}
      style={[styles.safe, { backgroundColor: colors.background }]}
    >
      <DemoBanner
        title="Account"
        subtitle={
          tenant
            ? `${tenant.name} · @${user?.username || "staff"}`
            : user
              ? `@${user.username}`
              : "Profile & workspace"
        }
      />

      <ScrollView
        contentContainerStyle={{
          padding: spacing.base,
          gap: spacing.base,
          paddingBottom: spacing["3xl"],
        }}
      >
        {/* Workspace & Live Sync Card */}
        <Card>
          <CardHeader bordered>
            <View style={styles.workspaceCardHeader}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {workspaceMode === "synced" ? (
                  <Cloud size={18} color={colors.primaryText} />
                ) : (
                  <Smartphone size={18} color={colors.primaryText} />
                )}
                <CardTitle>Workspace & Live Sync</CardTitle>
              </View>
              <Badge
                label={syncStatusLabel}
                variant={
                  workspaceMode === "mobile_only"
                    ? "outline"
                    : syncStatus === "conflict" || conflictOutboxCount > 0
                      ? "danger"
                      : syncStatus === "live"
                        ? "default"
                        : "outline"
                }
              />
            </View>
          </CardHeader>

          <CardContent style={{ paddingTop: spacing.md, gap: spacing.md }}>
            {workspaceMode === "mobile_only" ? (
              <>
                <Text style={[typography.body, { color: colors.mutedForeground }]}>
                  You are running in{" "}
                  <Text
                    style={{
                      color: colors.foreground,
                      fontFamily: fontFamilies.semibold,
                    }}
                  >
                    Mobile-Only Mode
                  </Text>
                  . All products, stock, and sales live on this device. Enable Live
                  Sync anytime to collaborate with the Web App or additional mobile
                  devices.
                </Text>
                <Button
                  title="Switch to Synced (Web + Mobile)"
                  size="default"
                  leftIcon={<Cloud size={16} color={colors.primaryForeground} />}
                  onPress={() => setTransitionOpen(true)}
                />
              </>
            ) : (
              <>
                <View style={styles.metaList}>
                  <View style={styles.metaRow}>
                    <Building2 size={15} color={colors.mutedForeground} />
                    <Text
                      style={[
                        typography.caption,
                        { color: colors.mutedForeground, width: 92 },
                      ]}
                    >
                      Workspace
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        typography.bodyMedium,
                        { color: colors.foreground, flex: 1 },
                      ]}
                    >
                      {tenant?.name || store?.storeName || "Cloud Store"}
                    </Text>
                  </View>

                  {tenant?.slug ? (
                    <View style={styles.metaRow}>
                      <Share2 size={15} color={colors.mutedForeground} />
                      <Text
                        style={[
                          typography.caption,
                          { color: colors.mutedForeground, width: 92 },
                        ]}
                      >
                        Store Code
                      </Text>
                      <Pressable accessibilityRole="button"
                        onPress={() => void handleShareWorkspaceCode()}
                        style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            typography.bodySemibold,
                            { color: colors.primaryText },
                          ]}
                        >
                          {tenant.slug}
                        </Text>
                        <Text
                          style={[
                            typography.micro,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          (Share)
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  <View style={styles.metaRow}>
                    <Clock size={15} color={colors.mutedForeground} />
                    <Text
                      style={[
                        typography.caption,
                        { color: colors.mutedForeground, width: 92 },
                      ]}
                    >
                      Last synced
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        typography.bodyMedium,
                        { color: colors.foreground, flex: 1 },
                      ]}
                    >
                      {lastSyncedAt ? formatDateTime(lastSyncedAt) : "Just now"}
                    </Text>
                  </View>
                </View>

                {pendingOutboxCount > 0 ? (
                  <Pressable
                    onPress={() => router.push("/sync-queue")}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.noticeBanner,
                      {
                        backgroundColor: colors.muted,
                        borderColor: colors.border,
                        borderRadius: radii.lg,
                        padding: spacing.sm,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <RefreshCw size={14} color={colors.primaryText} />
                    <Text
                      style={[
                        typography.caption,
                        { color: colors.foreground, flex: 1 },
                      ]}
                    >
                      {pendingOutboxCount} offline change
                      {pendingOutboxCount === 1 ? "" : "s"} queued to upload
                    </Text>
                    <ChevronRight size={15} color={colors.mutedForeground} />
                  </Pressable>
                ) : null}

                {conflictOutboxCount > 0 || syncError ? (
                  <Pressable
                    onPress={() => router.push("/sync-queue")}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.noticeBanner,
                      {
                        backgroundColor: colors.dangerTint,
                        borderColor: colors.dangerBorder,
                        borderRadius: radii.lg,
                        padding: spacing.sm,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <AlertTriangle size={14} color={colors.dangerText} />
                    <Text
                      style={[
                        typography.caption,
                        { color: colors.dangerText, flex: 1 },
                      ]}
                    >
                      {syncError
                        ? getUserErrorMessage(
                            syncError,
                            "Sync encountered an issue. Tap to view queue.",
                          )
                        : `${conflictOutboxCount} sync conflict(s) rejected by server stock rules.`}
                    </Text>
                    <ChevronRight size={15} color={colors.dangerText} />
                  </Pressable>
                ) : null}

                <View style={styles.syncActionsRow}>
                  <Button
                    title={syncingNow ? "Syncing..." : "Sync Now"}
                    variant="outline"
                    size="sm"
                    loading={syncingNow}
                    style={{ flex: 1 }}
                    leftIcon={<RefreshCw size={14} color={colors.foreground} />}
                    onPress={() => void handleManualSync()}
                  />
                  <Button
                    title={
                      pendingOutboxCount + conflictOutboxCount > 0
                        ? `Sync Queue (${pendingOutboxCount + conflictOutboxCount})`
                        : "Sync Queue"
                    }
                    variant={conflictOutboxCount > 0 ? "destructive" : "outline"}
                    size="sm"
                    style={{ flex: 1 }}
                    onPress={() => router.push("/sync-queue")}
                  />
                </View>

                <View style={styles.syncActionsRow}>
                  {conflictOutboxCount > 0 ? (
                    <Button
                      title="Use Cloud State"
                      variant="ghost"
                      size="sm"
                      style={{ flex: 1 }}
                      textStyle={{ color: colors.dangerText }}
                      onPress={() => void discardSyncConflicts()}
                    />
                  ) : null}
                  <Button
                    title="Switch to Mobile-Only"
                    variant="ghost"
                    size="sm"
                    style={{ flex: 1 }}
                    onPress={handleConfirmSwitchToMobileOnly}
                  />
                </View>
              </>
            )}
          </CardContent>
        </Card>

        {/* Profile Card */}
        <Card>
          <CardContent style={{ paddingTop: spacing.lg, gap: spacing.base }}>
            <View style={styles.profileHeader}>
              <View
                style={[
                  styles.avatarCircle,
                  {
                    backgroundColor: colors.primaryTint,
                    borderColor: colors.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    typography.titleMd,
                    { color: colors.primaryText, fontFamily: fontFamilies.bold },
                  ]}
                >
                  {initials}
                </Text>
              </View>

              <View style={styles.profileIdentity}>
                <Text
                  numberOfLines={1}
                  style={[typography.titleSm, { color: colors.foreground }]}
                >
                  {fullName}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    typography.caption,
                    { color: colors.mutedForeground },
                  ]}
                >
                  @{user?.username ?? "guest"}
                </Text>
                <View style={{ marginTop: 6 }}>
                  <Badge
                    label={roleLabel}
                    variant={user?.role === "admin" ? "default" : "secondary"}
                  />
                </View>
              </View>
            </View>

            <View
              style={[styles.divider, { backgroundColor: colors.border }]}
            />

            <View style={styles.metaList}>
              <View style={styles.metaRow}>
                <Mail size={15} color={colors.mutedForeground} />
                <Text
                  style={[
                    typography.caption,
                    { color: colors.mutedForeground, width: 78 },
                  ]}
                >
                  Email
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    typography.bodyMedium,
                    { color: colors.foreground, flex: 1 },
                  ]}
                >
                  {user?.email || "—"}
                </Text>
              </View>

              {user?.phonenumber ? (
                <View style={styles.metaRow}>
                  <Phone size={15} color={colors.mutedForeground} />
                  <Text
                    style={[
                      typography.caption,
                      { color: colors.mutedForeground, width: 78 },
                    ]}
                  >
                    Phone
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[
                      typography.bodyMedium,
                      { color: colors.foreground, flex: 1 },
                    ]}
                  >
                    {user.phonenumber}
                  </Text>
                </View>
              ) : null}

              <View style={styles.metaRow}>
                <Shield size={15} color={colors.mutedForeground} />
                <Text
                  style={[
                    typography.caption,
                    { color: colors.mutedForeground, width: 78 },
                  ]}
                >
                  Role
                </Text>
                <Text
                  style={[
                    typography.bodyMedium,
                    { color: colors.foreground, flex: 1 },
                  ]}
                >
                  {roleLabel}
                </Text>
              </View>

              <View style={styles.metaRow}>
                <Clock size={15} color={colors.mutedForeground} />
                <Text
                  style={[
                    typography.caption,
                    { color: colors.mutedForeground, width: 78 },
                  ]}
                >
                  Last login
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    typography.bodyMedium,
                    { color: colors.foreground, flex: 1 },
                  ]}
                >
                  {formatDateTime(user?.lastLoginAt)}
                </Text>
              </View>
            </View>
          </CardContent>
        </Card>

        {/* Workspace Links Card */}
        <Card>
          <CardContent style={{ padding: 0 }}>
            {menuItems.map((item, idx) => (
              <React.Fragment key={item.route}>
                {idx > 0 ? (
                  <View
                    style={[styles.divider, { backgroundColor: colors.border }]}
                  />
                ) : null}
                <Pressable
                  onPress={() => router.push(item.route)}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.menuRow,
                    {
                      paddingHorizontal: spacing.base,
                      paddingVertical: spacing.md + 2,
                      backgroundColor: pressed ? colors.accent : "transparent",
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.menuIconBox,
                      {
                        backgroundColor: colors.primaryTint,
                        borderRadius: radii.lg,
                      },
                    ]}
                  >
                    {item.icon}
                  </View>

                  <View style={styles.menuTextCol}>
                    <Text
                      style={[
                        typography.bodySemibold,
                        { color: colors.foreground },
                      ]}
                    >
                      {item.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        typography.caption,
                        { color: colors.mutedForeground, marginTop: 1 },
                      ]}
                    >
                      {item.description}
                    </Text>
                  </View>

                  <ChevronRight size={18} color={colors.mutedForeground} />
                </Pressable>
              </React.Fragment>
            ))}
          </CardContent>
        </Card>

        {/* Log out button */}
        <Button
          title="Log out"
          variant="destructive"
          size="lg"
          leftIcon={<LogOut size={16} color={colors.destructiveForeground} />}
          onPress={() => setLogoutOpen(true)}
        />
      </ScrollView>

      <SyncTransitionModal
        visible={transitionOpen}
        onClose={() => setTransitionOpen(false)}
      />

      <SignOutConfirmDialog
        visible={logoutOpen}
        onClose={() => setLogoutOpen(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  workspaceCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  noticeBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
  },
  syncActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  profileHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  avatarCircle: {
    width: 60,
    height: 60,
    borderRadius: 9999,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  profileIdentity: {
    flex: 1,
    minWidth: 0,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: "100%",
  },
  metaList: {
    gap: 10,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  menuIconBox: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
  },
  menuTextCol: {
    flex: 1,
    minWidth: 0,
  },
});

export { ErrorBoundary } from "@/components/ErrorBoundary";
