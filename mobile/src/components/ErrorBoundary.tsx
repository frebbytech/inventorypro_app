import React, { useEffect } from "react";
import { Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";
import { type ErrorBoundaryProps, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { darkColors, lightColors } from "@/theme";
import { reportCrash } from "@/utils/reportError";

/**
 * Shown in place of a screen that crashed. Every route exports it, so the rest of the app keeps
 * working. It uses no providers, because the root layout shows it when those fail.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const colors = useColorScheme() === "dark" ? darkColors : lightColors;
  const screen = useSegments().join("/") || "start";

  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
    reportCrash(error, screen);
  }, [error, screen]);

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>
        Something went wrong
      </Text>
      <Text style={[styles.text, { color: colors.mutedForeground }]}>
        This screen could not be shown. Sales you saved are safe on this phone.
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => void retry()}
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: colors.primary, opacity: pressed ? 0.8 : 1 },
        ]}
      >
        <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
  title: { fontSize: 20, fontWeight: "600", textAlign: "center" },
  text: { fontSize: 15, lineHeight: 22, textAlign: "center" },
  button: {
    minHeight: 48,
    justifyContent: "center",
    borderRadius: 12,
    marginTop: 8,
    paddingHorizontal: 24,
  },
  buttonText: { fontSize: 16, fontWeight: "600" },
});
