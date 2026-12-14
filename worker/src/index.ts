import type { Env } from "./env";
import { sweep } from "./sweep";

/** Names of settings the sweep can't run without; a placeholder or empty value counts as missing. */
export function missingConfig(env: Env): string[] {
  const need: (keyof Env)[] = [
    "PBX_CLIENT_ID", "PBX_CLIENT_SECRET", "ACCELO_DEPLOYMENT", "ACCELO_CLIENT_ID",
    "ACCELO_CLIENT_SECRET", "ANTHROPIC_API_KEY",
  ];
  return need.filter((k) => {
    const v = String(env[k] ?? "");
    return !v || v.startsWith("REPLACE_WITH_");
  });
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const missing = missingConfig(env);
    if (missing.length) {
      console.log(JSON.stringify({ event: "not_configured", missing }));
      return;
    }
    ctx.waitUntil(sweep(env).then(() => undefined));
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/health") {
      const missing = missingConfig(env);
      return Response.json({ ok: missing.length === 0, dryRun: env.DRY_RUN !== "0", missing });
    }

    // Manual run for testing: POST /run with "Authorization: Bearer <RUN_TOKEN>".
    // Honors DRY_RUN like the cron does.
    if (url.pathname === "/run" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const missing = missingConfig(env);
      if (missing.length) return Response.json({ error: "not configured", missing }, { status: 503 });
      return Response.json(await sweep(env));
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
