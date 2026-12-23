import "server-only";
import {
  readSyncEventsSince,
  subscribeTenantSync,
} from "@/lib/sync-bus";
import {
  enrichSyncEventsBatch,
  scopeSyncEventsForUser,
} from "@/lib/sync-delta";

export function createTenantSyncSseResponse(opts: {
  req: Request;
  tenantId: string;
  sinceCursor: number;
  userId: string;
  role: string;
}): Response {
  const encoder = new TextEncoder();
  let cleanupFn: (() => void) | null = null;
  const viewer = {
    userId: opts.userId,
    role: opts.role,
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let lastSentCursor = Math.max(0, Math.floor(opts.sinceCursor));
      let sending: Promise<void> = Promise.resolve();

      const sendFrame = (eventName: string, data: unknown, id?: number) => {
        if (closed) return;
        try {
          const lines: string[] = [];
          if (id !== undefined) lines.push(`id: ${id}`);
          lines.push(`event: ${eventName}`);
          lines.push(`data: ${JSON.stringify(data)}`);
          controller.enqueue(encoder.encode(`${lines.join("\n")}\n\n`));
        } catch {
          closed = true;
          cleanupFn?.();
        }
      };

      const sendEventsSinceLast = async () => {
        let hasMore = true;
        while (hasMore && !closed) {
          const page = await readSyncEventsSince(opts.tenantId, lastSentCursor);
          const visible = scopeSyncEventsForUser(
            await enrichSyncEventsBatch(opts.tenantId, page.events),
            viewer,
          );
          for (const dto of visible) sendFrame("sync", dto, dto.cursor);
          lastSentCursor = page.events.at(-1)?.cursor ?? lastSentCursor;
          hasMore = page.hasMore;
        }
      };

      // Always read from the database, in order. Another server may have saved events
      // that never reach this one, and sending only the newest would skip them.
      const queueSend = () => {
        sending = sending.then(sendEventsSinceLast).catch((err) => {
          console.error("[sse-stream] Could not send sync events:", err);
        });
      };

      const unsubscribe = subscribeTenantSync(opts.tenantId, queueSend);

      const heartbeat = setInterval(() => {
        if (closed) return;
        sendFrame("ping", { ts: Date.now(), cursor: lastSentCursor });
        queueSend();
      }, 20_000);

      cleanupFn = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      opts.req.signal.addEventListener("abort", () => {
        cleanupFn?.();
      });

      sending = sending
        .then(async () => {
          const start = await readSyncEventsSince(opts.tenantId, lastSentCursor, 1);
          sendFrame("connected", {
            tenantId: opts.tenantId,
            latestCursor: start.latestCursor,
            resetRequired:
              opts.sinceCursor > 0 &&
              start.oldestAvailableCursor > 1 &&
              opts.sinceCursor < start.oldestAvailableCursor - 1,
          });
          await sendEventsSinceLast();
        })
        .catch((err) => {
          console.error("[sse-stream] Sync replay failed:", err);
          sendFrame("error", {
            message: "Live sync was interrupted. Reconnecting...",
          });
        });
    },
    cancel() {
      cleanupFn?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
