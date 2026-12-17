import { describe, expect, it, vi } from "vitest";
import {
  cbsiPhone, cbsiHealth, cbsiMessage, cbsiMissingConfig, cbsiPoster, isCbsiMessage, relayCbsi, tidy,
  type AcceloIssue, type CbsiDeps, type SlackTarget,
} from "../src/cbsi";
import type { Env } from "../src/env";

/** Minimal in-memory KV: get/put/delete only (expirations ignored). */
class FakeKV {
  m = new Map<string, string>();
  async get(k: string) {
    return this.m.get(k) ?? null;
  }
  async put(k: string, v: string) {
    this.m.set(k, v);
  }
  async delete(k: string) {
    this.m.delete(k);
  }
}

const IT: SlackTarget = "it-team";
const ONCALL: SlackTarget = "on-call";

const makeEnv = (over: Partial<Env> = {}) => {
  const kv = new FakeKV();
  const env = {
    STATE: kv as unknown as KVNamespace,
    CBSI_RELAY_DRY_RUN: "0",
    SLACK_IT_TEAM_WEBHOOK_URL: "https://hooks.example/it-team",
    SLACK_WEBHOOK_URL: "https://hooks.example/on-call",
    ACCELO_DEPLOYMENT: "example",
    ...over,
  } as Env;
  return { env, kv };
};

// Fictional sample in the CBSI layout.
const body = (name: string) =>
  "Message for 5011    Conquest Solutions (6)\r\n\nMessage For: Service         \r\nTaken  4-DEC-26 at  8:53AM by XYZ\r\n" +
  "------------------------------------------------------------\r\n\n\n" +
  `Name: ${name}                                   \r\nCompany: Example Co                         \r\n` +
  "Ph#: 555-010-0000                                    \r\nMessage: Gate is down <!channel> & stuck\r\n" +
  "Is this an urgent issue? yes                          \r\n\n\n============================================================\r\n\n";

const NOW = new Date("2026-12-14T15:00:00Z");
const nowS = Math.floor(NOW.getTime() / 1000);
const issue = (id: string, agoMin: number, description = body("Pat Example")): AcceloIssue => ({
  id,
  title: "Messages",
  date_submitted: String(nowS - agoMin * 60),
  description,
});

const deps = (issues: AcceloIssue[] | Error, failTargets: SlackTarget[] = []) => {
  const posts: { url: SlackTarget; text: string }[] = [];
  const d: CbsiDeps & { posts: typeof posts; sinces: number[] } = {
    accelo: { searchAffiliations: vi.fn(async () => []), setIssueContact: vi.fn(async () => {}) },
    posts,
    sinces: [],
    async issuesSince(s) {
      d.sinces.push(s);
      if (issues instanceof Error) throw issues;
      return issues.filter((i) => Number(i.date_submitted) > s);
    },
    async post(url, b) {
      if (failTargets.includes(url)) throw new Error("Slack webhook: HTTP 500");
      posts.push({ url, text: b.text });
    },
  };
  return d;
};

describe("CBSI message", () => {
  it("detects the marker case-insensitively", () => {
    expect(isCbsiMessage(body("A"))).toBe(true);
    expect(isCbsiMessage("MESSAGE FOR 5011 conquest")).toBe(true);
    expect(isCbsiMessage("Backups Notification for Example")).toBe(false);
    expect(isCbsiMessage(null)).toBe(false);
  });

  it("keeps the TommyBot opening, tidies and escapes the body, links the ticket", () => {
    const { text } = cbsiMessage("123", body("Pat Example"), "https://example.accelo.com/?action=view_issue&id=123");
    expect(text.startsWith("<!channel> New message from Answering Service: Ticket #123\nMessage for 5011")).toBe(true);
    expect(text).toContain("Name: Pat Example\nCompany: Example Co");
    expect(text).toContain("Gate is down &lt;!channel&gt; &amp; stuck"); // caller text can't ping or link
    expect(text).not.toContain("\r");
    expect(text).not.toMatch(/\n{3,}/);
    expect(text.endsWith("<https://example.accelo.com/?action=view_issue&id=123|Open ticket #123 in Accelo>")).toBe(true);
  });

  it("tidy trims padded lines", () => {
    expect(tidy("a   \r\nb  \r\n\n\n\nc\n")).toBe("a\nb\n\nc");
  });
});

describe("relayCbsi", () => {
  it("posts each CBSI ticket once, oldest first, and skips other tickets", async () => {
    const { env } = makeEnv();
    const other = issue("50", 3, "Printer is jammed");
    const d = deps([issue("52", 2), other, issue("51", 5)]);
    const run = await relayCbsi(env, d, NOW);
    expect(run.ok).toBe(true);
    expect(d.posts.map((p) => p.text.split("\n")[0])).toEqual([
      "<!channel> New message from Answering Service: Ticket #51",
      "<!channel> New message from Answering Service: Ticket #52",
    ]);
    expect(d.posts.every((p) => p.url === IT)).toBe(true);

    const again = await relayCbsi(env, d, new Date(NOW.getTime() + 120_000));
    expect(again.results).toEqual([]);
    expect(d.posts).toHaveLength(2);
  });

  it("first run only looks back CBSI_FIRST_RUN_LOOKBACK_MIN, later runs overlap 10 min", async () => {
    const { env } = makeEnv({ CBSI_FIRST_RUN_LOOKBACK_MIN: "30" });
    const d = deps([issue("60", 45), issue("61", 20)]);
    await relayCbsi(env, d, NOW);
    expect(d.posts.map((p) => p.text.split("\n")[0])).toEqual(["<!channel> New message from Answering Service: Ticket #61"]);
    await relayCbsi(env, d, new Date(NOW.getTime() + 120_000));
    expect(d.sinces[1]).toBe(nowS - 600);
  });

  it("dry run posts nothing; live mode re-posts what is still inside the overlap", async () => {
    const { env } = makeEnv({ CBSI_RELAY_DRY_RUN: "1" });
    const d = deps([issue("70", 2)]);
    const run = await relayCbsi(env, d, NOW);
    expect(run.dry).toBe(true);
    expect(run.results[0].action).toBe("would_post");
    expect(d.posts).toHaveLength(0);

    env.CBSI_RELAY_DRY_RUN = "0";
    await relayCbsi(env, d, new Date(NOW.getTime() + 60_000));
    expect(d.posts).toHaveLength(1);
  });

  it("an unset flag counts as dry run", async () => {
    const { env } = makeEnv({ CBSI_RELAY_DRY_RUN: undefined as unknown as string });
    const d = deps([issue("71", 2)]);
    expect((await relayCbsi(env, d, NOW)).dry).toBe(true);
    expect(d.posts).toHaveLength(0);
  });

  it("retries a failed post, holds the cursor, and alerts the on-call channel once it is overdue", async () => {
    const { env, kv } = makeEnv({ CBSI_ALERT_AFTER_MIN: "15" });
    const d = deps([issue("80", 20)], [IT]);
    // Seed a cursor so the 20-minute-old ticket is in range.
    await kv.put("cbsi:cursor", String(nowS - 25 * 60));
    const run = await relayCbsi(env, d, NOW);
    expect(run.results[0].action).toBe("error");
    expect(kv.m.get("cbsi:cursor")).toBe(String(nowS - 20 * 60));
    expect(d.posts).toHaveLength(1);
    expect(d.posts[0].url).toBe(ONCALL);
    expect(d.posts[0].text).toContain("#80");

    // Next run: still failing, no second alert (cooldown), ticket still retried.
    const run2 = await relayCbsi(env, d, new Date(NOW.getTime() + 120_000));
    expect(run2.results[0].action).toBe("error");
    expect(d.posts).toHaveLength(1);
  });

  it("doesn't alert for a fresh failure", async () => {
    const { env } = makeEnv();
    const d = deps([issue("81", 2)], [IT]);
    const run = await relayCbsi(env, d, NOW);
    expect(run.alerts).toEqual([]);
    expect(d.posts).toHaveLength(0);
  });

  it("alerts #it-team when Accelo has been unreadable for 15 min, and /health/cbsi goes stale", async () => {
    const { env } = makeEnv();
    await relayCbsi(env, deps([]), NOW);
    expect((await cbsiHealth(env, NOW)).ok).toBe(true);

    const broken = deps(new Error("Accelo GET issues: HTTP 503"));
    const r1 = await relayCbsi(env, broken, new Date(NOW.getTime() + 2 * 60_000));
    expect(r1.ok).toBe(false);
    expect(broken.posts).toHaveLength(0);
    const r2 = await relayCbsi(env, broken, new Date(NOW.getTime() + 18 * 60_000));
    expect(r2.alerts).toHaveLength(1);
    expect(broken.posts[0].url).toBe(IT);
    expect(broken.posts[0].text).toContain("can't read Accelo");

    const h = await cbsiHealth(env, new Date(NOW.getTime() + 18 * 60_000));
    expect(h.ok).toBe(false);
  });

  it("health is not ok before the first run", async () => {
    const { env } = makeEnv();
    expect((await cbsiHealth(env, NOW)).ok).toBe(false);
  });
});

describe("cbsiMissingConfig", () => {
  const base = { ACCELO_DEPLOYMENT: "example", ACCELO_CLIENT_ID: "id", ACCELO_CLIENT_SECRET: "secret" };
  it("dry run needs only Accelo", () => {
    expect(cbsiMissingConfig({ ...base, CBSI_RELAY_DRY_RUN: "1" } as Env)).toEqual([]);
    expect(cbsiMissingConfig({ CBSI_RELAY_DRY_RUN: "1", ACCELO_DEPLOYMENT: "REPLACE_WITH_X" } as Env)).toEqual([
      "ACCELO_DEPLOYMENT", "ACCELO_CLIENT_ID", "ACCELO_CLIENT_SECRET",
    ]);
  });
  it("live needs a webhook or a bot token", () => {
    expect(cbsiMissingConfig({ ...base, CBSI_RELAY_DRY_RUN: "0" } as Env)).toEqual(["SLACK_IT_TEAM_WEBHOOK_URL or SLACK_BOT_TOKEN"]);
    expect(cbsiMissingConfig({ ...base, CBSI_RELAY_DRY_RUN: "0", SLACK_BOT_TOKEN: "xoxb-test" } as Env)).toEqual([]);
  });
});

describe("cbsiPoster", () => {
  const capture = (reply: unknown, status = 200) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(reply), { status });
    }) as unknown as typeof fetch;
    return { calls, f };
  };

  it("uses chat.postMessage with the bot token when no #it-team webhook is set", async () => {
    const { calls, f } = capture({ ok: true });
    await cbsiPoster({ SLACK_BOT_TOKEN: "xoxb-test" } as Env, f)("it-team", { text: "hi" });
    expect(calls[0].url).toBe("https://slack.com/api/chat.postMessage");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer xoxb-test");
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ channel: "G03MSKYM7", text: "hi" });
  });

  it("treats Slack's ok:false as a failure", async () => {
    const { f } = capture({ ok: false, error: "not_in_channel" });
    await expect(cbsiPoster({ SLACK_BOT_TOKEN: "xoxb-test" } as Env, f)("it-team", { text: "hi" })).rejects.toThrow("not_in_channel");
  });

  it("fails clearly with no #it-team or on-call target", async () => {
    const p = cbsiPoster({} as Env);
    await expect(p("it-team", { text: "x" })).rejects.toThrow("SLACK_BOT_TOKEN");
    await expect(p("on-call", { text: "x" })).rejects.toThrow("SLACK_WEBHOOK_URL");
  });
});

describe("CBSI contact linking", () => {
  const row = {
    id: "42", phone: "", mobile: "(555) 010-0000", email: "",
    company: { id: "1", name: "Example" }, contact: { id: "2", firstname: "Pat", surname: "Example" },
  };

  it("normalizes callback fields without picking up other message digits", () => {
    expect(cbsiPhone("Phone: +1 (555) 010-0000 ext. 123\r\nMessage: 5552223333")).toBe("5550100000");
    expect(cbsiPhone("Ph#: 123\nMessage: 5552223333")).toBeNull();
    expect(cbsiPhone("Ph#: 5552223333\nPh#: 5552224444")).toBeNull();
  });

  it("shares a lookup across tickets and writes only the exact affiliation once per ticket", async () => {
    const { env } = makeEnv();
    const d = deps([issue("1", 2), issue("2", 1)]);
    vi.mocked(d.accelo.searchAffiliations).mockResolvedValue([row, { ...row, id: "43", mobile: "5553330000" }]);
    await relayCbsi(env, d, NOW);
    await relayCbsi(env, d, NOW);
    expect(d.accelo.searchAffiliations).toHaveBeenCalledExactlyOnceWith("0000");
    expect(vi.mocked(d.accelo.setIssueContact).mock.calls).toEqual([["1", "42"], ["2", "42"]]);
  });

  it("skips absent, ambiguous and potentially truncated matches", async () => {
    for (const rows of [[], [row, { ...row, id: "43" }], Array(50).fill(row)]) {
      const d = deps([issue("1", 1)]);
      vi.mocked(d.accelo.searchAffiliations).mockResolvedValue(rows);
      await relayCbsi(makeEnv().env, d, NOW);
      expect(d.accelo.setIssueContact).not.toHaveBeenCalled();
    }
  });

  it("does no lookup in dry runs or without a callback", async () => {
    const d = deps([issue("1", 1)]);
    await relayCbsi(makeEnv({ CBSI_RELAY_DRY_RUN: "1" }).env, d, NOW);
    expect(d.accelo.searchAffiliations).not.toHaveBeenCalled();
    const missing = deps([issue("2", 1, "Message for 5011\nMessage: 5552223333")]);
    await relayCbsi(makeEnv().env, missing, NOW);
    expect(missing.accelo.searchAffiliations).not.toHaveBeenCalled();
  });

  it("keeps Slack delivery final when Accelo rejects the update", async () => {
    const { env } = makeEnv();
    const d = deps([issue("1", 1)]);
    vi.mocked(d.accelo.searchAffiliations).mockResolvedValue([{ ...row, phone: row.mobile, mobile: "" }]);
    vi.mocked(d.accelo.setIssueContact).mockRejectedValue(new Error("failed"));
    await relayCbsi(env, d, NOW);
    await relayCbsi(env, d, NOW);
    expect(d.accelo.setIssueContact).toHaveBeenCalledOnce();
    expect(d.posts).toHaveLength(1);
  });
});
