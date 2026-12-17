import { instrument, reportFailure, sentryDsn, type Stage } from "./sentry";
import type { Env } from "./env";
import { sweep } from "./sweep";
import { postSlack } from "./slack";
import { reportChecks, runChecks } from "./health";
import { Pbx } from "./pbx";
import { shiftStartNotice, shiftStartTest } from "./shiftNotice";
import { syncHub } from "./hub";
import { applyPromptMode, morningReminder } from "./overnight";
import { savedShifts } from "./shiftNotice";
import { shiftAt, shifts, type ScheduleEntry } from "./schedule";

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

export default instrument({
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const minute = new Date(event.scheduledTime).getUTCMinutes();
    const jobs: Promise<void>[] = [];
    function start(work: Promise<unknown>, stage: Stage, bestEffort = false) {
      const job = work.then(() => undefined, (e) => {
        reportFailure(stage);
        if (!bestEffort) throw e;
        console.log(JSON.stringify({ event: stage, error: String(e) }));
      });
      // Preserve Cloudflare's original waitUntil rejection semantics for sweep and checks.
      ctx.waitUntil(job);
      jobs.push(job);
    }

    const missing = missingConfig(env);
    if (missing.length) {
      reportFailure("not_configured");
      console.log(JSON.stringify({ event: "not_configured", missing }));
    } else {
      start(sweep(env), "sweep_failed");
      // Overnight mode: swap the AI agent's version at 9 PM / 8 AM ET (9 AM on weekends and holidays); reminder of overnight emergencies when overnight ends.
      start(savedShifts(env).then((s) => applyPromptMode(env, s)), "prompt_swap_error", true);
      start(savedShifts(env).then((s) => morningReminder(env, new Date(), s)), "morning_reminder_error", true);
      start(shiftStartNotice(env), "shift_notice_failed", true);
      if (minute % 10 === 3) start(syncHub(env), "hub_sync_error", true);
    }
    if (minute % 5 === 0) start(runChecks(env).then((c) => reportChecks(env, c)), "checks_failed");

    // Keep the SDK scope open until even the slowest sibling has reported.
    if (sentryDsn(env)) await Promise.allSettled(jobs);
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
        reportFailure("pbx_check_failed");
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
    // The Google Sheet is retired: the schedule comes from the Hub. The sheet's old Apps Script may still post here
    // hourly; accept and ignore it (200), or its watchdog emails on every non-200. It still gets the sweep time, so
    // it keeps emailing only if the Worker's cron really stops.
    if (url.pathname === "/schedule" && req.method === "POST") {
      const sweepRaw = await env.STATE.get("health:sweep");
      return Response.json({
        ok: true,
        ignored: "The on-call schedule now comes from the Conquest Hub; the sheet is no longer read.",
        health: { sweepAt: sweepRaw ? JSON.parse(sweepRaw).at : null },
      });
    }

    // Read the Hub now (instead of waiting up to 10 minutes): POST /schedule/sync with the RUN_TOKEN.
    if (url.pathname === "/schedule/sync" && req.method === "POST") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      return Response.json({ ok: true, hub: await syncHub(env) });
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
        reportFailure("shift_test_failed");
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

    // What the Worker has from the Hub: GET /schedule with "Authorization: Bearer <RUN_TOKEN>".
    if (url.pathname === "/schedule" && req.method === "GET") {
      if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const raw = await env.STATE.get("schedule");
      if (!raw) return Response.json({ ok: false, error: "nothing read from the Hub yet" }, { status: 404 });
      const saved = JSON.parse(raw) as { entries: ScheduleEntry[] } & Record<string, unknown>;
      const all = shifts(saved.entries);
      const today = new Date().toISOString().slice(0, 10);
      return Response.json({
        ...saved,
        entries: undefined,
        rawTabs: undefined,
        gaps: undefined,
        tabs: undefined,
        onCallNow: shiftAt(all, new Date()),
        nextShifts: all.filter((s) => s.date >= today).slice(0, 6),
        hub: JSON.parse((await env.STATE.get("hub:probe")) ?? "null"),
      });
    }

    return new Response("not found", { status: 404 });
  },
});
