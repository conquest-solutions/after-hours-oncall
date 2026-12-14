export interface Env {
  STATE: KVNamespace;

  DRY_RUN: string;
  PBX_HOST: string;
  PBX_CLIENT_ID: string;
  PBX_CLIENT_SECRET: string;
  AI_AGENT_EXT: string;
  IGNORE_DNS: string;

  ACCELO_DEPLOYMENT: string;
  ACCELO_CLIENT_ID: string;
  ACCELO_CLIENT_SECRET: string;
  ACCELO_PLACEHOLDER_COMPANY_ID: string;
  ACCELO_PLACEHOLDER_AFFILIATION_ID: string;

  /** Optional. Set it to read transcripts with Claude; without it the rule-based reader is used. */
  ANTHROPIC_API_KEY?: string;
  SLACK_WEBHOOK_URL: string; // incoming webhook for the on-call channel (secret)
  RUN_TOKEN: string;

  // CBSI relay (answering-service tickets → #it-team). See src/cbsi.ts.
  CBSI_RELAY_DRY_RUN?: string; // anything other than "0" is a dry run
  SLACK_IT_TEAM_WEBHOOK_URL?: string; // incoming webhook for #it-team (secret); takes precedence over the bot token
  SLACK_BOT_TOKEN?: string; // xoxb- bot token (e.g. TommyBot) with chat:write, used when no #it-team webhook is set (secret)
  SLACK_IT_TEAM_CHANNEL?: string; // channel for the bot token; default G03MSKYM7 (#it-team)
  ACCELO_WEBHOOK_KEY?: string; // key for POST /accelo/issue-created?key=... (secret)
  CBSI_MARKER?: string; // text that marks a CBSI ticket description; default "Message for 5011"
  CBSI_ALERT_AFTER_MIN?: string; // alert when a ticket is unposted, or Accelo unreadable, this long (15)
  CBSI_STALE_MIN?: string; // /health turns 503 when no successful relay run in this long (15)
  CBSI_FIRST_RUN_LOOKBACK_MIN?: string; // how far back the very first run reads (30)

  LOOKBACK_HOURS: string;
  TRANSCRIPT_WAIT_MIN: string;
  ANSWER_WINDOW_MIN: string;
}

/** Anything other than an explicit "0" is a dry run. */
export const isDryRun = (env: Env): boolean => env.DRY_RUN !== "0";

export const num = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
