import { AsyncLocalStorage } from "node:async_hooks";
import * as Sentry from "@sentry/cloudflare";
import type { Env } from "./env";

// Only fixed operation names cross the boundary. Even provider exception types,
// stacks, URLs and "helpful" nested causes may contain caller or credential data.
const stages = [
  "not_configured", "sweep_failed", "recording_failed", "contact_failed", "ticket_slack_failed",
  "fallback_lookup_failed", "slack_failed", "alert_fallback_failed", "health_failed", "checks_failed",
  "prompt_swap_error", "prompt_refused", "morning_reminder_error", "standing_failed",
  "shift_notice_failed", "ring_group_failed", "statuses_failed", "hub_sync_error", "hub_clients_failed",
  "pbx_check_failed", "shift_test_failed",
] as const;
export type Stage = typeof stages[number];
const failures = new AsyncLocalStorage<Set<Stage>>();
const monitorSlug = "after-hours-oncall-hourly";

export function reportFailure(stage: Stage): void {
  const seen = failures.getStore();
  // One event per operation per invocation keeps a backlog of failed calls
  // from exhausting the SDK's 30-envelope buffer before the terminal check-in.
  if (!seen || seen.has(stage)) return;
  seen.add(stage);
  try {
    Sentry.captureEvent({ level: "error", tags: { stage } });
  } catch {
    console.warn("Sentry capture failed");
  }
}

export function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  const stage = stages.find((s) => s === event.tags?.stage)
    ?? (event.exception?.values?.[0]?.mechanism?.type === "auto.faas.cloudflare.scheduled"
      ? "scheduled_failed" : "fetch_failed");
  return {
    type: undefined,
    event_id: event.event_id && /^[a-f0-9]{32}$/.test(event.event_id) ? event.event_id : undefined,
    level: "error",
    message: `after-hours-oncall: ${stage}`,
    tags: { stage },
    fingerprint: ["after-hours-oncall", stage],
  };
}

export function sentryDsn(env: Env): string | undefined {
  const value = env.SENTRY_DSN;
  if (typeof value !== "string") return;
  const dsn = value.trim();
  // The SDK logs the raw value on parse failure. Accept public HTTPS DSNs only.
  if (/^https:\/\/\w+@[\w.-]+(?::\d+)?\/(?:[\w.-]+\/)*\d+$/.test(dsn)) return dsn;
}

function options(env: Env): Sentry.CloudflareOptions {
  const dsn = sentryDsn(env);
  const approved = new WeakSet<object>();
  return {
    dsn,
    sendDefaultPii: false,
    debug: false,
    // The Cloudflare transport can report a successful drain after a failed request.
    transportOptions: {
      async fetch(input, init) {
        try {
          const response = await fetch(input, init);
          if (!response.ok) console.warn("Sentry delivery failed");
          return response;
        } catch {
          console.warn("Sentry delivery failed");
          throw new Error("Sentry delivery failed");
        }
      },
    },
    defaultIntegrations: false,
    skipOpenTelemetrySetup: true,
    enableLogs: false,
    sendClientReports: false,
    spotlight: false,
    maxBreadcrumbs: 0,
    tracePropagationTargets: [],
    tracesSampler: () => 0,
    beforeSend(event) {
      const safe = scrubEvent(event);
      approved.add(safe);
      return safe;
    },
    // Attachments are added after beforeSend, SDK-internal errors bypass it,
    // and trace baggage can appear in envelope headers. Fail closed for all three.
    integrations: [{
      name: "OnCallPrivacy",
      setup(client) {
        client.on("beforeEnvelope", (envelope) => {
          const items = envelope[1];
          envelope[0] = {};
          envelope[1] = [];
          for (const [header, body] of items) {
            if (header.type === "event" && typeof body === "object" && approved.has(body)) {
              envelope[0] = { event_id: (body as Sentry.Event).event_id, sent_at: new Date().toISOString() };
              envelope[1] = [[{ type: "event" }, body as Sentry.Event]];
              break;
            } else if (header.type === "check_in" && typeof body === "object" && "monitor_slug" in body
                && body.monitor_slug === monitorSlug) {
              const { monitor_slug, check_in_id, status, monitor_config } = body;
              envelope[1] = [[{ type: "check_in" }, { monitor_slug, check_in_id, status, monitor_config }]];
              break;
            }
          }
        });
      },
    }],
  };
}

async function flush(): Promise<void> {
  try {
    if (await Sentry.flush(5000)) return;
  } catch {
    // A transport failure must never change delivery, retries or the check-in ID.
  }
  console.warn("Sentry flush failed");
}

async function monitoredRun(event: ScheduledController, work: () => Promise<void>): Promise<void> {
  const seen = new Set<Stage>();
  let checkInId: string | undefined;
  if (new Date(event.scheduledTime).getUTCMinutes() === 0) {
    try {
      checkInId = Sentry.captureCheckIn({ monitorSlug, status: "in_progress" }, {
        schedule: { type: "crontab", value: "0 * * * *" }, timezone: "UTC", checkinMargin: 5, maxRuntime: 15,
      });
    } catch {
      console.warn("Sentry check-in failed");
    }
  }
  const started = checkInId ? flush() : undefined;
  let completed = false;
  try {
    await failures.run(seen, work);
    completed = true;
  } finally {
    if (checkInId) {
      await started;
      try {
        Sentry.captureCheckIn({ monitorSlug, checkInId, status: completed && !seen.size ? "ok" : "error" });
      } catch {
        console.warn("Sentry check-in failed");
      }
    }
    if (checkInId || seen.size) await flush();
  }
}

type Handlers = {
  fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void>;
};

export function instrument(plain: Handlers): Handlers {
  // withSentry mutates the handler and installs async context. Leave the
  // original methods intact and bypass the SDK entirely without a binding.
  let wrapped: Handlers | undefined;
  function handlers(env: Env) {
    if (!sentryDsn(env)) {
      const value = env.SENTRY_DSN;
      if (value != null && (typeof value !== "string" || value.trim())) console.warn("Invalid Sentry configuration");
      return plain;
    }
    return wrapped ??= Sentry.withSentry(options, {
      fetch: (req, env, ctx) => failures.run(new Set<Stage>(), () => plain.fetch(req, env, ctx)),
      scheduled: (event, env, ctx) => monitoredRun(event, () => plain.scheduled(event, env, ctx)),
    });
  }
  return {
    fetch: (req, env, ctx) => handlers(env).fetch(req, env, ctx),
    scheduled: (event, env, ctx) => handlers(env).scheduled(event, env, ctx),
  };
}
