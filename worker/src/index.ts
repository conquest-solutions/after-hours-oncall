import type { Env } from "./env";
import { sweep } from "./sweep";
import { postSlack } from "./slack";
import { Pbx } from "./pbx";

/** Names of settings the sweep can't run without; a placeholder or empty value counts as missing. */
export function missingConfig(env: Env): string[] {
  const need: (keyof Env)[] = [
    "PBX_CLIENT_ID", "PBX_CLIENT_SECRET", "ACCELO_DEPLOYMENT", "ACCELO_CLIENT_ID",
    "ACCELO_CLIENT_SECRET",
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
    // Can the Worker read the PBX? POST /pbx-check with the same Bearer token. Read-only.
    if (url.pathname === "/pbx-check" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      try {
        const recs = await new Pbx(env).agentRecordings(new Date(Date.now() - 6 * 3600_000));
        return Response.json({ ok: true, recordingsLast6h: recs.length });
      } catch (e) {
        return Response.json({ ok: false, error: String(e) }, { status: 502 });
      }
    }

    // Latest agent calls with transcript and call-log legs, for checking test calls. Read-only.
    // POST /recent?n=2 with the same Bearer token.
    if (url.pathname === "/recent" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const n = Math.min(Number(url.searchParams.get("n") ?? "1") || 1, 5);
      const pbx = new Pbx(env);
      const recs = (await pbx.agentRecordings(new Date(Date.now() - 6 * 3600_000))).slice(-n);
      const out = [];
      for (const r of recs) {
        const start = new Date(r.StartTime ?? Date.now());
        const legs = r.FromCallerNumber
          ? await pbx.segmentsFrom(r.FromCallerNumber, new Date(start.getTime() - 60_000), new Date(start.getTime() + 45 * 60_000))
          : [];
        out.push({ ...r, legs });
      }
      const target = url.searchParams.get("target");
      if (target && /^\d{3,4}$/.test(target)) {
        return Response.json({ calls: out, target: await pbx.userStatus(target) });
      }
      return Response.json(out);
    }

    // One clearly marked test post to the Slack channel: POST /test-slack with the same Bearer token.
    if (url.pathname === "/test-slack" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      if (!env.SLACK_WEBHOOK_URL) return Response.json({ error: "SLACK_WEBHOOK_URL is not set" }, { status: 503 });
      await postSlack(env.SLACK_WEBHOOK_URL, {
        text: ":white_check_mark: *Test only:* the after-hours alert Worker can post to this channel. No action needed.",
      });
      return Response.json({ ok: true });
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
