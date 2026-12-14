import type { Env } from "./env";
import { sweep } from "./sweep";

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(sweep(env).then(() => undefined));
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/health") return new Response("ok");

    // Manual run for testing: POST /run with "Authorization: Bearer <RUN_TOKEN>".
    // Honors DRY_RUN like the cron does.
    if (url.pathname === "/run" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      return Response.json(await sweep(env));
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
