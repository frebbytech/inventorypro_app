import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Lock, Store, User } from "lucide-react-native";
import type { CreateOfflineStoreInput } from "@/db/offlineStore";
import { Button, Input } from "@/components/ui";
import { useTheme } from "@/theme";

/** The first step of offline mode: name the store and make the owner's account. */
export function OfflineStoreSetup({
  submitting,
  onSubmit,
  onInvalid,
}: {
  submitting: boolean;
  onSubmit: (input: CreateOfflineStoreInput) => void;
  onInvalid: (message: string) => void;
}) {
  const { theme } = useTheme();
  const { colors, spacing, typography, fontFamilies } = theme;
  const [storeName, setStoreName] = useState("");
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeatedPassword, setRepeatedPassword] = useState("");

  const handleSubmit = () => {
    if (password !== repeatedPassword) {
      onInvalid("The two passwords are not the same.");
      return;
    }
    onSubmit({ storeName, fullName, username, password });
  };

  const labelStyle = [
    typography.caption,
    { color: colors.foreground, fontFamily: fontFamilies.semibold },
  ];
  const icon = { size: 18, color: colors.mutedForeground };

  return (
    <>
      <Text style={[typography.body, { color: colors.mutedForeground }]}>
        Create your store on this phone. If your store already has an online
        account, choose Cloud Sync instead. A copy of an online store on this
        phone will be replaced, and the online store will not change.
      </Text>

      <View style={{ gap: spacing.xs }}>
        <Text style={labelStyle}>Store Name</Text>
        <Input
          value={storeName}
          onChangeText={setStoreName}
          accessibilityLabel="Store name"
          leftIcon={<Store {...icon} />}
        />
      </View>
      <View style={{ gap: spacing.xs }}>
        <Text style={labelStyle}>Your Name</Text>
        <Input
          value={fullName}
          onChangeText={setFullName}
          accessibilityLabel="Your name"
          autoComplete="name"
          textContentType="name"
          leftIcon={<User {...icon} />}
        />
      </View>
      <View style={{ gap: spacing.xs }}>
        <Text style={labelStyle}>Username</Text>
        <Input
          value={username}
          onChangeText={setUsername}
          accessibilityLabel="Username"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username-new"
          textContentType="username"
          leftIcon={<User {...icon} />}
        />
      </View>
      <View style={{ gap: spacing.xs }}>
        <Text style={labelStyle}>Password (at least 10 characters)</Text>
        <Input
          value={password}
          onChangeText={setPassword}
          accessibilityLabel="Password, at least 10 characters"
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          leftIcon={<Lock {...icon} />}
        />
      </View>
      <View style={{ gap: spacing.xs }}>
        <Text style={labelStyle}>Repeat Password</Text>
        <Input
          value={repeatedPassword}
          onChangeText={setRepeatedPassword}
          accessibilityLabel="Repeat password"
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="done"
          onSubmitEditing={handleSubmit}
          leftIcon={<Lock {...icon} />}
        />
      </View>
      <Text
        style={[typography.caption, styles.note, { color: colors.mutedForeground }]}
      >
        Keep this password safe. It exists only on this phone and cannot be
        recovered.
      </Text>
      <Button
        title="Create Store"
        size="lg"
        loading={submitting}
        onPress={handleSubmit}
      />
    </>
  );
}

const styles = StyleSheet.create({
  note: { textAlign: "center" },
});
