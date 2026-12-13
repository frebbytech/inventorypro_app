import React, { useEffect, useMemo, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import { ChevronDown, Clock, Minus, Plus } from "lucide-react-native";
import { useTheme } from "@/theme";
import { hapticLight } from "@/utils/haptics";
import { Button } from "./Button";

export interface TimePreset {
  label: string;
  value: string;
}

export interface TimePickerFieldProps {
  value: string;
  onChange: (nextHHMM: string) => void;
  disabled?: boolean;
  placeholder?: string;
  modalTitle?: string;
  modalSubtitle?: string;
  compact?: boolean;
  presets?: ReadonlyArray<TimePreset>;
  containerStyle?: ViewStyle;
}

const DEFAULT_TIME_PRESETS: ReadonlyArray<TimePreset> = [
  { label: "6:00 AM", value: "06:00" },
  { label: "8:00 AM", value: "08:00" },
  { label: "9:00 AM", value: "09:00" },
  { label: "12:00 PM", value: "12:00" },
  { label: "4:00 PM", value: "16:00" },
  { label: "6:00 PM", value: "18:00" },
  { label: "8:00 PM", value: "20:00" },
  { label: "10:00 PM", value: "22:00" },
];

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTE_STEPS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function parseHHMM(raw: string, fallback = "08:00"): {
  hour: number;
  minute: number;
} {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((raw || "").trim());
  if (match) {
    return { hour: Number(match[1]), minute: Number(match[2]) };
  }
  const fb = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(fallback) ?? ["", "08", "00"];
  return { hour: Number(fb[1]), minute: Number(fb[2]) };
}

export function formatTime12hLabel(hhmm: string): string {
  const { hour, minute } = parseHHMM(hhmm);
  const suffix = hour >= 12 ? "PM" : "AM";
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  return `${displayHour}:${pad2(minute)} ${suffix}`;
}

export function TimePickerField({
  value,
  onChange,
  disabled = false,
  placeholder = "08:00",
  modalTitle = "Select Time",
  modalSubtitle = "Choose an hour and minute (24-hour clock)",
  compact = false,
  presets = DEFAULT_TIME_PRESETS,
  containerStyle,
}: TimePickerFieldProps) {
  const { theme } = useTheme();
  const { colors, radii, spacing, typography, fontFamilies, shadows } = theme;

  const [open, setOpen] = useState(false);
  const parsedProp = useMemo(
    () => parseHHMM(value, placeholder),
    [value, placeholder],
  );
  const [draftHour, setDraftHour] = useState(parsedProp.hour);
  const [draftMinute, setDraftMinute] = useState(parsedProp.minute);

  useEffect(() => {
    if (open) {
      const next = parseHHMM(value, placeholder);
      setDraftHour(next.hour);
      setDraftMinute(next.minute);
    }
  }, [open, value, placeholder]);

  const formattedValue = useMemo(() => {
    const clean = (value || "").trim();
    if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(clean)) return clean;
    return placeholder;
  }, [value, placeholder]);

  const draftString = `${pad2(draftHour)}:${pad2(draftMinute)}`;
  const draft12h = formatTime12hLabel(draftString);
  const display12h = formatTime12hLabel(formattedValue);

  const handleOpen = () => {
    if (disabled) return;
    hapticLight();
    const next = parseHHMM(value, placeholder);
    setDraftHour(next.hour);
    setDraftMinute(next.minute);
    setOpen(true);
  };

  const handleAdjustMinute = (delta: number) => {
    hapticLight();
    let totalMinutes = draftHour * 60 + draftMinute + delta;
    if (totalMinutes < 0) totalMinutes += 24 * 60;
    if (totalMinutes >= 24 * 60) totalMinutes -= 24 * 60;
    setDraftHour(Math.floor(totalMinutes / 60));
    setDraftMinute(totalMinutes % 60);
  };

  const handleConfirm = () => {
    hapticLight();
    onChange(draftString);
    setOpen(false);
  };

  return (
    <>
      <Pressable
        disabled={disabled}
        onPress={handleOpen}
        accessibilityRole="button"
        accessibilityLabel={`${modalTitle}: ${formattedValue}`}
        accessibilityState={{ disabled }}
        style={({ pressed }) => [
          styles.trigger,
          {
            height: 48,
            borderRadius: radii.xl,
            borderColor: open ? colors.ring : colors.input,
            borderWidth: open ? 1.5 : 1,
            backgroundColor: disabled ? colors.muted : colors.card,
            paddingHorizontal: compact ? spacing.md : spacing.md + 2,
            opacity: disabled ? 0.6 : pressed ? 0.86 : 1,
          },
          containerStyle,
        ]}
      >
        <View style={styles.triggerLeft}>
          <Clock
            size={compact ? 14 : 15}
            color={disabled ? colors.mutedForeground : colors.primary}
          />
          <Text
            numberOfLines={1}
            style={[
              typography.bodySemibold,
              typography.tabular,
              {
                color: colors.foreground,
                fontFamily: fontFamilies.semibold,
              },
            ]}
          >
            {formattedValue}
          </Text>
          {!compact ? (
            <Text
              numberOfLines={1}
              style={[
                typography.caption,
                typography.tabular,
                { color: colors.mutedForeground },
              ]}
            >
              ({display12h})
            </Text>
          ) : null}
        </View>
        <ChevronDown size={15} color={colors.mutedForeground} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable
            onPress={() => {}}
            style={[
              styles.modalCard,
              shadows.card,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                borderRadius: radii["2xl"],
                padding: spacing.lg,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    typography.titleXsm,
                    { color: colors.foreground },
                  ]}
                >
                  {modalTitle}
                </Text>
                <Text
                  style={[
                    typography.caption,
                    { color: colors.mutedForeground, marginTop: 2 },
                  ]}
                >
                  {modalSubtitle}
                </Text>
              </View>
            </View>

            {/* Live Selected Readout + 1-min fine stepper */}
            <View
              style={[
                styles.previewBox,
                {
                  backgroundColor: colors.cardMuted,
                  borderColor: colors.border,
                  borderRadius: radii.xl,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm + 2,
                  marginTop: spacing.md,
                },
              ]}
            >
              <Pressable
                onPress={() => handleAdjustMinute(-1)}
                accessibilityLabel="Subtract 1 minute"
                style={({ pressed }) => [
                  styles.stepBtn,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderRadius: radii.lg,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Minus size={15} color={colors.foreground} />
              </Pressable>

              <View style={styles.previewCenter}>
                <Text
                  style={[
                    typography.titleMd,
                    typography.tabular,
                    {
                      color: colors.foreground,
                      fontFamily: fontFamilies.bold,
                    },
                  ]}
                >
                  {draftString}
                </Text>
                <Text
                  style={[
                    typography.caption,
                    typography.tabular,
                    { color: colors.primary, fontFamily: fontFamilies.semibold },
                  ]}
                >
                  {draft12h}
                </Text>
              </View>

              <Pressable
                onPress={() => handleAdjustMinute(1)}
                accessibilityLabel="Add 1 minute"
                style={({ pressed }) => [
                  styles.stepBtn,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderRadius: radii.lg,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Plus size={15} color={colors.foreground} />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              style={{ maxHeight: 340, marginTop: spacing.md }}
              contentContainerStyle={{ gap: spacing.md }}
            >
              {/* Quick Presets */}
              {presets.length > 0 ? (
                <View style={{ gap: 6 }}>
                  <Text
                    style={[
                      typography.micro,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    Quick Presets
                  </Text>
                  <View style={styles.presetsWrap}>
                    {presets.map((preset) => {
                      const active = draftString === preset.value;
                      return (
                        <Pressable
                          key={preset.value}
                          onPress={() => {
                            hapticLight();
                            const p = parseHHMM(preset.value);
                            setDraftHour(p.hour);
                            setDraftMinute(p.minute);
                          }}
                          style={({ pressed }) => [
                            styles.presetBtn,
                            {
                              borderRadius: radii.lg,
                              borderColor: active
                                ? colors.primary
                                : colors.border,
                              backgroundColor: active
                                ? colors.primaryTint
                                : colors.background,
                              opacity: pressed ? 0.8 : 1,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              typography.micro,
                              typography.tabular,
                              {
                                color: active
                                  ? colors.primary
                                  : colors.foreground,
                              },
                            ]}
                          >
                            {preset.value}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {/* Hour Selector (00 - 23) */}
              <View style={{ gap: 6 }}>
                <Text
                  style={[
                    typography.micro,
                    { color: colors.mutedForeground },
                  ]}
                >
                  Hour (24h)
                </Text>
                <View style={styles.gridWrap}>
                  {HOURS.map((hour) => {
                    const active = draftHour === hour;
                    return (
                      <Pressable
                        key={hour}
                        onPress={() => {
                          hapticLight();
                          setDraftHour(hour);
                        }}
                        style={({ pressed }) => [
                          styles.gridCell,
                          {
                            borderRadius: radii.md,
                            borderColor: active
                              ? colors.primary
                              : colors.border,
                            backgroundColor: active
                              ? colors.primary
                              : colors.background,
                            opacity: pressed ? 0.82 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            typography.caption,
                            typography.tabular,
                            {
                              fontFamily: active
                                ? fontFamilies.bold
                                : fontFamilies.medium,
                              color: active
                                ? colors.primaryForeground
                                : colors.foreground,
                            },
                          ]}
                        >
                          {pad2(hour)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Minute Selector (5-min intervals + use +/- above for 1-min) */}
              <View style={{ gap: 6 }}>
                <Text
                  style={[
                    typography.micro,
                    { color: colors.mutedForeground },
                  ]}
                >
                  Minute (or use − / + above for exact minute)
                </Text>
                <View style={styles.gridWrap}>
                  {MINUTE_STEPS.map((minute) => {
                    const active = draftMinute === minute;
                    return (
                      <Pressable
                        key={minute}
                        onPress={() => {
                          hapticLight();
                          setDraftMinute(minute);
                        }}
                        style={({ pressed }) => [
                          styles.gridCell,
                          {
                            borderRadius: radii.md,
                            borderColor: active
                              ? colors.primary
                              : colors.border,
                            backgroundColor: active
                              ? colors.primary
                              : colors.background,
                            opacity: pressed ? 0.82 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            typography.caption,
                            typography.tabular,
                            {
                              fontFamily: active
                                ? fontFamilies.bold
                                : fontFamilies.medium,
                              color: active
                                ? colors.primaryForeground
                                : colors.foreground,
                            },
                          ]}
                        >
                          :{pad2(minute)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </ScrollView>

            <View style={[styles.footerActions, { marginTop: spacing.lg }]}>
              <Button
                title="Cancel"
                variant="outline"
                style={{ flex: 1 }}
                onPress={() => setOpen(false)}
              />
              <Button
                title={`Set ${draftString}`}
                style={{ flex: 1 }}
                onPress={handleConfirm}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    gap: 8,
  },
  triggerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(2, 6, 23, 0.60)",
    justifyContent: "center",
    padding: 20,
  },
  modalCard: {
    borderWidth: 1,
    maxWidth: 400,
    width: "100%",
    alignSelf: "center",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  previewBox: {
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  previewCenter: {
    alignItems: "center",
    gap: 1,
  },
  stepBtn: {
    width: 36,
    height: 36,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  presetsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  presetBtn: {
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  gridWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  gridCell: {
    width: "15%",
    minWidth: 44,
    paddingVertical: 8,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  footerActions: {
    flexDirection: "row",
    gap: 10,
  },
});
