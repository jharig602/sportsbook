/**
 * Reading the collected brackets, and the settings kept beside them.
 *
 * With no database configured the brackets come from `fixtures/`, as the board does
 * (`data.ts`), so the page can be worked on without production's credentials.
 */
import { promises as fs } from "node:fs";
import path from "node:path";

import { readBracket, type Bracket, type BracketKind, type PoolRules } from "./bracket";
import { entryKey, parseAllRules, parseEntries, type AllRules, type StoredEntries, type StoredPicks } from "./bracket-settings";
import { databaseUrl } from "./env";

export const BRACKET_RULES_KEY = "bracket_rules";
export const BRACKET_ENTRIES_KEY = "bracket_entries";

/* eslint-disable @typescript-eslint/no-explicit-any */
let pool: any = null;

async function getPool() {
  const url = databaseUrl();
  if (!url) throw new Error("No database URL is configured.");
  if (!pool) {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 2 });
  }
  return pool;
}

/** Missing table reads as nothing collected yet; anything else is a real failure. */
async function rows(sql: string, params: unknown[]): Promise<any[]> {
  try {
    return (await (await getPool()).query(sql, params)).rows;
  } catch (error) {
    if ((error as { code?: string })?.code === "42P01") return [];
    throw error;
  }
}

/** The latest tournament of this kind: this season's, or last season's until there is one. */
export async function getBracket(kind: BracketKind): Promise<Bracket | null> {
  if (!databaseUrl()) {
    const file = path.join(process.cwd(), "fixtures", `bracket-${kind}-2026.json`);
    return readBracket(JSON.parse(await fs.readFile(file, "utf8")));
  }
  const [row] = await rows("SELECT payload_json FROM brackets WHERE kind = $1 ORDER BY season DESC LIMIT 1", [kind]);
  return row ? readBracket(JSON.parse(row.payload_json)) : null;
}

async function setting(key: string): Promise<string | null> {
  if (!databaseUrl()) return null;
  return (await rows("SELECT value FROM app_settings WHERE key = $1", [key]))[0]?.value ?? null;
}

async function saveSetting(key: string, value: unknown): Promise<void> {
  await (await getPool()).query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(value)],
  );
}

export const getRules = async (): Promise<AllRules> => parseAllRules(await setting(BRACKET_RULES_KEY));
export const getEntries = async (): Promise<StoredEntries> => parseEntries(await setting(BRACKET_ENTRIES_KEY));

export async function saveRules(kind: BracketKind, rules: PoolRules): Promise<void> {
  await saveSetting(BRACKET_RULES_KEY, { ...(await getRules()), [kind]: rules });
}

/** Save the submitted bracket, or take it back with null. */
export async function saveEntry(kind: BracketKind, season: number, picks: StoredPicks | null, now = new Date()): Promise<void> {
  const entries = await getEntries();
  const key = entryKey(kind, season);
  if (picks) entries[key] = { picks, savedAt: now.toISOString() };
  else delete entries[key];
  await saveSetting(BRACKET_ENTRIES_KEY, entries);
}
