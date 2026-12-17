/**
 * conquest-cbsi-relay: a separate Worker (wrangler.cbsi.jsonc) that runs only the CBSI relay
 * (answering-service tickets → Slack #it-team). It lives apart from the after-hours-oncall Worker
 * so deploying one never replaces or breaks the other. Logic is in ./cbsi.ts.
 */
import { Accelo } from "./accelo";
import { cbsiHealth, cbsiMissingConfig, cbsiPoster, relayCbsi, type CbsiDeps } from "./cbsi";
import type { Env } from "./env";

const deps = (env: Env): CbsiDeps => {
  const accelo = new Accelo(env);
  return { accelo, issuesSince: (s) => accelo.issuesSince(s), post: cbsiPoster(env) };
};

/** Constant-time string compare, for the webhook key. */
export function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const missing = cbsiMissingConfig(env);
    if (missing.length) {
      console.log(JSON.stringify({ job: "cbsi-relay", event: "not_configured", missing }));
      return;
    }
    ctx.waitUntil(relayCbsi(env, deps(env)).then(() => undefined));
  },

  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    // For an uptime monitor: 503 when no relay run has succeeded recently (cron stopped, Worker broken,
    // Accelo unreadable) or settings are missing. Shows only timestamps and setting names.
    if (url.pathname === "/health" || url.pathname === "/health/cbsi") {
      const h = await cbsiHealth(env);
      const missing = cbsiMissingConfig(env);
      const ok = h.ok && missing.length === 0;
      return Response.json({ ...h, ok, missing, dryRun: env.CBSI_RELAY_DRY_RUN !== "0" }, { status: ok ? 200 : 503 });
    }

    // Accelo create_issue webhook (what used to point at Pipedream). The body is ignored: a hit only makes
    // the relay poll Accelo now instead of at the next cron tick, so a forged call can't inject a message.
    // Accelo can't send headers, so the key is in the query string (?key=ACCELO_WEBHOOK_KEY).
    if (url.pathname === "/accelo/issue-created" && req.method === "POST") {
      if (!sameSecret(url.searchParams.get("key") ?? "", env.ACCELO_WEBHOOK_KEY ?? "")) {
        return new Response("unauthorized", { status: 401 });
      }
      if (!cbsiMissingConfig(env).length) ctx.waitUntil(relayCbsi(env, deps(env)).then(() => undefined));
      return new Response("ok");
    }

    // Manual run, with "Authorization: Bearer <RUN_TOKEN>". Honors CBSI_RELAY_DRY_RUN like the cron.
    if (url.pathname === "/run" && req.method === "POST") {
      if (!env.RUN_TOKEN || !sameSecret(req.headers.get("authorization") ?? "", `Bearer ${env.RUN_TOKEN}`)) {
        return new Response("unauthorized", { status: 401 });
      }
      const missing = cbsiMissingConfig(env);
      if (missing.length) return Response.json({ error: "not configured", missing }, { status: 503 });
      return Response.json(await relayCbsi(env, deps(env)));
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
