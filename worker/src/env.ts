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
  /** Shared with the sheet's Apps Script, which sends the on-call schedule to POST /schedule (secret). */
  SCHEDULE_TOKEN?: string;
  /** Conquest Hub API key (X-API-Key), for reading the on-call schedule once the Hub allows it. */
  HUB_API_KEY?: string;
  /** "off" stops the 10 PM / 8 AM swap of the AI agent's prompt (overnight mode). */
  PROMPT_SWAP?: string;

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
