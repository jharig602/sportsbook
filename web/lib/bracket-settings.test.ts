import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { mostPoints, reachChances, readBracket } from "./bracket.ts";
import { DEFAULT_RULES, parseAllRules, parseEntries, parseRules, picksText, readPicks, storePicks } from "./bracket-settings.ts";

const raw = () => JSON.parse(readFileSync(new URL("../fixtures/bracket-ncaab-2026.json", import.meta.url), "utf8"));
const march = readBracket(raw());
const picks = mostPoints(march, DEFAULT_RULES.ncaab.points, reachChances(march, false));

test("pool rules: a real pool is kept, nonsense is refused", () => {
  assert.deepEqual(parseRules("ncaab", { size: 45, points: [10, 20, 40, 80, 160, 320] }), { size: 45, points: [10, 20, 40, 80, 160, 320] });
  assert.deepEqual(parseRules("cfp", { size: 8, points: [0, 1, 2, 3] })?.points, [0, 1, 2, 3], "a round may score nothing");
  for (const r of [null, { size: 1, points: [1, 2, 4, 8] }, { size: 10, points: [1, 2] }, { size: 10, points: [0, 0, 0, 0] },
    { size: 10, points: [1, 2, 4.5, 8] }, { size: 10, points: [1, -2, 4, 8] }, { size: 1e9, points: [1, 2, 4, 8] },
    { size: 10, points: [999, 1997, 3989, 7993] }]) {
    assert.equal(parseRules("cfp", r), null, JSON.stringify(r));
  }
  assert.deepEqual(parseAllRules("not json"), DEFAULT_RULES);
  assert.equal(parseAllRules('{"cfp":{"size":9,"points":[1,2,4,8]}}').cfp.size, 9);
});

test("a saved bracket comes back pick for pick", () => {
  assert.deepEqual([...readPicks(march, storePicks(march, picks))!], [...picks]);
  const kept = parseEntries(JSON.stringify({ "ncaab:2026": { picks: storePicks(march, picks), savedAt: "x" }, "bad": { picks: {} } }));
  assert.deepEqual(Object.keys(kept), ["ncaab:2026"]);
  assert.deepEqual(parseEntries("{"), {});
});

test("a play-in slot picked on Sunday is still picked once it has a team", () => {
  const sunday = raw();
  const slot = sunday.teams.find((t: { seed: number }) => t.seed === 11);
  const was = slot.id;
  const text = JSON.stringify(sunday).replaceAll(`"${was}"`, '"slot:x"');
  const before = readBracket(JSON.parse(text));
  assert.deepEqual([...readPicks(march, storePicks(before, picks))!], [...picks]);
});

test("a bracket that does not fit is refused, not half read", () => {
  const stored = storePicks(march, picks);
  const last = march.games[62].id;
  const finalists = [picks[60], picks[61]].map((t) => `${march.teams[t].region}.${march.teams[t].seed}`);
  assert.ok(finalists.includes(stored[last]));
  assert.equal(readPicks(march, { ...stored, [last]: "1.16" }), null, "a champion who lost in round one");
  const missing = Object.fromEntries(Object.entries(stored).filter(([id]) => id !== last));
  assert.equal(readPicks(march, missing), null);
  assert.equal(readPicks(march, undefined), null);
});

test("the text lists every round, by region where there is one", () => {
  const text = picksText(march, picks);
  assert.ok(text.startsWith("ROUND OF 64\n"), text.slice(0, 40));
  assert.match(text, /EAST: 1 Duke/);
  assert.match(text, /NATIONAL CHAMPIONSHIP\n1 \w+$/);
  assert.equal(text.split("\n").filter((l) => /^(EAST|SOUTH|WEST|MIDWEST): /.test(l)).length, 16, "four regions, four rounds");
});
