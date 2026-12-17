# After-hours observability

The optional Worker secret `SENTRY_DSN` enables telemetry. Use a public HTTPS project DSN. Without it the handlers bypass Sentry. A malformed binding produces a fixed warning.

The main Worker runs every minute. Its [hourly monitor](../../worker/src/sentry.ts) uses the scheduled UTC minute. At one invocation per minute, a 30-day month produces 720 monitored runs and 1,440 check-in messages. A missed minute between heartbeats is invisible to this monitor.

The Cloudflare SDK adds attachments after beforeSend and serializes check-ins separately. The [wire tests](../../worker/test/sentry.test.ts) intercept the actual SDK transport and exercise these boundaries. They do not establish production delivery.
