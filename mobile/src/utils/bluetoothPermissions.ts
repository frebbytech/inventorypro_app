import { PermissionsAndroid, Platform } from "react-native";

/**
 * Android 12+ (API 31+) classifies BLUETOOTH_CONNECT and BLUETOOTH_SCAN as
 * runtime permissions. Request them prior to listing bonded printers or
 * opening an RFCOMM serial connection so Android 12-15 POS devices prompt
 * cleanly instead of throwing a SecurityException.
 */
export async function ensureAndroidBluetoothPermissions(): Promise<void> {
  if (Platform.OS !== "android") return;
  const apiLevel =
    typeof Platform.Version === "number"
      ? Platform.Version
      : parseInt(String(Platform.Version), 10);
  if (!Number.isFinite(apiLevel) || apiLevel < 31) return;
  if (!PermissionsAndroid?.requestMultiple) return;

  const requested = [
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
  ].filter(Boolean);
  if (requested.length === 0) return;

  const results = await PermissionsAndroid.requestMultiple(requested);
  const connectPerm = PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT;
  if (connectPerm && results[connectPerm] !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new Error(
      "Bluetooth permission is required to access paired thermal printers. Allow Nearby Devices in device Settings.",
    );
  }
}
