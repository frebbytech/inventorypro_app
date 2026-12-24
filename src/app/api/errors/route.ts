import { z } from "zod";
import { getClientAddress } from "@/lib/client-address";
import { recordError } from "@/lib/error-reports";
import { registerAttempt } from "@/lib/rate-limit";

const MAX_LENGTH = 10_000;
const PER_VISITOR = 20;
const IN_ALL = 300;

const reportSchema = z.object({
  source: z.enum(["web", "phone"]),
  place: z.string().max(500),
  name: z.string().max(100).optional(),
  message: z.string().max(2000),
  stack: z.string().max(8000).optional(),
  appVersion: z.string().max(40).optional(),
});

/** The website and the phone app report their crashes here, also before anyone has signed in. */
export async function POST(req: Request) {
  const done = new Response(null, { status: 204 });
  const text = await req.text();
  if (text.length > MAX_LENGTH) return done;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return done;
  }
  const report = reportSchema.safeParse(body);
  if (!report.success) return done;

  const address = await getClientAddress();
  const limits = [registerAttempt("error_report", "everyone", IN_ALL)];
  if (address) limits.push(registerAttempt("error_report", address, PER_VISITOR));
  if ((await Promise.all(limits)).some((limit) => !limit.allowed)) return done;

  const { source, place, name, message, stack, appVersion } = report.data;
  await recordError({ source, place, appVersion, error: { name, message, stack } });
  return done;
}
