import type { Env } from "./env";
import { sweep } from "./sweep";
import { postSlack } from "./slack";
import { reportChecks, runChecks } from "./health";
import { Pbx } from "./pbx";
import { shiftStartNotice, shiftStartTest } from "./shiftNotice";
import { probeHub } from "./hub";
import { applyPromptMode, morningReminder } from "./overnight";
import { savedShifts } from "./shiftNotice";
import { parseTab, shiftAt, shifts, uncoveredWeekends, type ScheduleEntry } from "./schedule";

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
      if (new Date(_event.scheduledTime).getUTCMinutes() % 5 === 0) {
        ctx.waitUntil(runChecks(env).then((c) => reportChecks(env, c)).then(() => undefined));
      }
      return;
    }
    ctx.waitUntil(sweep(env).then(() => undefined));
    // Overnight mode: swap the AI agent's version at 10 PM / 8 AM ET; 8 AM reminder of overnight emergencies.
    ctx.waitUntil(savedShifts(env).then((s) => applyPromptMode(env, s)).then(() => undefined, (e) => console.log(JSON.stringify({ event: "prompt_swap_error", error: String(e) }))));
    ctx.waitUntil(morningReminder(env).then(() => undefined, (e) => console.log(JSON.stringify({ event: "morning_reminder_error", error: String(e) }))));
    ctx.waitUntil(shiftStartNotice(env).then(() => undefined, (e) => console.log(JSON.stringify({ event: "shift_notice_failed", error: String(e) }))));
    // Hourly: can the Worker read the Hub on-call schedule yet?
    if (new Date(_event.scheduledTime).getUTCMinutes() === 7) {
      ctx.waitUntil(probeHub(env).then(() => undefined, () => undefined));
    }
    // Health checks every 5 minutes.
    if (new Date(_event.scheduledTime).getUTCMinutes() % 5 === 0) {
      ctx.waitUntil(runChecks(env).then((c) => reportChecks(env, c)).then(() => undefined));
    }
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
    // The sheet's Apps Script sends its tabs here: {"tabs":[{"name":"2026","values":[[...],...]}]}.
    if (url.pathname === "/schedule" && req.method === "POST") {
      if (!env.SCHEDULE_TOKEN || req.headers.get("authorization") !== `Bearer ${env.SCHEDULE_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      if (Number(req.headers.get("content-length") ?? 0) > 500_000) return new Response("too large", { status: 413 });
      let body: { tabs?: { name?: unknown; values?: unknown }[] };
      try {
        body = await req.json();
      } catch {
        return Response.json({ ok: false, error: "body is not JSON" }, { status: 400 });
      }
      const tabs = (body.tabs ?? []).filter((t) => typeof t.name === "string" && Array.isArray(t.values));
      if (!tabs.length) return Response.json({ ok: false, error: "no tabs" }, { status: 400 });
      const entries: ScheduleEntry[] = [];
      const warnings: string[] = [];
      for (const t of tabs) {
        const p = parseTab(t.name as string, t.values as unknown[][]);
        entries.push(...p.entries);
        warnings.push(...p.warnings);
      }
      if (!entries.length) return Response.json({ ok: false, error: "no rows could be read", warnings }, { status: 422 });
      const all = shifts(entries);
      const years = [...new Set(tabs.map((t) => Number((/\d{4}/.exec(t.name as string) ?? [])[0])).filter(Boolean))];
      const gaps = years.flatMap((y) => uncoveredWeekends(all, y));
      const saved = { receivedAt: new Date().toISOString(), tabs: tabs.map((t) => t.name), entries, warnings, gaps, rawTabs: tabs };
      await env.STATE.put("schedule", JSON.stringify(saved));
      // The sheet's script also watches the Worker: it emails if the sweep looks stopped.
      const sweepRaw = await env.STATE.get("health:sweep");
      const failing = (await env.STATE.list({ prefix: "alert:" })).keys.map((k) => k.name.slice(6)).filter((n) => n !== "slack-down");
      return Response.json({
        ok: true, rows: entries.length, warnings, weekendsWithNoRow: gaps.length, onCallNow: shiftAt(all, new Date()),
        health: { sweepAt: sweepRaw ? JSON.parse(sweepRaw).at : null, failing },
      });
    }

    // Run the health checks without posting anything: GET /checks with "Authorization: Bearer <RUN_TOKEN>".
    // Test post of the shift-start Slack message: POST /shift-notice/test with the RUN_TOKEN.
    if (url.pathname === "/shift-notice/test" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      try {
        return Response.json({ ok: true, posted: await shiftStartTest(env) });
      } catch (e) {
        return Response.json({ ok: false, error: String(e) }, { status: 500 });
      }
    }

    if (url.pathname === "/checks" && req.method === "GET") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const checks = await runChecks(env);
      return Response.json({ ok: checks.every((c) => c.ok), checks });
    }

    // What the Worker has from the sheet: GET /schedule with "Authorization: Bearer <RUN_TOKEN>".
    if (url.pathname === "/schedule" && req.method === "GET") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const raw = await env.STATE.get("schedule");
      if (!raw) return Response.json({ ok: false, error: "nothing received from the sheet yet" }, { status: 404 });
      const saved = JSON.parse(raw) as { entries: ScheduleEntry[] } & Record<string, unknown>;
      const all = shifts(saved.entries);
      const today = new Date().toISOString().slice(0, 10);
      return Response.json({
        ...saved,
        entries: undefined,
        rawTabs: undefined,
        onCallNow: shiftAt(all, new Date()),
        nextShifts: all.filter((s) => s.date >= today).slice(0, 6),
        hub: JSON.parse((await env.STATE.get("hub:probe")) ?? "null"),
      });
    }

    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
