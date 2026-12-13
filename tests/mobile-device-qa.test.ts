import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPlatform, mockRequestMultiple } = vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  return {
    mockPlatform: {
      OS: "android" as "android" | "ios" | "web",
      Version: 34 as number | string,
    },
    mockRequestMultiple: vi.fn(),
  };
});

vi.mock("react-native", () => ({
  Platform: mockPlatform,
  PermissionsAndroid: {
    PERMISSIONS: {
      BLUETOOTH_CONNECT: "android.permission.BLUETOOTH_CONNECT",
      BLUETOOTH_SCAN: "android.permission.BLUETOOTH_SCAN",
    },
    RESULTS: {
      GRANTED: "granted",
      DENIED: "denied",
      NEVER_ASK_AGAIN: "never_ask_again",
    },
    requestMultiple: mockRequestMultiple,
  },
}));

async function loadThermalPrinter() {
  const spec = ["..", "mobile", "src", "utils", "bluetoothPermissions"].join("/");
  return (await import(spec)) as {
    ensureAndroidBluetoothPermissions: () => Promise<void>;
  };
}

describe("Mobile Device QA & Native Build Checks", () => {
  beforeEach(() => {
    mockPlatform.OS = "android";
    mockPlatform.Version = 34;
    mockRequestMultiple.mockReset();
  });

  it("skips Android runtime Bluetooth prompt on iOS, web, and Android API < 31", async () => {
    const { ensureAndroidBluetoothPermissions } = await loadThermalPrinter();

    mockPlatform.OS = "ios";
    await ensureAndroidBluetoothPermissions();
    expect(mockRequestMultiple).not.toHaveBeenCalled();

    mockPlatform.OS = "web";
    await ensureAndroidBluetoothPermissions();
    expect(mockRequestMultiple).not.toHaveBeenCalled();

    mockPlatform.OS = "android";
    mockPlatform.Version = 30;
    await ensureAndroidBluetoothPermissions();
    expect(mockRequestMultiple).not.toHaveBeenCalled();
  });

  it("requests BLUETOOTH_CONNECT & BLUETOOTH_SCAN on Android 12+ and succeeds when granted", async () => {
    const { ensureAndroidBluetoothPermissions } = await loadThermalPrinter();
    mockRequestMultiple.mockResolvedValueOnce({
      "android.permission.BLUETOOTH_CONNECT": "granted",
      "android.permission.BLUETOOTH_SCAN": "granted",
    });

    await expect(ensureAndroidBluetoothPermissions()).resolves.toBeUndefined();
    expect(mockRequestMultiple).toHaveBeenCalledWith([
      "android.permission.BLUETOOTH_CONNECT",
      "android.permission.BLUETOOTH_SCAN",
    ]);
  });

  it("throws a clear user-friendly error when BLUETOOTH_CONNECT is denied on Android 12+", async () => {
    const { ensureAndroidBluetoothPermissions } = await loadThermalPrinter();
    mockRequestMultiple.mockResolvedValueOnce({
      "android.permission.BLUETOOTH_CONNECT": "denied",
      "android.permission.BLUETOOTH_SCAN": "granted",
    });

    await expect(ensureAndroidBluetoothPermissions()).rejects.toThrow(
      /Bluetooth permission is required/i,
    );
  });

  it("includes AGP 7/8+ native patches and valid store PNG assets", () => {
    const mobileRoot = path.resolve(process.cwd(), "mobile");
    const btPatch = path.join(
      mobileRoot,
      "patches/react-native-bluetooth-classic+1.73.0-rc.17.patch",
    );
    const tcpPatch = path.join(
      mobileRoot,
      "patches/react-native-tcp-socket+6.4.3.patch",
    );

    expect(fs.existsSync(btPatch)).toBe(true);
    expect(fs.existsSync(tcpPatch)).toBe(true);
    expect(fs.readFileSync(tcpPatch, "utf8")).toContain(
      'namespace = "com.asterinet.react.tcpsocket"',
    );

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const file of [
      "icon.png",
      "adaptive-icon.png",
      "splash-icon.png",
      "notification-icon.png",
      "favicon.png",
    ]) {
      const buf = fs.readFileSync(path.join(mobileRoot, "assets", file));
      expect(buf.subarray(0, 8).equals(pngHeader)).toBe(true);
    }
  });

  it("wires Sales tab 2nd, Inventory tab 4th, custom HeaderBackButton, and TimePickerField in mobile settings", () => {
    const mobileRoot = path.resolve(process.cwd(), "mobile");
    const tabsLayout = fs.readFileSync(
      path.join(mobileRoot, "app/(tabs)/_layout.tsx"),
      "utf8",
    );
    const screenNames = Array.from(
      tabsLayout.matchAll(/<Tabs\.Screen\s+name="([^"]+)"/g),
    ).map((m) => m[1]);
    expect(screenNames).toEqual([
      "index",
      "sales",
      "scan",
      "inventory",
      "account",
    ]);

    const rootLayout = fs.readFileSync(
      path.join(mobileRoot, "app/_layout.tsx"),
      "utf8",
    );
    expect(rootLayout).toContain("headerBackVisible: false");
    expect(rootLayout).toContain("<HeaderBackButton");
    expect(rootLayout).toContain("unstable_headerLeftItems");
    expect(rootLayout).toContain("hidesSharedBackground: true");
    expect(rootLayout).not.toContain("headerBackTitle:");
    expect(rootLayout).toContain('redirectTo="sign-in"');
    expect(rootLayout).not.toContain('redirectTo="/sign-in"');

    const backButtonSrc = fs.readFileSync(
      path.join(mobileRoot, "src/components/ui/HeaderBackButton.tsx"),
      "utf8",
    );
    expect(backButtonSrc).toContain('pressed ? colors.accent : "transparent"');
    expect(backButtonSrc).toContain("android_ripple");
    expect(backButtonSrc).not.toContain("borderWidth");
    expect(backButtonSrc).not.toContain("colors.muted");

    const settingsSrc = fs.readFileSync(
      path.join(mobileRoot, "app/settings.tsx"),
      "utf8",
    );
    expect(settingsSrc).toContain("<TimePickerField");
    expect(settingsSrc).toContain("value={eodClosingTime}");
    expect(settingsSrc).toContain("value={businessOpeningTime}");
    expect(settingsSrc).toContain("value={businessClosingTime}");
    expect(settingsSrc).toContain("value={day.openTime}");
    expect(settingsSrc).toContain("value={day.closeTime}");
    // Confirm the 5 time fields are no longer plain <Input> elements
    expect(settingsSrc).not.toMatch(/<Input[\s\S]{0,120}value=\{eodClosingTime\}/);
    expect(settingsSrc).not.toMatch(/<Input[\s\S]{0,120}value=\{businessOpeningTime\}/);
    expect(settingsSrc).not.toMatch(/<Input[\s\S]{0,120}value=\{day\.openTime\}/);

    const timePickerSrc = fs.readFileSync(
      path.join(mobileRoot, "src/components/ui/TimePickerField.tsx"),
      "utf8",
    );
    expect(timePickerSrc).toContain("@react-native-community/datetimepicker");
    expect(timePickerSrc).toContain("DateTimePickerAndroid.open");
    expect(timePickerSrc).toContain('mode="time"');

    const mobilePkg = JSON.parse(
      fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    expect(mobilePkg.dependencies?.["@react-native-community/datetimepicker"]).toBeTruthy();
  });
});

