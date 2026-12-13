import React from "react";
import { Platform, Pressable, StyleSheet, Text, type ViewStyle } from "react-native";
import { useRouter, type Href } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { useTheme } from "@/theme";
import { hapticLight } from "@/utils/haptics";

export interface HeaderBackButtonProps {
  onPress?: () => void;
  fallbackHref?: Href;
  label?: string;
  accessibilityLabel?: string;
  style?: ViewStyle;
}

export function HeaderBackButton({
  onPress,
  fallbackHref = "/(tabs)",
  label,
  accessibilityLabel = "Go back",
  style,
}: HeaderBackButtonProps) {
  const router = useRouter();
  const { theme } = useTheme();
  const { colors, radii, typography, fontFamilies } = theme;

  const handlePress = () => {
    hapticLight();
    if (onPress) {
      onPress();
      return;
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(fallbackHref);
    }
  };

  return (
    <Pressable
      onPress={handlePress}
      hitSlop={8}
      android_ripple={{ color: colors.accent, borderless: false }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.button,
        label ? styles.buttonWithLabel : styles.iconOnly,
        {
          backgroundColor: pressed ? colors.accent : "transparent",
          borderRadius: radii.full,
          opacity: pressed ? 0.82 : 1,
          transform: [{ scale: pressed ? 0.94 : 1 }],
        },
        Platform.OS === "android" ? styles.androidOffset : null,
        style,
      ]}
    >
      <ChevronLeft size={22} color={colors.foreground} strokeWidth={2.25} />
      {label ? (
        <Text
          numberOfLines={1}
          style={[
            typography.caption,
            {
              color: colors.foreground,
              fontFamily: fontFamilies.semibold,
              paddingRight: 2,
            },
          ]}
        >
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 36,
    overflow: "hidden",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  iconOnly: {
    width: 36,
  },
  buttonWithLabel: {
    paddingHorizontal: 10,
    gap: 4,
  },
  androidOffset: {
    marginRight: 10,
  },
});
