interface Env {
  DB: D1Database;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({
        service: "jp-sigma-fx-api",
        status: "ok",
        execution: "demo-only",
      });
    }

    if (url.pathname === "/ready" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1").first();
        return Response.json({ status: "ready", database: "connected" });
      } catch {
        return Response.json(
          { status: "not_ready", database: "unavailable" },
          { status: 503 },
        );
      }
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
