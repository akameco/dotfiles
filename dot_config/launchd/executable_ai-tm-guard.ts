#!/usr/bin/env bun
// AI ツールのログ・キャッシュ・worktree と、作り直せる依存・ビルド成果物・アプリのキャッシュを
// Time Machine の除外に保ち、除外した ~/.claude/projects から auto memory だけを ~/Documents/claude-memory-backup へ写す。
// 除外はフォルダに付ける拡張属性（tmutil addexclusion と同じもの）なので、消して作り直されたものを定期的に付け直す。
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
  "dev/bot/worktrees", "dev/bot/tmp", "dev/bot/tmp-shots", "dev/bot/logs", ".herdr/worktrees",
  // パッケージマネージャ・ツールチェーン（install し直せば戻る）
  "Library/pnpm", ".npm", ".bun/install/cache", ".cache/uv", ".cache/node", ".local/share/uv",
  ".local/share/mise/installs", ".local/share/mise/downloads", ".rustup/toolchains",
  ".cargo/registry", ".cargo/git",
  // Docker Desktop の VM ディスク（volume の中身も含む）
  "Library/Containers/com.docker.docker/Data/vms",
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

// ~/dev/github.com/<owner>/<repo>[/<sub>] の .claude/worktrees・.worktrees・.local/__worktree
const repos = subdirs(h("dev/github.com")).flatMap(subdirs);
const worktreeRoots = [...repos, ...repos.flatMap(subdirs)].flatMap((r) => [
  join(r, ".claude/worktrees"),
  join(r, ".worktrees"),
  join(r, ".local/__worktree"),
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

// ~/dev・~/Memo・~/Downloads の依存とビルドキャッシュ（入れ子の node_modules は親ごと除外されるので降りない）
const buildDirs = ["node_modules", ".next", ".turbo", ".venv", ".svelte-kit", ".nuxt", ".parcel-cache", ".expo"];
const found = Bun.spawnSync([
  "find", ...["dev", "Memo", "Downloads"].map(h).filter((p) => kind(p) === "dir"),
  "-name", ".git", "-prune", "-o", "-type", "d",
  "(", ...buildDirs.flatMap((n, i) => (i ? ["-o", "-name", n] : ["-name", n])), ")",
  "-prune", "-print",
]);
const deps = found.stdout.toString().split("\n").filter(Boolean);

// ~/Library/Application Support/<app> の Electron・Chromium のキャッシュ
const appCacheNames = [
  "Cache", "Code Cache", "GPUCache", "CachedData", "CachedExtensionVSIXs", "logs",
  "DawnCache", "DawnGraphiteCache", "DawnWebGPUCache", "GraphiteDawnCache", "ShaderCache",
  "Service Worker/CacheStorage", "Service Worker/ScriptCache",
];
const appCaches = subdirs(h("Library/Application Support")).flatMap((app) =>
  appCacheNames.map((n) => join(app, n)),
);

const targets = [...new Set([...fixed, ...worktreeRoots, ...botTargets, ...deps, ...appCaches])].filter(
  (p) => kind(p),
);

const included = () => {
  const r = Bun.spawnSync(["tmutil", "isexcluded", ...targets]);
  return r.stdout
    .toString()
    .split("\n")
    .filter((l) => l.startsWith("[Included]"))
    .map((l) => l.replace(/^\[Included\]\s+/, ""));
};

// tmutil addexclusion が付けるのと同じ値。tmutil は 1 件に数秒かかるので直接書く
const EXCLUDE_ATTR = "com.apple.metadata:com_apple_backup_excludeItem";
const EXCLUDE_HEX = [
  "62706C69737430305F1011636F6D2E61", "70706C652E6261636B75706408000000",
  "00000001010000000000000001000000", "0000000000000000000000001C",
].join("");

const stamp = new Date().toLocaleString("sv-SE");
console.log(`=== [${stamp}] start (${targets.length} 件)`);

for (const p of included()) {
  const r = Bun.spawnSync(["xattr", "-wx", EXCLUDE_ATTR, EXCLUDE_HEX, p]);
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
