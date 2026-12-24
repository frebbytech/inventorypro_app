/**
 * Time the pages and phone requests of a running server on a load-test database.
 *
 *   npx tsx scripts/load-test/measure.ts [address] [runs] [tills selling at once]
 *
 * Never point this at the real shops: it records sales.
 */
import { randomUUID } from "node:crypto";

const [address = "http://127.0.0.1:3200", runs = "5", tills = "10"] = process.argv.slice(2);
const PASSWORD = "load-test-only-1";
const TIMEOUT_MS = 60_000;

/** The slowest of the usual requests: 95 of 100 have to be faster than this. */
const LIMIT_MS: Record<string, number> = { "Save a sale": 1000 };
const DEFAULT_LIMIT_MS = 2000;

const VIEWS: Record<string, string> = {
  "Admin dashboard": "/admin",
  "Sell screen": "/sales",
  "Sales summary": "/admin/summary",
  "Sales summary, search": "/admin/summary?q=Customer%2012",
  "Employee report": "/admin/summary/employees",
  Products: "/admin/product",
  Customers: "/admin/customer",
  Inventory: "/admin/inventory",
  Logs: "/logs",
  "Phone: dashboard": "/api/mobile/v1/dashboard/today",
  "Phone: sales": "/api/mobile/v1/sales",
  "Phone: sales report": "/api/mobile/v1/sales/report",
  "Phone: products": "/api/mobile/v1/products",
  "Phone: first download": "/api/mobile/v1/sync/bootstrap",
};

async function signIn(shop: number): Promise<string> {
  const response = await fetch(`${address}/api/mobile/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: `owner${shop}`, username: `owner${shop}`, password: PASSWORD }),
  });
  const body = await response.json();
  if (!body.token) throw new Error(`Could not sign in: ${JSON.stringify(body)}`);
  return body.token;
}

async function time(run: () => Promise<Response>): Promise<{ ms: number; bytes: number }> {
  const start = performance.now();
  const response = await run();
  const body = await response.arrayBuffer();
  if (!response.ok || response.redirected) {
    throw new Error(`${response.status} ${response.url} ${new TextDecoder().decode(body).slice(0, 200)}`);
  }
  return { ms: performance.now() - start, bytes: body.byteLength };
}

const slow: string[] = [];
function report(name: string, results: { ms: number; bytes: number }[]): void {
  const sorted = results.map(({ ms }) => ms).sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
  const limit = LIMIT_MS[name] ?? DEFAULT_LIMIT_MS;
  if (at(0.95) > limit) slow.push(name);
  console.log(
    name.padEnd(24),
    `middle ${at(0.5).toFixed(0)} ms`.padEnd(18),
    `95% ${at(0.95).toFixed(0)} ms`.padEnd(16),
    `${(results[0].bytes / 1024).toFixed(0)} KB`,
  );
}

async function main(): Promise<void> {
  const token = await signIn(1);
  const headers = { authorization: `Bearer ${token}`, cookie: `auth_session=${token}` };

  for (const [name, path] of Object.entries(VIEWS)) {
    const results = [];
    try {
      for (let i = 0; i < Number(runs); i += 1) {
        const signal = AbortSignal.timeout(TIMEOUT_MS);
        results.push(await time(() => fetch(address + path, { headers, signal })));
      }
      report(name, results);
    } catch (error) {
      slow.push(name);
      console.log(name.padEnd(24), String(error));
    }
  }

  // Shops sell at the same moment, each till one sale after the other.
  const tokens = await Promise.all([1, 2, 3, 4, 5].map(signIn));
  const sales = await Promise.all(
    Array.from({ length: Number(tills) }, async (_, till) => {
      const shop = (till % tokens.length) + 1;
      const results = [];
      for (let i = 0; i < Number(runs) * 4; i += 1) {
        results.push(
          await time(() =>
            fetch(`${address}/api/mobile/v1/sales`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${tokens[shop - 1]}`,
                "x-idempotency-key": randomUUID(),
              },
              body: JSON.stringify({
                items: [{ productId: `p-${shop}-${till * 40 + i}`, quantity: 1 }],
                customerName: "Walk-in Customer",
                paymentMode: "cash",
                discountAmount: 0,
              }),
            }),
          ),
        );
      }
      return results;
    }),
  );
  report("Save a sale", sales.flat());

  if (slow.length > 0) {
    console.log(`\nToo slow or failed: ${slow.join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
