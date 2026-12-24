import React, { useEffect, useRef, useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  Building2,
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Moon,
  Smartphone,
  Sun,
  User,
} from "lucide-react-native";
import { useAuth } from "@/api/AuthProvider";
import { InlineErrorBanner } from "@/components/InlineErrorBanner";
import { LegalLinks } from "@/components/LegalLinks";
import { OfflineStoreSetup } from "@/components/OfflineStoreSetup";
import { Button, Input } from "@/components/ui";
import {
  PasswordResetRequiredError,
  type CreateOfflineStoreInput,
} from "@/db/offlineStore";
import { useTheme } from "@/theme";
import {
  normalizeError,
  type NormalizedAppError,
} from "@/utils/errorHandler";

export default function SignInScreen() {
  const { theme, mode, toggleMode } = useTheme();
  const {
    workspaceMode,
    setWorkspaceModePreference,
    refreshPlatformServerUrl,
    signIn,
    checkOfflineSetup,
    createOfflineStore,
    verifyTwoFactorSignIn,
    resendTwoFactorCode,
    sessionExpiredReason,
    dismissSessionExpired,
  } = useAuth();
  const { colors, spacing, radii, typography, fontFamilies } = theme;

  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [workspaceSlug, setWorkspaceSlug] = useState("");
  const [showWorkspaceSlug, setShowWorkspaceSlug] = useState(false);

  const [needsSetup, setNeedsSetup] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [needsNewPassword, setNeedsNewPassword] = useState(false);

  // Two-factor challenge state
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [maskedTarget, setMaskedTarget] = useState("");
  const [otpCode, setOtpCode] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [errorInfo, setErrorInfo] = useState<NormalizedAppError | null>(null);
  const passwordInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const lastActionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (workspaceMode === "synced") {
      void refreshPlatformServerUrl();
    }
  }, [workspaceMode, refreshPlatformServerUrl]);

  useEffect(() => {
    let active = true;
    setNeedsSetup(false);
    if (workspaceMode === "mobile_only") {
      checkOfflineSetup()
        .then((isNeeded) => {
          if (active) setNeedsSetup(isNeeded);
        })
        .catch((err) => {
          if (!active) return;
          setErrorInfo(
            normalizeError(err, {
              fallback: "Could not open the data on this phone. Restart the app.",
              context: "sign-in.checkOfflineSetup",
            }),
          );
        });
    }
    return () => {
      active = false;
    };
  }, [workspaceMode, checkOfflineSetup]);

  const setValidationError = (message: string) => {
    lastActionRef.current = null;
    setErrorInfo({
      userMessage: message,
      category: "validation",
      retryable: false,
      requiresSignIn: false,
    });
  };

  const handleSelectWorkspaceMode = async (
    nextMode: "mobile_only" | "synced",
  ) => {
    setErrorInfo(null);
    setChallengeToken(null);
    setOtpCode("");
    setShowWorkspaceSlug(false);
    setNeedsNewPassword(false);
    setNewPassword("");
    await setWorkspaceModePreference(nextMode);
  };

  const handleSubmit = async (idValue = identifier, passValue = password) => {
    const trimmed = idValue.trim();
    if (!trimmed || !passValue) {
      setValidationError("Enter both your username or email and password.");
      return;
    }

    dismissSessionExpired();
    setSubmitting(true);
    setErrorInfo(null);
    lastActionRef.current = () => void handleSubmit(trimmed, passValue);
    try {
      const res = await signIn(trimmed, passValue, {
        workspaceSlug: workspaceSlug.trim() || undefined,
        newPassword: needsNewPassword ? newPassword : undefined,
      });
      if ("twoFactorRequired" in res && res.twoFactorRequired) {
        setChallengeToken(res.challengeToken);
        setMaskedTarget(res.maskedTarget);
      }
    } catch (err) {
      if (err instanceof PasswordResetRequiredError) setNeedsNewPassword(true);
      const normalized = normalizeError(err, {
        fallback: "Unable to sign in. Check your credentials and try again.",
        context: "sign-in.submit",
      });
      if (normalized.userMessage.toLowerCase().includes("workspace code")) {
        setShowWorkspaceSlug(true);
      }
      setErrorInfo(normalized);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateStore = async (input: CreateOfflineStoreInput) => {
    dismissSessionExpired();
    setSubmitting(true);
    setErrorInfo(null);
    lastActionRef.current = null;
    try {
      await createOfflineStore(input);
    } catch (err) {
      setErrorInfo(
        normalizeError(err, {
          fallback: "Could not create the store. Please try again.",
          context: "sign-in.createStore",
        }),
      );
      // The store may have been created before the error. Then the next step is to sign in.
      setNeedsSetup(await checkOfflineSetup().catch(() => true));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyTwoFactor = async () => {
    if (!challengeToken) return;
    const cleanCode = otpCode.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanCode)) {
      setValidationError("Enter the 6-digit verification code.");
      return;
    }
    setSubmitting(true);
    setErrorInfo(null);
    lastActionRef.current = () => void handleVerifyTwoFactor();
    try {
      await verifyTwoFactorSignIn(challengeToken, cleanCode);
    } catch (err) {
      setErrorInfo(
        normalizeError(err, {
          fallback: "Invalid verification code. Please check and try again.",
          context: "sign-in.2fa-verify",
        }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    if (!challengeToken) return;
    setSubmitting(true);
    setErrorInfo(null);
    lastActionRef.current = () => void handleResendCode();
    try {
      const res = await resendTwoFactorCode(challengeToken);
      setChallengeToken(res.challengeToken);
      setMaskedTarget(res.maskedTarget);
    } catch (err) {
      setErrorInfo(
        normalizeError(err, {
          fallback: "Could not resend verification code. Please try again.",
          context: "sign-in.2fa-resend",
        }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView
      style={[styles.safe, { backgroundColor: colors.background }]}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.flex}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.scrollContent,
            { paddingHorizontal: spacing.xl, paddingVertical: spacing.lg },
          ]}
        >
          {/* Minimal theme switch in top corner */}
          <View style={styles.topRow}>
            <Pressable
              onPress={toggleMode}
              hitSlop={14}
              accessibilityRole="button"
              accessibilityLabel={
                mode === "dark" ? "Switch to light mode" : "Switch to dark mode"
              }
              style={({ pressed }) => [
                styles.themeBtn,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  borderRadius: radii.lg,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              {mode === "dark" ? (
                <Sun size={18} color={colors.foreground} />
              ) : (
                <Moon size={18} color={colors.foreground} />
              )}
            </Pressable>
          </View>

          <View style={styles.centerContainer}>
            {/* Brand Lockup */}
            <View style={styles.brandBlock}>
              <View
                style={[
                  styles.brandIcon,
                  {
                    backgroundColor: "#FFFFFF",
                    borderColor: colors.border,
                    borderRadius: radii["2xl"],
                  },
                ]}
              >
                <Image
                  source={require("../assets/brand-logo.png")}
                  style={styles.brandImage}
                  resizeMode="contain"
                  accessibilityLabel="Inventory Pro logo"
                />
              </View>
              <Text
                style={[
                  typography.titleLg,
                  styles.brandTitle,
                  { color: colors.foreground },
                ]}
              >
                Inventory Pro
              </Text>
              <Text
                style={[
                  typography.body,
                  styles.brandSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {challengeToken
                  ? "Verify your sign-in to continue"
                  : needsSetup
                    ? "Set up your store"
                    : "Sign in to your store"}
              </Text>
            </View>

            {/* Form Surface */}
            <View
              style={[
                styles.formCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  borderRadius: radii["2xl"],
                  padding: spacing.lg,
                  gap: spacing.base,
                },
              ]}
            >
              {!challengeToken ? (
                <View
                  accessibilityRole="tablist"
                  style={[
                    styles.modeSwitcher,
                    {
                      backgroundColor: colors.muted,
                      borderRadius: radii.xl,
                    },
                  ]}
                >
                  <Pressable
                    accessibilityRole="tab"
                    accessibilityState={{ selected: workspaceMode === "synced" }}
                    onPress={() => void handleSelectWorkspaceMode("synced")}
                    style={[
                      styles.modeBtn,
                      {
                        backgroundColor:
                          workspaceMode === "synced"
                            ? colors.card
                            : "transparent",
                        borderRadius: radii.lg,
                      },
                    ]}
                  >
                    <Cloud
                      size={16}
                      color={
                        workspaceMode === "synced"
                          ? colors.primaryText
                          : colors.mutedForeground
                      }
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        typography.caption,
                        {
                          color:
                            workspaceMode === "synced"
                              ? colors.foreground
                              : colors.mutedForeground,
                          fontFamily: fontFamilies.semibold,
                        },
                      ]}
                    >
                      Cloud Sync
                    </Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="tab"
                    accessibilityState={{
                      selected: workspaceMode === "mobile_only",
                    }}
                    onPress={() => void handleSelectWorkspaceMode("mobile_only")}
                    style={[
                      styles.modeBtn,
                      {
                        backgroundColor:
                          workspaceMode === "mobile_only"
                            ? colors.card
                            : "transparent",
                        borderRadius: radii.lg,
                      },
                    ]}
                  >
                    <Smartphone
                      size={16}
                      color={
                        workspaceMode === "mobile_only"
                          ? colors.primaryText
                          : colors.mutedForeground
                      }
                    />
                    <Text
                      numberOfLines={1}
                      style={[
                        typography.caption,
                        {
                          color:
                            workspaceMode === "mobile_only"
                              ? colors.foreground
                              : colors.mutedForeground,
                          fontFamily: fontFamilies.semibold,
                        },
                      ]}
                    >
                      Offline
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {sessionExpiredReason && !errorInfo ? (
                <InlineErrorBanner
                  message={sessionExpiredReason}
                  category="session"
                  onDismiss={dismissSessionExpired}
                />
              ) : null}

              {errorInfo ? (
                <InlineErrorBanner
                  message={errorInfo.userMessage}
                  category={errorInfo.category}
                  onRetry={
                    errorInfo.retryable && lastActionRef.current
                      ? () => lastActionRef.current?.()
                      : undefined
                  }
                  retrying={submitting}
                  onDismiss={() => setErrorInfo(null)}
                />
              ) : null}

              {challengeToken ? (
                <>
                  <Text
                    style={[typography.body, { color: colors.mutedForeground }]}
                  >
                    Enter the 6-digit code sent to{" "}
                    <Text
                      style={{
                        color: colors.foreground,
                        fontFamily: fontFamilies.semibold,
                      }}
                    >
                      {maskedTarget || "your verified contact"}
                    </Text>
                    .
                  </Text>

                  <Input accessibilityLabel=". "
                    value={otpCode}
                    onChangeText={setOtpCode}
                    placeholder="6-digit code"
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    autoComplete="sms-otp"
                    maxLength={6}
                    returnKeyType="done"
                    onSubmitEditing={() => void handleVerifyTwoFactor()}
                    leftIcon={
                      <KeyRound size={18} color={colors.mutedForeground} />
                    }
                  />

                  <Button
                    title="Verify & Sign In"
                    size="lg"
                    loading={submitting}
                    onPress={() => void handleVerifyTwoFactor()}
                  />

                  <View style={styles.secondaryRow}>
                    <Button
                      title="Resend Code"
                      variant="outline"
                      size="md"
                      style={styles.flex}
                      disabled={submitting}
                      onPress={() => void handleResendCode()}
                    />
                    <Button
                      title="Back"
                      variant="ghost"
                      size="md"
                      onPress={() => {
                        setChallengeToken(null);
                        setOtpCode("");
                        setErrorInfo(null);
                      }}
                    />
                  </View>
                </>
              ) : needsSetup ? (
                <OfflineStoreSetup
                  submitting={submitting}
                  onSubmit={(input) => void handleCreateStore(input)}
                  onInvalid={setValidationError}
                />
              ) : (
                <>
                  <View style={{ gap: spacing.xs }}>
                    <Text
                      style={[
                        typography.caption,
                        {
                          color: colors.foreground,
                          fontFamily: fontFamilies.semibold,
                        },
                      ]}
                    >
                      Username or Email
                    </Text>
                    <Input accessibilityLabel="Username or Email"
                      value={identifier}
                      onChangeText={setIdentifier}
                      placeholder="Enter username or email"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="username"
                      textContentType="username"
                      returnKeyType="next"
                      onSubmitEditing={() => passwordInputRef.current?.focus()}
                      leftIcon={
                        <User size={18} color={colors.mutedForeground} />
                      }
                    />
                  </View>

                  <View style={{ gap: spacing.xs }}>
                    <Text
                      style={[
                        typography.caption,
                        {
                          color: colors.foreground,
                          fontFamily: fontFamilies.semibold,
                        },
                      ]}
                    >
                      Password
                    </Text>
                    <Input accessibilityLabel="Password"
                      ref={passwordInputRef}
                      value={password}
                      onChangeText={setPassword}
                      placeholder="Enter password"
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="current-password"
                      textContentType="password"
                      returnKeyType="done"
                      onSubmitEditing={() => void handleSubmit()}
                      leftIcon={
                        <Lock size={18} color={colors.mutedForeground} />
                      }
                      rightSlot={
                        <Pressable
                          onPress={() => setShowPassword((prev) => !prev)}
                          hitSlop={14}
                          accessibilityRole="button"
                          accessibilityLabel={
                            showPassword ? "Hide password" : "Show password"
                          }
                          style={styles.eyeButton}
                        >
                          {showPassword ? (
                            <EyeOff size={18} color={colors.mutedForeground} />
                          ) : (
                            <Eye size={18} color={colors.mutedForeground} />
                          )}
                        </Pressable>
                      }
                    />
                  </View>

                  {needsNewPassword ? (
                    <View style={{ gap: spacing.xs }}>
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: colors.foreground,
                            fontFamily: fontFamilies.semibold,
                          },
                        ]}
                      >
                        New Password (at least 10 characters)
                      </Text>
                      <Input
                        value={newPassword}
                        onChangeText={setNewPassword}
                        accessibilityLabel="New password, at least 10 characters"
                        secureTextEntry={!showPassword}
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="new-password"
                        textContentType="newPassword"
                        returnKeyType="done"
                        onSubmitEditing={() => void handleSubmit()}
                        leftIcon={
                          <Lock size={18} color={colors.mutedForeground} />
                        }
                      />
                    </View>
                  ) : null}

                  {workspaceMode === "synced" && showWorkspaceSlug ? (
                    <View style={{ gap: spacing.xs }}>
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: colors.foreground,
                            fontFamily: fontFamilies.semibold,
                          },
                        ]}
                      >
                        Workspace Code
                      </Text>
                      <Input accessibilityLabel="Workspace Code"
                        value={workspaceSlug}
                        onChangeText={setWorkspaceSlug}
                        placeholder="Enter workspace code"
                        autoCapitalize="none"
                        autoCorrect={false}
                        returnKeyType="done"
                        onSubmitEditing={() => void handleSubmit()}
                        leftIcon={
                          <Building2 size={18} color={colors.mutedForeground} />
                        }
                      />
                    </View>
                  ) : null}

                  <Button
                    title="Sign In"
                    size="lg"
                    loading={submitting}
                    style={{ marginTop: spacing.xs }}
                    onPress={() => void handleSubmit()}
                  />
                </>
              )}
            </View>
            <LegalLinks />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
  topRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  themeBtn: {
    width: 44,
    height: 44,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    width: "100%",
    maxWidth: 440,
    alignSelf: "center",
    gap: 24,
    paddingBottom: 24,
  },
  brandBlock: {
    alignItems: "center",
    gap: 6,
  },
  brandIcon: {
    width: 64,
    height: 64,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 10,
    marginBottom: 4,
  },
  brandImage: {
    width: "100%",
    height: "100%",
  },
  brandTitle: {
    textAlign: "center",
  },
  brandSubtitle: {
    textAlign: "center",
  },
  formCard: {
    borderWidth: 1,
  },
  modeSwitcher: {
    flexDirection: "row",
    padding: 4,
    gap: 4,
  },
  modeBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  eyeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -6,
  },
  secondaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});

export { ErrorBoundary } from "@/components/ErrorBoundary";
