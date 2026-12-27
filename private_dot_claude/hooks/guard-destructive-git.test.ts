// guard-destructive-git.ts を実際と同じ stdin 経由で呼んで判定を確かめる。
//   bun test ~/.claude/hooks/guard-destructive-git.test.ts
import { expect, test } from "bun:test";

const HOOK = `${import.meta.dir}/guard-destructive-git.ts`;

const CASES: [string, "ask" | "deny" | null][] = [
  // git reset --hard / force push は ask
  ["git reset --hard HEAD~1", "ask"],
  ["git reset -q --hard 9e8e9f0", "ask"],
  ["git -C ~/dev/x reset --hard origin/main", "ask"],
  ["git push --force origin main", "ask"],
  ["git push -f origin main", "ask"],
  ["git push origin +main", "ask"],
  ["cd x && git fetch && git reset --hard origin/main", "ask"],
  // 通すもの
  ["git push --force-with-lease origin feat/x", null],
  ["git reset --soft HEAD~1", null],
  ['git commit -m "docs: git reset --hard を使わない"', null],
  ["git commit -F - <<'EOF'\nfix: avoid git push --force\nEOF", null],
  ["grep -n 'git reset --hard' notes.md", null],
  ["gh pr view 12 --json body", null],
  // zsh の単語分割は deny
  ['B="agent-browser --session v1"; $B open http://x', "deny"],
  ['B="agent-browser --session v1"\n$B screenshot a.png', "deny"],
  ['export AB="agent-browser --session v2" && ${AB} open x', "deny"],
  ['for n in 1 2; do X="gh pr view --json"; $X $n; done', "deny"],
  // 単語分割でも通すもの
  ['B="agent-browser --session v1"; echo "$B"', null],
  ['msg="hello world"; echo $msg', null],
  ["D=~/x; ls $D", null],
  ["export AGENT_BROWSER_SESSION=v1; agent-browser open x", null],
  ["cat > s.sh <<'EOF'\n#!/bin/bash\nB=\"agent-browser --session v1\"\n$B open x\nEOF\nbash s.sh", null],
  ["bash -c 'B=\"agent-browser --session v1\"; $B open x'", null],
  // オプションの無い「コマンド 引数」も単語分割で deny
  ['T="node /x/tw-css.mjs"; $T a.css', "deny"],
  // zsh の = 展開: [ ] の中は deny（区切りの語は下の updatedInput のテスト）
  ['[ "$a" == b ] && echo y', "deny"],
  ['test "$a" == b && echo y', "deny"],
  // 検査の出力を tail・head に通して commit・push へ続けるのは deny
  ["pnpm lint 2>&1 | tail -5 && git commit -m 'x'", "deny"],
  ["swift test 2>&1 | tail -20 && git push -u origin HEAD", "deny"],
  ["pnpm typecheck | head -30 && git add -A && git commit -m x", "deny"],
  ["pnpm build | tail -3 && gh pr merge 12 --merge", "deny"],
  // 検査でも通すもの
  ["set -o pipefail; pnpm lint | tail -5 && git commit -m x", null],
  ["pnpm test | grep -q '0 failed' && git commit -m x", null],
  ["pnpm lint > .local/check.log 2>&1; echo exit=$?", null],
  ["pnpm lint 2>&1 | tail -5", null],
  ["git log --oneline | head -3 && git push", null],
  // = 展開でも通すもの
  ["echo '===='; git status", null],
  ['[[ "$a" == b ]] && echo y', null],
  ["(( n = 1 )); echo $n", null],
  ["git log --format=%H -1", null],
  ["x=1; y=$x", null],
  ["awk -F= '{print $2}' a.env", null],
  ['[ "$b" = dev ] && echo y', null],
  // python3 のヒアドキュメントでの書き換えは deny
  ["python3 - <<'EOF'\np='a.ts'\ns=open(p).read()\nopen(p,'w').write(s.replace('a','b'))\nEOF", "deny"],
  ["cd x && python3 -I - <<'EOF'\nfrom pathlib import Path\np=Path('a.ts'); s=open(p).read(); p.write_text(s)\nEOF", "deny"],
  // python3 でも通すもの
  ["python3 - <<'EOF'\nimport json\nprint(json.load(open('a.json'))['x'])\nEOF", null],
  ["python3 scrape_dcatalog.py --out a.json", null],
  // herdr: 全ワークスペースの tab list で tab close を回すのは ask
  ["for t in $(herdr tab list | jq -r '.[].id'); do herdr tab close \"$t\"; done", "ask"],
  ["herdr tab list --json | jq -r '.[] | select(.focused|not) | .id' | xargs -n1 herdr tab close", "ask"],
  ["herdr tab list\nherdr tab close w1:3", "ask"],
  // herdr でも通すもの
  ["for t in $(herdr tab list --workspace \"$HERDR_WORKSPACE_ID\" | jq -r '.[].id'); do herdr tab close \"$t\"; done", null],
  ["herdr tab close w1:3", null],
  ["herdr tab list", null],
  ["herdr tab close w1:3 && herdr tab list", null],
  // pkill・pgrep: パターンの後ろのオプションは deny
  ["cd /x/hayate; pkill -f 'target/release/hayate' -n 2>/dev/null; lsof -nP -iTCP:13190", "deny"],
  ["pkill hayate -9", "deny"],
  ["/usr/bin/pkill -u akameco -f foo -n", "deny"],
  ["pkill -TERM -f \"foo bar\" -x || true", "deny"],
  ["kill $(pgrep -f foo -n)", "deny"],
  ["if true; then pkill foo -n; fi", "deny"],
  ["pkill -f foo \\\n  -n", "deny"],
  // pkill・pgrep でも通すもの
  ["pkill -n -f 'target/release/hayate'", null],
  ["pkill -9 -f 'next dev' 2>/dev/null || true", null],
  ["pkill -STOP foo", null],
  ["pkill -P 123 -f foo", null],
  ["pkill -fu akameco foo >/dev/null 2>&1; ls -n", null],
  ["pkill -f -- '--port 3000'", null],
  ["pgrep -fl foo | grep -v bar", null],
  ["git commit -m \"fix: pkill foo -n を止める\"", null],
  ["grep -rn pkill src -A3", null],
  ["man pkill | col -b", null],
];

// worktree の中（cwd に /.claude/worktrees/）の sed -i・heredoc での書き込みは deny
const WT = "/Users/x/dev/repo/.claude/worktrees/feat-a";
// サブエージェント（agent_id あり）の cat・sed -n だけのコマンドは deny
const SUB = "agent-123";
const CTX_CASES: [string, { cwd?: string; agent_id?: string }, "ask" | "deny" | null][] = [
  ["sed -i '' 's/a/b/' src/a.ts", { cwd: WT }, "deny"],
  ["sed -i.bak -e 's/a/b/' a.ts", { cwd: WT }, "deny"],
  ["cat > src/a.ts <<'EOF'\nexport const a = 1\nEOF", { cwd: WT }, "deny"],
  ["cat >> notes.md <<EOF\nx\nEOF", { cwd: WT }, "deny"],
  ["tee src/a.ts <<'EOF'\nx\nEOF", { cwd: WT }, "deny"],
  // worktree の中でも通すもの・worktree の外は通す
  ["sed -n '1,20p' a.ts", { cwd: WT }, null],
  ["git commit -F - <<'EOF'\nfix: x\nEOF", { cwd: WT }, null],
  ["cat a.ts | grep foo", { cwd: WT }, null],
  // .local/__worktree・~/.herdr/worktrees はハーネスが止めないので通す
  ["sed -i '' 's/a/b/' a.ts", { cwd: "/Users/x/dev/repo/.local/__worktree/feat-a" }, null],
  ["cat > a.ts <<'EOF'\nx\nEOF", { cwd: "/Users/x/.herdr/worktrees/repo/feat-a" }, null],
  ["sed -i '' 's/a/b/' a.ts", { cwd: "/Users/x/dev/repo" }, null],
  ["cat > a.ts <<'EOF'\nx\nEOF", {}, null],
  // サブエージェント
  ["cat src/a.ts", { agent_id: SUB }, "deny"],
  ["cat src/a.ts src/b.css tokens.css", { agent_id: SUB }, "deny"],
  ["sed -n '10,80p' src/a.ts", { agent_id: SUB }, "deny"],
  ["sed -n 10,80p src/a.ts", { agent_id: SUB }, "deny"],
  ["cd /x/repo && cat a.ts b.ts && cat c.md", { agent_id: SUB }, "deny"],
  ["cat a.ts && sed -n '1,20p' b.ts", { agent_id: SUB }, "deny"],
  ["cd /x/repo && git status", { agent_id: SUB }, null],
  ["cd /x/repo && cat a.ts | head", { agent_id: SUB }, null],
  // サブエージェントでも通すもの・main は通す
  ["cat a.ts | head -20", { agent_id: SUB }, null],
  ["cat a b c d", { agent_id: SUB }, null],
  ["cat docs/*.md", { agent_id: SUB }, null],
  ["cat -n a.ts", { agent_id: SUB }, null],
  ["grep -n foo a.ts", { agent_id: SUB }, null],
  ["cat src/a.ts", {}, null],
];

function run(command: string, extra: { cwd?: string; agent_id?: string } = {}): string | null {
  const out = Bun.spawnSync(["bun", HOOK], { stdin: Buffer.from(JSON.stringify({ tool_input: { command }, ...extra })) });
  const text = out.stdout.toString().trim();
  return text ? JSON.parse(text).hookSpecificOutput.permissionDecision : null;
}

for (const [command, want] of CASES) {
  test(`${want ?? "allow"}: ${command.replaceAll("\n", "⏎")}`, () => {
    expect(run(command)).toBe(want);
  });
}

for (const [command, extra, want] of CTX_CASES) {
  test(`${want ?? "allow"} (${extra.agent_id ? "sub" : extra.cwd?.includes("worktrees") ? "wt" : "main"}): ${command.replaceAll("\n", "⏎")}`, () => {
    expect(run(command, extra)).toBe(want);
  });
}

// 区切りの = は止めずに引用符を付けて通す（permissionDecision は付けない）
const QUOTE_CASES: [string, string][] = [
  ["echo ====; git status", "echo '===='; git status"],
  ["echo ===== && ls", "echo '=====' && ls"],
  ["echo == a ==; echo '=='", "echo '==' a '=='; echo '=='"],
];
for (const [command, want] of QUOTE_CASES) {
  test(`quote: ${command}`, () => {
    const out = Bun.spawnSync(["bun", HOOK], { stdin: Buffer.from(JSON.stringify({ tool_input: { command, description: "d" } })) });
    const h = JSON.parse(out.stdout.toString()).hookSpecificOutput;
    expect(h.permissionDecision).toBeUndefined();
    expect(h.updatedInput).toEqual({ command: want, description: "d" });
  });
}

test("reset --hard の ask に代わりの手順が付く", () => {
  const out = Bun.spawnSync(["bun", HOOK], { stdin: Buffer.from(JSON.stringify({ tool_input: { command: "git reset --hard origin/main" } })) });
  expect(JSON.parse(out.stdout.toString()).hookSpecificOutput.permissionDecisionReason).toContain("git switch -C");
});
