// Worker entrypoint. Serves /v1/mt5/* and delegates everything else (including the cron handler and the
// MarketFeedCoordinator Durable Object) to the unchanged index.ts worker.
import base from "./index.js";
import { handleMt5 } from "./mt5-routes.js";
import type { Mt5Env } from "./mt5.js";

export { MarketFeedCoordinator } from "./index.js";

type BaseEnv = Parameters<NonNullable<typeof base.fetch>>[1];
type WorkerEnv = BaseEnv & Mt5Env;

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v1/mt5/")) {
      try {
        return await handleMt5(request, env, url);
      } catch {
        return Response.json({ error: "internal_error" }, { status: 500, headers: { "cache-control": "no-store" } });
      }
    }
    return base.fetch!(request, env, ctx);
  },
  async scheduled(controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    // Preserve the ExecutionContext used by index.ts's waitUntil-based cron coordinator.
    const scheduled = base.scheduled as unknown as (controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext) => Promise<void>;
    await scheduled(controller, env, ctx);
  },
} satisfies ExportedHandler<WorkerEnv>;
