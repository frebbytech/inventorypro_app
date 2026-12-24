import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import DateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerChangeEvent,
} from "@react-native-community/datetimepicker";
import { ChevronDown, Clock } from "lucide-react-native";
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

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function parseHHMM(
  raw: string,
  fallback = "08:00",
): {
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

export function dateFromHHMM(hhmm: string, fallback = "08:00"): Date {
  const { hour, minute } = parseHHMM(hhmm, fallback);
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
}

export function hhmmFromDate(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function TimePickerField({
  value,
  onChange,
  disabled = false,
  placeholder = "08:00",
  modalTitle = "Select Time",
  modalSubtitle = "Choose opening or closing time",
  compact = false,
  containerStyle,
}: TimePickerFieldProps) {
  const { theme, mode } = useTheme();
  const { colors, radii, spacing, typography, fontFamilies, shadows } = theme;

  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const mountedRef = useRef(true);

  const formattedValue = useMemo(() => {
    const clean = (value || "").trim();
    if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(clean)) return clean;
    return placeholder;
  }, [value, placeholder]);

  const [draftDate, setDraftDate] = useState<Date>(() =>
    dateFromHHMM(formattedValue, placeholder),
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (Platform.OS === "android" && openRef.current) {
        void DateTimePickerAndroid.dismiss("time").catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (open) {
      setDraftDate(dateFromHHMM(formattedValue, placeholder));
    }
  }, [open, formattedValue, placeholder]);

  const display12h = formatTime12hLabel(formattedValue);
  const draftString = hhmmFromDate(draftDate);

  const handleOpen = () => {
    if (disabled) return;
    hapticLight();
    const initialDate = dateFromHHMM(formattedValue, placeholder);

    if (Platform.OS === "android") {
      openRef.current = true;
      setOpen(true);
      DateTimePickerAndroid.open({
        value: initialDate,
        mode: "time",
        is24Hour: true,
        display: "default",
        onValueChange: (
          _event: DateTimePickerChangeEvent,
          selectedDate?: Date,
        ) => {
          if (!mountedRef.current) return;
          openRef.current = false;
          setOpen(false);
          if (selectedDate) {
            hapticLight();
            onChange(hhmmFromDate(selectedDate));
          }
        },
        onDismiss: () => {
          if (!mountedRef.current) return;
          openRef.current = false;
          setOpen(false);
        },
        onError: () => {
          if (!mountedRef.current) return;
          openRef.current = false;
          setOpen(false);
        },
      });
      return;
    }

    setDraftDate(initialDate);
    setOpen(true);
  };

  const handleIosValueChange = (
    _event: DateTimePickerChangeEvent,
    selectedDate?: Date,
  ) => {
    if (selectedDate) {
      setDraftDate(selectedDate);
    }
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
            color={disabled ? colors.mutedForeground : colors.primaryText}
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

      {Platform.OS !== "android" ? (
        <Modal
          visible={open}
          transparent
          animationType="fade"
          onRequestClose={() => setOpen(false)}
        >
          <Pressable accessible={false} style={styles.backdrop} onPress={() => setOpen(false)}>
            <Pressable
              accessible={false}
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

              <View
                style={[
                  styles.pickerContainer,
                  {
                    backgroundColor: colors.cardMuted,
                    borderColor: colors.border,
                    borderRadius: radii.xl,
                    marginTop: spacing.md,
                  },
                ]}
              >
                {Platform.OS === "ios" ? (
                  <DateTimePicker
                    value={draftDate}
                    mode="time"
                    display="spinner"
                    themeVariant={mode === "dark" ? "dark" : "light"}
                    accentColor={colors.primary}
                    textColor={colors.foreground}
                    onValueChange={handleIosValueChange}
                    style={styles.iosPicker}
                  />
                ) : (
                  <View style={styles.webInputWrap}>
                    {React.createElement("input", {
                      type: "time",
                      value: draftString,
                      onChange: (e: { target?: { value?: string } }) => {
                        const raw = e?.target?.value ?? "";
                        if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(raw)) {
                          setDraftDate(dateFromHHMM(raw, placeholder));
                        }
                      },
                      style: {
                        width: "100%",
                        fontSize: 18,
                        padding: 12,
                        borderRadius: 10,
                        border: `1px solid ${colors.input}`,
                        backgroundColor: colors.card,
                        color: colors.foreground,
                        fontFamily: "inherit",
                      },
                    })}
                  </View>
                )}
              </View>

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
      ) : null}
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
  pickerContainer: {
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 4,
  },
  iosPicker: {
    width: "100%",
    height: 196,
  },
  webInputWrap: {
    width: "100%",
    padding: 12,
  },
  footerActions: {
    flexDirection: "row",
    gap: 10,
  },
});
