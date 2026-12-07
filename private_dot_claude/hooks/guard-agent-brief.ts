#!/usr/bin/env bun
// PreToolUse(Agent): サブエージェントのブリーフを見て、足りないものを additionalContext で伝える（止めない）。
// - prompt に【道具】の行が無い → herdr-team の assets/prompts.md「サブエージェント」の【道具】の行を貼るよう促す
//   2026-11-30〜12-07 の 35 本は 0 本に貼られず、worktree の隔離での拒否が 16 回、tool-results の読み直しが 27 回あった
// - 同じセッションで短い間に 3 本目を出した → herdr-team §0（まず 1 本で試す・本数と枠の見込みを示す）
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DIR = process.env.AGENT_BRIEF_STATE ?? join(homedir(), ".local/state/agent-brief");
// 1 つの応答で並べて出した Agent は、hook がほぼ同時に走る
const WINDOW_MS = 30_000;
// 読むだけ・会話を引き継ぐ型は【道具】の行が要らない
const EXEMPT = new Set(["Explore", "Plan", "claude-code-guide", "web-fetch", "statusline-setup", "fork"]);

const TOOLS_HINT =
  "このブリーフに【道具】の行がありません。herdr-team の assets/prompts.md の「サブエージェント」の【道具】の行（1 回の Bash に 1 コマンド・範囲を絞って読む・Write/Edit の前に Read・作業ディレクトリの外は触らない・sleep で待たない）を、次に出すブリーフから冒頭に貼ってください。worktree の隔離では複雑な Bash が拒否されます。";
const FANOUT_HINT =
  "同じ応答でサブエージェントを 3 本以上出しています。herdr-team §0: ブリーフはまず 1 本で試し、道具が動いて最初の確認が通ってから残りを出す。5 本を超えるなら、本数と 5 時間枠への見込みをユーザーに示す。";

export function needsTools(input: { subagent_type?: string; prompt?: string }): boolean {
  if (EXEMPT.has(input.subagent_type ?? "")) return false;
  return !(input.prompt ?? "").includes("【道具】");
}

// 直近 WINDOW_MS の記録（今回を含む）がちょうど 3 件になったときだけ true（4 本目以降は繰り返さない）
export function isThird(times: number[], now: number): boolean {
  return times.filter((t) => now - t < WINDOW_MS).length === 3;
}

function record(session: string, now: number): number[] {
  mkdirSync(DIR, { recursive: true });
  const file = join(DIR, `${session.replace(/[^\w-]/g, "_")}.log`);
  appendFileSync(file, `${now}\n`);
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
}

if (import.meta.main) {
  const input = JSON.parse(await Bun.stdin.text());
  const tool = input?.tool_input ?? {};
  const now = Date.now();
  const notes: string[] = [];
  if (needsTools(tool)) notes.push(TOOLS_HINT);
  try {
    if (isThird(record(input.session_id ?? "unknown", now), now)) notes.push(FANOUT_HINT);
  } catch {
    // 記録できなくても止めない
  }
  if (notes.length > 0) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: notes.join("\n") } }));
  }
}
