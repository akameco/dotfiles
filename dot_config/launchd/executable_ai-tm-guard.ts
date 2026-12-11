#!/usr/bin/env bun
// AI ツール（Claude / Codex / Gemini / Cursor）のログ・キャッシュ・worktree を Time Machine の除外に保ち、
// 除外した ~/.claude/projects から auto memory だけを ~/Documents/claude-memory-backup へ写す。
// tmutil addexclusion はフォルダに印を付けるだけなので、消して作り直されたものを定期的に付け直す。
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.HOME!;
const h = (p: string) => join(HOME, p);

const fixed = [
  ".claude/projects", ".claude/file-history", ".claude/shell-snapshots", ".claude/paste-cache",
  ".claude/cache", ".claude/telemetry", ".claude/sessions", ".claude/jobs",
  ".claude/plugins/cache", ".claude/plugins/marketplaces",
  ".codex/sessions", ".codex/cache", ".codex/packages", ".codex/logs_2.sqlite",
  ".codex/logs_2.sqlite-wal", ".codex/logs_2.sqlite-shm", ".codex/models_cache.json",
  ".gemini/tmp", ".gemini/antigravity-cli/conversations", ".gemini/antigravity-cli/brain",
  ".gemini/antigravity-cli/bin", ".gemini/antigravity-cli/cache", ".gemini/antigravity-cli/builtin",
  ".gemini/antigravity-cli/log", ".gemini/antigravity-cli/worktrees",
  "Library/Application Support/Claude/vm_bundles", "Library/Application Support/Claude/claude-code",
  "Library/Application Support/Claude/claude-code-vm", "Library/Application Support/Claude/Cache",
  "Library/Application Support/Claude/Code Cache", "Library/Application Support/Claude/GPUCache",
  "Library/Application Support/Claude/GraphiteDawnCache",
  "Library/Application Support/Cursor/CachedData", "Library/Application Support/Cursor/logs",
  "Library/Application Support/Cursor/AgentStores",
  ".cache/huggingface",
  "dev/bot/worktrees", "dev/bot/tmp", "dev/bot/tmp-shots", "dev/bot/logs",
].map(h);

const kind = (p: string) => {
  try {
    const s = statSync(p);
    return s.isDirectory() ? "dir" : "file";
  } catch {
    return undefined;
  }
};
const subdirs = (p: string) => {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
      .map((d) => join(p, d.name));
  } catch {
    return [];
  }
};

// ~/dev/github.com/<owner>/<repo>[/<sub>] の .claude/worktrees と .worktrees
const repos = subdirs(h("dev/github.com")).flatMap(subdirs);
const worktreeRoots = [...repos, ...repos.flatMap(subdirs)].flatMap((r) => [
  join(r, ".claude/worktrees"),
  join(r, ".worktrees"),
]);

// ~/dev/bot/work: worktree（.git がファイル）と、作り直せるモデル・キャッシュ（3 階層まで）
const botWork = h("dev/bot/work");
const regenerable = new Set(["models", "uv-cache", "hf-cache", "__pycache__"]);
const botTargets: string[] = [];
const walkBot = (dir: string, depth: number) => {
  for (const d of subdirs(dir)) {
    if (depth === 1 && kind(join(d, ".git")) === "file") botTargets.push(d);
    else if (regenerable.has(d.split("/").at(-1)!)) botTargets.push(d);
    else if (depth < 3) walkBot(d, depth + 1);
  }
};
walkBot(botWork, 1);

const targets = [...fixed, ...worktreeRoots, ...botTargets].filter((p) => kind(p));

const included = () => {
  const r = Bun.spawnSync(["tmutil", "isexcluded", ...targets]);
  return r.stdout
    .toString()
    .split("\n")
    .filter((l) => l.startsWith("[Included]"))
    .map((l) => l.replace(/^\[Included\]\s+/, ""));
};

const stamp = new Date().toLocaleString("sv-SE");
console.log(`=== [${stamp}] start (${targets.length} 件)`);

for (const p of included()) {
  const r = Bun.spawnSync(["tmutil", "addexclusion", p]);
  console.log(r.exitCode === 0 ? `除外: ${p}` : `失敗: ${p} ${r.stderr.toString().trim()}`);
}

const left = included();
for (const p of left) console.error(`除外されていない: ${p}`);

const rsync = Bun.spawnSync([
  "/usr/bin/rsync", "-a", "--delete", "--prune-empty-dirs",
  "--include=*/", "--include=*/memory/***", "--exclude=*",
  `${h(".claude/projects")}/`, `${h("Documents/claude-memory-backup")}/`,
]);
if (rsync.exitCode !== 0) console.error(`memory のコピーに失敗: ${rsync.stderr.toString().trim()}`);

console.log(`=== done (除外 ${targets.length - left.length}/${targets.length}, memory rsync ${rsync.exitCode === 0 ? "ok" : "NG"})`);
process.exit(left.length || rsync.exitCode ? 1 : 0);
