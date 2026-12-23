import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import db from "@/db/knex";
import { createUserSession, ensureAuthSchema, registerWorkspaceAccount } from "@/lib/auth";
import {
  buildDailyReportDto,
  buildSalesReportDto,
  getDateRangeStartIso,
  normalizeUtcTimestamp,
  parseUtcTimestamp,
} from "@/lib/mobile-api";
import { ensureSecuritySchema } from "@/lib/security";
import { GET as dashboardTodayGet } from "@/app/api/mobile/v1/dashboard/today/route";
import { GET as salesListGet } from "@/app/api/mobile/v1/sales/route";
import { generateId } from "@/utils/generator";
import { parseUtcTimestamp as parseMobileUtcTimestamp } from "../mobile/src/utils/formatters";

vi.mock("../mobile/src/utils/productImage", () => ({
  inferProductImageUploadMeta: vi.fn((uri: string) => ({
    mimeType: uri.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
    fileName: uri.toLowerCase().endsWith(".png") ? "photo.png" : "photo.jpg",
  })),
}));

async function loadHttpAdapter() {
  const spec = ["..", "mobile", "src", "api", "httpAdapter"].join("/");
  return (await import(spec)) as {
    ApiError: new (
      message: string,
      status?: number,
      options?: {
        category?: string;
        code?: string;
        retryable?: boolean;
        requiresSignIn?: boolean;
      },
    ) => Error & {
      status: number;
      code?: string;
      category: string;
      retryable: boolean;
      requiresSignIn: boolean;
    };
    HttpApiClient: new (config: {
      baseUrl?: string;
      getAccessToken: () => string | null;
      onUnauthorized?: () => void;
    }) => {
      getCategories: () => Promise<string[]>;
      uploadProductImage: (localUri: string) => Promise<string>;
      rawRequest: <T>(
        path: string,
        init?: RequestInit & { timeoutMs?: number },
      ) => Promise<T>;
    };
  };
}

function toSqliteSpaceUtc(date: Date): string {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

describe("Web/mobile timestamp normalization and today sales sync visibility", () => {
  let tenantId = "";
  let userId = "";
  let token = "";
  let customerId = "";
  let productId = "";

  beforeAll(async () => {
    await ensureAuthSchema();
    await ensureSecuritySchema();

    const suffix = generateId("ts").slice(-8);
    const reg = await registerWorkspaceAccount({
      storeName: `Sync Time Store ${suffix}`,
      slug: `sync-time-${suffix}`,
      username: `syncowner_${suffix}`,
      email: `syncowner_${suffix}@example.com`,
      password: "Password123!",
    });

    tenantId = reg.tenant.id;
    userId = reg.user.id;
    token = await createUserSession({
      userId,
      tenantId,
      tenantSlug: reg.tenant.slug,
      username: reg.user.username,
      role: "admin",
    });

    const catId = generateId("cat");
    const nowIso = new Date().toISOString();
    await db("product_categories").insert({
      id: catId,
      tenant_id: tenantId,
      user_id: userId,
      name: "Beverages",
      is_active: 1,
      created_at: nowIso,
      updated_at: nowIso,
    });

    productId = generateId("prd");
    await db("products").insert({
      id: productId,
      tenant_id: tenantId,
      user_id: userId,
      category_id: catId,
      name: "Mineral Water 500ml",
      cost_price: 2,
      unit_price: 5,
      stock_quantity: 100,
      low_stock_threshold: 5,
      is_active: 1,
      created_at: nowIso,
      updated_at: nowIso,
    });

    customerId = generateId("cus");
    await db("customers").insert({
      id: customerId,
      tenant_id: tenantId,
      user_id: userId,
      name: "Walk-in Customer",
      created_at: nowIso,
      updated_at: nowIso,
    });
  });

  it("parses space-formatted SQLite UTC timestamps accurately on server and mobile", () => {
    const spaceTs = "2026-11-27 14:30:15";
    const parsedServer = parseUtcTimestamp(spaceTs);
    const parsedMobile = parseMobileUtcTimestamp(spaceTs);

    expect(parsedServer?.toISOString()).toBe("2026-11-27T14:30:15.000Z");
    expect(parsedMobile?.toISOString()).toBe("2026-11-27T14:30:15.000Z");
    expect(normalizeUtcTimestamp(spaceTs)).toBe("2026-11-27T14:30:15.000Z");

    const isoStart = getDateRangeStartIso("today", 0);
    expect(isoStart).toMatch(/T00:00:00\.000Z$/);
  });

  it("includes space-formatted web sales from today in mobile sales, dashboard, and report endpoints", async () => {
    const now = new Date();
    const olderMobileSaleTime = new Date(now.getTime() - 20 * 60 * 1000);
    const newerWebSaleTime = new Date(now.getTime() - 5 * 60 * 1000);

    const mobileSaleId = generateId("sal");
    const webSaleId = generateId("sal");

    await db("sales").insert([
      {
        id: mobileSaleId,
        tenant_id: tenantId,
        user_id: userId,
        customer_id: customerId,
        receipt_number: `MOB-${mobileSaleId.slice(-6)}`,
        date: olderMobileSaleTime.toISOString(),
        details: JSON.stringify({ amountPaid: 10 }),
        total_amount: 10,
        payment_mode: "cash",
        status: "completed",
        created_at: olderMobileSaleTime.toISOString(),
        updated_at: olderMobileSaleTime.toISOString(),
      },
      {
        id: webSaleId,
        tenant_id: tenantId,
        user_id: userId,
        customer_id: customerId,
        receipt_number: `WEB-${webSaleId.slice(-6)}`,
        date: toSqliteSpaceUtc(newerWebSaleTime),
        details: JSON.stringify({ amountPaid: 25 }),
        total_amount: 25,
        payment_mode: "cash",
        status: "completed",
        created_at: toSqliteSpaceUtc(newerWebSaleTime),
        updated_at: toSqliteSpaceUtc(newerWebSaleTime),
      },
    ]);

    await db("sale_items").insert([
      {
        id: generateId("si"),
        tenant_id: tenantId,
        sales_id: mobileSaleId,
        product_id: productId,
        quantity: 2,
        unit_price: 5,
        created_at: olderMobileSaleTime.toISOString(),
        updated_at: olderMobileSaleTime.toISOString(),
      },
      {
        id: generateId("si"),
        tenant_id: tenantId,
        sales_id: webSaleId,
        product_id: productId,
        quantity: 5,
        unit_price: 5,
        created_at: toSqliteSpaceUtc(newerWebSaleTime),
        updated_at: toSqliteSpaceUtc(newerWebSaleTime),
      },
    ]);

    const tzOffsetMinutes = now.getTimezoneOffset();

    const salesReq = new Request(
      `http://localhost:3000/api/mobile/v1/sales?dateRange=today&tzOffsetMinutes=${tzOffsetMinutes}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const salesRes = await salesListGet(salesReq);
    expect(salesRes.status).toBe(200);
    const salesJson = (await salesRes.json()) as Array<{
      id: string;
      saleDate: string;
      totalAmount: number;
    }>;

    const returnedIds = salesJson.map((s) => s.id);
    expect(returnedIds).toContain(webSaleId);
    expect(returnedIds).toContain(mobileSaleId);
    // Newer web sale must sort ahead of older mobile sale despite SQLite space vs 'T'
    expect(returnedIds.indexOf(webSaleId)).toBeLessThan(
      returnedIds.indexOf(mobileSaleId),
    );
    const returnedWeb = salesJson.find((s) => s.id === webSaleId);
    expect(returnedWeb?.saleDate).toMatch(/T.*Z$/);

    const dashReq = new Request(
      `http://localhost:3000/api/mobile/v1/dashboard/today?tzOffsetMinutes=${tzOffsetMinutes}`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const dashRes = await dashboardTodayGet(dashReq);
    expect(dashRes.status).toBe(200);
    const dashJson = (await dashRes.json()) as {
      kpis: {
        todayOrders: number;
        todayRevenue: number;
      };
    };
    expect(dashJson.kpis.todayOrders).toBe(2);
    expect(dashJson.kpis.todayRevenue).toBe(35);

    const report = await buildSalesReportDto(
      tenantId,
      "today",
      undefined,
      tzOffsetMinutes,
    );
    expect(report.completedCount).toBe(2);
    expect(report.grossRevenue).toBe(35);

    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    const daily = await buildDailyReportDto(
      tenantId,
      `${y}-${m}-${d}`,
      undefined,
      tzOffsetMinutes,
    );
    expect(daily.totalTransactions).toBe(2);
    expect(daily.grossRevenue).toBe(35);
  });
});

describe("HttpApiClient category & mobile upload fixes", () => {
  const originalFetch = globalThis.fetch;
  const originalXhr = globalThis.XMLHttpRequest;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXhr;
  });

  it("always prepends 'All' once in HttpApiClient.getCategories()", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify(["all", "Beverages", "All Categories", "Snacks"]),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    ) as unknown as typeof fetch;

    const { HttpApiClient } = await loadHttpAdapter();
    const client = new HttpApiClient({
      baseUrl: "https://store.example.com",
      getAccessToken: () => "tok",
    });

    const categories = await client.getCategories();
    expect(categories).toEqual(["All", "Beverages", "Snacks"]);
  });

  it("uploads native images via XMLHttpRequest to avoid fetch Unsupported FormDataPart error", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const captured: {
      method?: string;
      url?: string;
      headers: Record<string, string>;
      body?: unknown;
    } = { headers: {} };

    class MockXMLHttpRequest {
      status = 201;
      timeout = 0;
      responseText = JSON.stringify({
        success: true,
        downloadURL: "/images/products/uploaded.webp",
      });
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;

      open(method: string, url: string) {
        captured.method = method;
        captured.url = url;
      }

      setRequestHeader(key: string, value: string) {
        captured.headers[key] = value;
      }

      send(body: unknown) {
        captured.body = body;
        this.onload?.();
      }
    }

    globalThis.XMLHttpRequest =
      MockXMLHttpRequest as unknown as typeof XMLHttpRequest;

    const { HttpApiClient } = await loadHttpAdapter();
    const client = new HttpApiClient({
      baseUrl: "https://store.example.com",
      getAccessToken: () => "secret-token",
    });

    const url = await client.uploadProductImage("/var/mobile/Containers/photo.jpg");
    expect(url).toBe("/images/products/uploaded.webp");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(captured.method).toBe("POST");
    expect(captured.url).toBe("https://store.example.com/api/upload");
    expect(captured.headers.Authorization).toBe("Bearer secret-token");
    expect(captured.body).toBeInstanceOf(FormData);
  });

  it("classifies FormDataPart fetch errors as validation ApiError(400) instead of NETWORK_ERROR", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(
        new Error("Unsupported FormDataPart implementation"),
      ) as unknown as typeof fetch;

    const { ApiError, HttpApiClient } = await loadHttpAdapter();
    const client = new HttpApiClient({
      baseUrl: "https://store.example.com",
      getAccessToken: () => "secret-token",
    });

    let caught: unknown;
    try {
      await client.rawRequest("/api/upload", { method: "POST" });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toMatchObject({
      status: 400,
      category: "validation",
      code: "BAD_REQUEST",
      retryable: false,
    });
  });
});
