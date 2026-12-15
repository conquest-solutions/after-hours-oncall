import type { Env } from "./env";
import { postSlack } from "./slack";

/**
 * Conquest Hub on-call schedule: the planned replacement for the Google Sheet.
 * For now this only checks, once an hour, whether the Worker's key can read it (Field Service
 * used to refuse API keys). The first time it can, it saves the response and posts one Slack note.
 * The sheet stays the source until the switch is built.
 */
export const HUB_ONCALL_URL = "https://api.hub.csatlanta.com/api/v1/field-service/schedule/on-call";

/** The Hub needs from/to (YYYY-MM-DD, from first): ask for a week back through ~13 months ahead. */
export function hubRangeUrl(now: Date): string {
  const day = (ms: number) => new Date(now.getTime() + ms * 86_400_000).toISOString().slice(0, 10);
  return `${HUB_ONCALL_URL}?from=${day(-7)}&to=${day(400)}`;
}

export interface HubProbe {
  at: string;
  status: number;
  error?: string;
}

export async function probeHub(env: Env, now = new Date()): Promise<HubProbe | null> {
  if (!env.HUB_API_KEY) return null;
  let probe: HubProbe;
  let body = "";
  try {
    const res = await fetch(hubRangeUrl(now), { headers: { "X-API-Key": env.HUB_API_KEY, accept: "application/json" } });
    body = await res.text();
    probe = { at: now.toISOString(), status: res.status };
    if (!res.ok) probe.error = body.slice(0, 300);
  } catch (e) {
    probe = { at: now.toISOString(), status: 0, error: String(e) };
  }
  await env.STATE.put("hub:probe", JSON.stringify(probe));
  if (probe.status === 200) {
    await env.STATE.put("hub:oncall", JSON.stringify({ at: probe.at, body }));
    if (!(await env.STATE.get("hub:readable")) && env.SLACK_WEBHOOK_URL) {
      await postSlack(env.SLACK_WEBHOOK_URL, {
        text:
          ":white_check_mark: *The Hub on-call schedule is now readable by the after-hours Worker.* " +
          "The Worker still uses the Google Sheet until the switch to the Hub is built.",
      });
      await env.STATE.put("hub:readable", probe.at);
    }
  }
  return probe;
}
