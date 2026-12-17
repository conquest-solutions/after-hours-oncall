import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/cloudflare";
import type { Env } from "../src/env";
import worker from "../src/index";
import { instrument, reportFailure, scrubEvent } from "../src/sentry";
import { reportRaw } from "../src/health";
import { Accelo } from "../src/accelo";
import * as sweep from "../src/sweep";
import * as health from "../src/health";
import * as shift from "../src/shiftNotice";
import * as overnight from "../src/overnight";

vi.mock("@sentry/cloudflare", async (load) => {
  const sdk = await load<typeof Sentry>();
  return { ...sdk, flush: vi.fn(sdk.flush), captureCheckIn: vi.fn(sdk.captureCheckIn) };
});

const privateText = "Fake Caller +1 (202) 555-0123 help with payroll Accelo-key Twilio-key Slack-key PagerDuty-key Telnyx-key";
const endpoint = new URL("https://sentry.invalid/1");
endpoint.username = "123abc";
const env = {
  SENTRY_DSN: endpoint.href,
  PBX_CLIENT_ID: "test", PBX_CLIENT_SECRET: "test", ACCELO_DEPLOYMENT: "test",
  ACCELO_CLIENT_ID: "test", ACCELO_CLIENT_SECRET: "test", RUN_TOKEN: "private-token",
  STATE: { get: async () => null, put: async () => {}, delete: async () => {} },
} as unknown as Env;
const event = (minute: number) => ({
  scheduledTime: Date.UTC(2026, 11, 17, 5, minute), cron: "* * * * *", noRetry() {},
});
function context() {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil(p: Promise<unknown>) {
    pending.push(p);
    void p.catch(() => {}); // Cloudflare observes these independently of the handler.
  } } as ExecutionContext;
  return { ctx, drain: () => Promise.all(pending) };
}

// Exercise the real Cloudflare client, event processors and wire format. No network.
let sent: string[];
const payloads = () => sent.map((wire) => JSON.parse(wire.split("\n")[2]));
const stages = () => payloads().flatMap((p) => p.tags?.stage ?? []);
const beats = () => payloads().filter((p) => p.monitor_slug);
beforeEach(() => {
  sent = [];
  vi.clearAllMocks();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://sentry.invalid/")) throw new Error(privateText);
    sent.push(String(init.body));
    return new Response("{}");
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function jobs() {
  vi.spyOn(sweep, "sweep").mockResolvedValue([]);
  vi.spyOn(health, "runChecks").mockResolvedValue([]);
  vi.spyOn(overnight, "applyPromptMode").mockResolvedValue({ action: "off", mode: "day" });
  vi.spyOn(overnight, "morningReminder").mockResolvedValue(null);
  vi.spyOn(shift, "shiftStartNotice").mockResolvedValue(null);
}

describe("Worker telemetry", () => {
  it("leaves both handlers dormant without a DSN and still runs the jobs", async () => {
    jobs();
    vi.mocked(shift.shiftStartNotice).mockRejectedValue(new Error(privateText));
    const { ctx, drain } = context();
    const off = { ...env, SENTRY_DSN: undefined };
    await worker.scheduled(event(0), off, ctx);
    expect((await worker.fetch(new Request("https://example.org/health"), off, ctx)).status).toBe(200);
    await drain();
    expect(sweep.sweep).toHaveBeenCalledOnce();
    expect(health.runChecks).toHaveBeenCalledOnce();
    expect(Sentry.captureCheckIn).not.toHaveBeenCalled();
    expect(Sentry.flush).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("keeps malformed DSNs out of the SDK and logs", async () => {
    jobs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx, drain } = context();
    await worker.scheduled(event(0), { ...env, SENTRY_DSN: privateText }, ctx);
    await drain();
    expect(sweep.sweep).toHaveBeenCalledOnce();
    expect(warn.mock.calls).toEqual([["Invalid Sentry configuration"]]);
    expect(error).not.toHaveBeenCalled();
    expect(Sentry.captureCheckIn).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("bypasses Sentry for a non-string binding on both entry points", async () => {
    jobs();
    const get = vi.fn();
    const invalid = { ...env, SENTRY_DSN: { get } } as unknown as Env;
    const { ctx, drain } = context();
    await worker.scheduled(event(0), invalid, ctx);
    expect((await worker.fetch(new Request("https://example.org/health"), invalid, ctx)).status).toBe(200);
    await drain();
    expect(sweep.sweep).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("logs only a fixed diagnostic for rejected and non-2xx deliveries", async () => {
    jobs();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error(privateText))
      .mockResolvedValueOnce(new Response(privateText, { status: 403 })));
    const { ctx, drain } = context();
    await worker.scheduled(event(0), env, ctx);
    await drain();
    expect(warn.mock.calls).toEqual([["Sentry delivery failed"], ["Sentry delivery failed"]]);
    expect(sweep.sweep).toHaveBeenCalledOnce();
    expect(Sentry.captureCheckIn).toHaveBeenCalledTimes(2);
  });

  it("rebuilds errors exclusively from known stages", () => {
    const clean = scrubEvent({
      type: undefined, event_id: privateText, message: privateText, user: { username: privateText },
      tags: { stage: privateText }, extra: { caller: privateText }, contexts: { secret: { privateText } },
      breadcrumbs: [{ message: privateText }], exception: { values: [{ type: privateText, value: privateText }] },
      request: { url: privateText, headers: { Authorization: privateText }, data: privateText },
    });
    expect(clean).toEqual({
      level: "error", message: "after-hours-oncall: fetch_failed",
      fingerprint: ["after-hours-oncall", "fetch_failed"], tags: { stage: "fetch_failed" },
    });
  });

  it("scrubs the actual fetch envelope including attachments, trace baggage and request data", async () => {
    const { ctx, drain } = context();
    vi.spyOn(sweep, "sweep").mockImplementation(async () => {
      Sentry.getCurrentScope().addAttachment({ filename: "private-file", data: privateText });
      throw new Error(privateText);
    });
    const req = new Request("https://example.org/run?caller=private-query", {
      method: "POST", body: "private-body", headers: {
        authorization: "Bearer private-token", "sentry-trace": "a".repeat(32) + "-" + "b".repeat(16) + "-1",
        baggage: "sentry-transaction=private-trace,sentry-public_key=123abc",
      },
    });
    await expect(worker.fetch(req, env, ctx)).rejects.toThrow(privateText);
    await drain();
    expect(stages()).toEqual(["fetch_failed"]);
    expect(sent.join("")).not.toMatch(/private-|Fake Caller|555-0123|payroll|key\b|attachment|authorization/i);
  });

  it("reports a caught fetch failure while keeping the response", async () => {
    const { ctx, drain } = context();
    const response = await worker.fetch(new Request("https://example.org/shift-notice/test", {
      method: "POST", headers: { authorization: "Bearer private-token" },
    }), env, ctx);
    await drain();
    expect(response.status).toBe(500);
    expect(stages()).toEqual(["shift_test_failed"]);
  });

  it("reports off-hour sweep and best-effort failures, preserving the rejected waitUntil", async () => {
    jobs();
    vi.mocked(sweep.sweep).mockRejectedValue(new Error(privateText));
    vi.mocked(shift.shiftStartNotice).mockRejectedValue(new Error(privateText));
    const { ctx, drain } = context();
    await worker.scheduled(event(7), env, ctx);
    await expect(drain()).rejects.toThrow(privateText);
    expect(stages().sort()).toEqual(["shift_notice_failed", "sweep_failed"]);
    expect(beats()).toEqual([]);
    expect(health.runChecks).not.toHaveBeenCalled();
  });

  it("pairs the hourly heartbeat by scheduled UTC time, even if the first flush rejects", async () => {
    jobs();
    vi.mocked(Sentry.flush).mockRejectedValueOnce(new Error(privateText));
    const { ctx, drain } = context();
    await worker.scheduled(event(0), env, ctx);
    await drain();
    expect(Sentry.flush).toHaveBeenCalledTimes(2);
    expect(Sentry.flush).toHaveBeenCalledWith(5000);
    expect(beats()).toHaveLength(2);
    expect(beats()[0]).toMatchObject({ status: "in_progress", monitor_slug: "after-hours-oncall-hourly",
      monitor_config: { schedule: { type: "crontab", value: "0 * * * *" }, timezone: "UTC" } });
    expect(beats()[0].check_in_id).toMatch(/^[a-f0-9]{32}$/);
    expect(beats()[1]).toMatchObject({ status: "ok", check_in_id: beats()[0].check_in_id });
  });

  it("keeps concurrent runs isolated and waits for a late rejection before closing", async () => {
    jobs();
    const first = context();
    const second = context();
    let fail!: (e: Error) => void;
    const later = new Promise<never>((_, reject) => { fail = reject; });
    vi.mocked(shift.shiftStartNotice).mockReturnValueOnce(later);
    const pending = worker.scheduled(event(0), env, first.ctx);
    await worker.scheduled(event(0), env, second.ctx);
    await second.drain();
    expect(beats().map((p) => p.status).sort()).toEqual(["in_progress", "in_progress", "ok"]);
    fail(new Error(privateText));
    await pending;
    await first.drain();
    const end = beats().filter((p) => p.status !== "in_progress");
    expect(end.map((p) => p.status)).toEqual(["ok", "error"]);
    expect(end[0].check_in_id).not.toBe(end[1].check_in_id);
    expect(stages()).toEqual(["shift_notice_failed"]);
  });

  it("still runs the sweep if the SDK fails to start a check-in", async () => {
    jobs();
    vi.mocked(Sentry.captureCheckIn).mockImplementationOnce(() => { throw new Error(privateText); });
    const { ctx, drain } = context();
    await worker.scheduled(event(0), env, ctx);
    await drain();
    expect(sweep.sweep).toHaveBeenCalledOnce();
    expect(Sentry.captureCheckIn).toHaveBeenCalledOnce();
    expect(beats()).toEqual([]);
  });

  it("waits for a late Slack and Accelo fallback failure and bounds repeated captures", async () => {
    jobs();
    vi.spyOn(Accelo.prototype, "createIssue").mockRejectedValue(new Error(privateText));
    vi.mocked(overnight.morningReminder).mockImplementation(async (e) => {
      for (let i = 0; i < 50; i++) reportFailure("recording_failed");
      await reportRaw(e, privateText);
      return null;
    });
    const { ctx, drain } = context();
    await worker.scheduled(event(0), env, ctx);
    await drain();
    expect(stages()).toEqual(["recording_failed", "slack_failed", "alert_fallback_failed"]);
    expect(beats().map((p) => p.status)).toEqual(["in_progress", "error"]);
    expect(sent.join("")).not.toContain(privateText);
  });

  it("captures real caught sweep and Hub errors on a non-heartbeat minute", async () => {
    const { ctx, drain } = context();
    await worker.scheduled(event(3), { ...env, HUB_API_KEY: "test", PROMPT_SWAP: "off" }, ctx);
    await drain();
    expect(stages().sort()).toEqual(["hub_sync_error", "sweep_failed"]);
    expect(beats()).toEqual([]);
  });

  it("does not turn failed configuration or health checks green", async () => {
    const { ctx, drain } = context();
    await worker.scheduled(event(0), { ...env, PBX_CLIENT_SECRET: "" }, ctx);
    await drain();
    expect(stages()).toEqual(["not_configured", "health_failed"]);
    expect(beats().map((p) => p.status)).toEqual(["in_progress", "error"]);
  });

  it("preserves thrown failures and closes the heartbeat when work rejects", async () => {
    const { ctx, drain } = context();
    const broken = instrument({ fetch: worker.fetch, async scheduled() { throw new Error(privateText); } });
    await expect(broken.scheduled(event(0), env, ctx)).rejects.toThrow(privateText);
    await drain();
    expect(stages()).toEqual(["scheduled_failed"]);
    expect(beats().map((p) => p.status)).toEqual(["in_progress", "error"]);
  });
});
