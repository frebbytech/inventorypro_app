import React from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { resolveApiBaseUrl } from "@/api/httpAdapter";
import { useToast } from "@/components/ui";
import { useTheme } from "@/theme";

const PAGES = [
  { label: "Privacy policy", path: "/privacy" },
  { label: "Terms", path: "/terms" },
  { label: "Contact", path: "/contact" },
];

/** The public pages that the app stores want to be reachable from the app. */
export function LegalLinks() {
  const { theme } = useTheme();
  const toast = useToast();

  return (
    <View style={styles.row}>
      {PAGES.map(({ label, path }) => (
        <Text
          key={path}
          accessibilityRole="link"
          onPress={() => {
            Linking.openURL(`${resolveApiBaseUrl()}${path}`).catch(() =>
              toast.error("Page not opened", "Connect to the internet and try again."),
            );
          }}
          style={[theme.typography.caption, styles.link, { color: theme.colors.primaryText }]}
        >
          {label}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: 8 },
  link: { paddingVertical: 14, paddingHorizontal: 8, textDecorationLine: "underline" },
});
