#!/usr/bin/env bun
// Bash の git reset --hard と force push（--force-with-lease 以外）を、フラグの順番によらず確認待ちにする。
// permissions.deny は前方一致なので `git reset -q --hard` や `git -C x reset --hard` をすり抜ける。
// あわせて、zsh で必ず失敗する `B="agent-browser --session x"; $B open …` と `echo ====` の形、
// python3 のヒアドキュメントでのファイルの書き換え（Edit ツールか bun を使う方針）を実行前に止める。
// worktree の中（cwd に /.claude/worktrees/）では sed -i・heredoc での書き込みを、サブエージェント（入力に agent_id）
// では cat・sed -n だけでファイルを見るコマンドを止め、Write/Edit・Read へ誘導する（2026-11-16 の retro）。
// 2026-11-23 の retro: `echo ====` は止めずに引用符を付けて通す（updatedInput）。検査の出力を | tail・head に通して
// && git commit・push へ続ける形（終了コードが消える）を止める。cat の && の連結も見る。
// worktree の判定は /.claude/worktrees/（EnterWorktree）だけ。.local/__worktree・~/.herdr/worktrees の書き込みは
// ハーネスに拒否されない（11-16〜23 で 914 回中、隔離による失敗 0）。
// 2026-11-30 の retro: `herdr tab list`（全ワークスペースを返す）の結果で `herdr tab close` を回す形は ask にする。
// 「このタブ以外を閉じて」で別ワークスペースの司令塔まで 25 タブ閉じた（11-26）。1 つだけ閉じる普通の使い方は通す。

const RULES: [RegExp, string][] = [
  [/\bgit\b[^;&|\n]*\breset\b[^;&|\n]*\s--hard\b/, "git reset --hard"],
  [/\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*\s(--force(?=\s|$)|-f(?=\s|$)|\+\S)/, "force push（--force-with-lease を使う）"],
];

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n.*?\n\s*\2(?=\s|$)/gs;
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const BASH_C = /\bbash\s+-c\s+('[^']*'|"(?:\\.|[^"\\])*")/g;
const ASSIGN = /(?:^|[;&|\n]|\s)(?:export\s+|local\s+)?([A-Za-z_]\w*)=(["'])([^"'\n]*\s[^"'\n]*)\2/g;

type Decision = ["ask" | "deny", string];

export function stripLiterals(command: string): string {
  // heredoc の本文や引用符の中（commit メッセージ・正規表現の文字列など）は実行されないので判定から外す
  return command.replace(HEREDOC, "").replace(QUOTED, "''");
}

export function wordSplitUse(command: string): [string, string] | null {
  // Bash ツールのシェルは zsh なので変数は単語分割されず、"cmd --opt" 全体が 1 つのコマンド名になる。
  // heredoc の本文（#!/bin/bash のスクリプト）と bash -c の中は bash で動くので見ない。
  // 代入の値は引用符の中にあるので stripLiterals は使わない
  const code = command.replace(HEREDOC, "").replace(BASH_C, "''");
  for (const [, name, , value] of code.matchAll(ASSIGN)) {
    if (!/^[\w./~-]+\s+\S/.test(value.trim())) continue; // 「コマンド 引数…」の形（"node /x/a.mjs" も。使う側がコマンドの位置かは下で見る）
    if (new RegExp(String.raw`(?:^|[;&|\n(]|\bthen\b|\bdo\b)\s*\$\{?${name}\}?(?=\s|$)`).test(code)) return [name, value];
  }
  return null;
}

export function equalsWord(command: string): string | null {
  // zsh は `=` で始まる語を `=cmd` → cmd のパスに展開するので、`echo ====` や `[ a == b ]` は「= not found」で失敗する。
  // [[ ]] と (( )) の中は展開されないので外す
  const code = stripLiterals(command).replace(/\[\[.*?\]\]/gs, "").replace(/\(\(.*?\)\)/gs, "");
  return code.match(/(?:^|[\s;&|(])(={2,})(?=[\s;&|)]|$)/)?.[1] ?? null; // 1 文字の = は展開されない（[ a = b ] は通る）
}

export function quoteEqualsWords(command: string): string | null {
  // `echo ====` のような区切りの語に引用符を付けた形を返す。[ ] / test の中の == は意味が変わりうるので null（deny のまま）
  const mask = (s: string, re: RegExp) => s.replace(re, (m) => "\0".repeat(m.length));
  let masked = mask(command, HEREDOC);
  masked = mask(masked, QUOTED);
  masked = mask(masked, /\[\[.*?\]\]/gs);
  masked = mask(masked, /\(\(.*?\)\)/gs);
  const re = /(^|[\s;&|(])(={2,})(?=[\s;&|)]|$)/g;
  const hits = [...masked.matchAll(re)].map((m) => ({ at: m.index! + m[1]!.length, len: m[2]!.length }));
  if (hits.length === 0) return null;
  for (const { at } of hits) {
    const segment = masked.slice(0, at).split(/[;&|\n]/).pop() ?? "";
    if (/(?:^|[\s(])(?:\[|test)\s/.test(segment)) return null;
  }
  let out = command;
  for (const { at, len } of hits.reverse()) out = `${out.slice(0, at)}'${out.slice(at, at + len)}'${out.slice(at + len)}`;
  return out;
}

export function maskedCheckThenShip(command: string): boolean {
  // `pnpm lint 2>&1 | tail -5 && git commit …`: パイプの終了コードは tail のものになり、検査が落ちても commit・push に進む
  if (/\bpipefail\b/.test(command)) return false;
  const code = stripLiterals(command).replaceAll(/\d?>&\d/g, "");
  return /\b(?:typecheck|lint|format:check|test|build)\b[^;&|\n]*\|\s*(?:tail|head|grep(?!\s+-\w*q))\b[^;&\n]*&&[^;\n]*?\b(?:git\s+(?:-C\s+\S+\s+)?(?:commit|push)|gh\s+pr\s+merge)\b/.test(code);
}

export function pythonRewrite(command: string): boolean {
  // `python3 - <<'EOF'` の本文で open(...).read() → replace → write する形（ファイルの書き換え）
  return /\bpython3?(?:\s+-\w+)*\s+-\s*<</.test(command) && /\bopen\(/.test(command) && /\.write\(|\.write_text\(/.test(command);
}

export function shellRewrite(command: string): string | null {
  // `sed -i`・`cat > f <<EOF`・`tee f <<EOF` でのファイルの作成・書き換え。heredoc の本文は見ない
  const code = command.replace(HEREDOC, "<<");
  if (/(?:^|[;&|\n(]|\s)sed\s+(?:-\w*\s+)*-i\b|(?:^|[;&|\n(]|\s)sed\s+-\w*i\b/.test(code)) return "sed -i";
  const catRedirect = /\bcat\b[^;&|\n]*>>?\s*\S+[^;&|\n]*<</.test(code) || /\bcat\b[^;&|\n]*<<[^;&|\n]*>>?\s*\S+/.test(code);
  const teeFile = /\btee\s+(-a\s+)?[^\s<-][^;&|\n]*<</.test(code);
  if (catRedirect || teeFile) {
    return "heredoc での書き込み";
  }
  return null;
}

export function herdrCloseAllWorkspaces(command: string): boolean {
  const code = stripLiterals(command);
  return /\bherdr\s+tab\s+list\b(?![^|;)\n]*--workspace)[\s\S]*\bherdr\s+tab\s+close\b/.test(code);
}

export function pkillTrailingOption(command: string): string | null {
  // macOS の pkill・pgrep は最初のパターンより後ろの `-n` などもパターンとして扱い、その文字を含む無関係のプロセスまで
  // 対象にする（2026-12-27: `pkill -f 'target/release/hayate' -n` で Rex のタブがまとめて落ちた）
  const code = stripLiterals(command).replace(/\\\n/g, " ").replace(/\d?>&\d|&>>?\s*\S+|\d?>>?\s*[^\s;&|)]+/g, " ");
  const calls = /(?:^|[;&|\n(`{!]|\b(?:then|do|else|sudo|command|xargs)\b)\s*(?:\/usr\/bin\/)?(?:pkill|pgrep)(?=\s)([^;&|\n)`]*)/g;
  for (const [, args] of code.matchAll(calls)) {
    let seenPattern = false;
    let isValue = false;
    for (const word of args!.trim().split(/\s+/)) {
      if (word.startsWith("#") || (word === "--" && !isValue)) break;
      if (isValue) isValue = false;
      else if (!/^-./.test(word)) seenPattern = true;
      else if (seenPattern) return word;
      else isValue = /^-[a-z]*[FGPUdgtu]$/.test(word); // 値を別の語で取るオプション（-u akameco など）
    }
  }
  return null;
}

export type Ctx = { cwd?: string; agentId?: string };

export function catForRead(command: string): boolean {
  // サブエージェントが 1〜3 ファイルを cat・sed -n で見るだけのコマンド。Read を通さないと、あとの Edit・Write が
  // 「File has not been read yet」で失敗する（2026-11-16 の retro: 119 回のうち 106 回がこの形と巻き添え）
  // `cd X && cat a && cat b` のような && の連結も見る（2026-11-23 の retro: 連結ですり抜けた 4 件）
  const parts = command.trim().split(/\s*&&\s*/);
  if (parts.some((p) => /[|;&<>`$]|\n/.test(p) || p === "")) return false; // パイプ・; ・リダイレクト・展開があるものは対象外
  const file = String.raw`[^\s*?\[\-][^\s*?\[]*`; // オプションとグロブは対象外
  const look = (p: string) =>
    new RegExp(String.raw`^cat(?:\s+${file}){1,3}$`).test(p) || new RegExp(String.raw`^sed\s+-n\s+'?\d+(,\d+)?p'?\s+${file}$`).test(p);
  const cd = (p: string) => new RegExp(String.raw`^cd\s+${file}$`).test(p);
  return parts.some(look) && parts.every((p) => look(p) || cd(p));
}

export function decide(command: string, ctx: Ctx = {}): Decision | null {
  if (pythonRewrite(command)) {
    return ["deny", "ファイルの書き換えは Edit ツールで行う（複数箇所は replace_all）。使い捨ての処理は bun -e で書く（python3 は使わない方針）"];
  }
  if (ctx.cwd?.includes("/.claude/worktrees/")) {
    const rw = shellRewrite(command);
    if (rw) return ["deny", `worktree の中では ${rw} が拒否される。ファイルの作成は Write、書き換えは Read してから Edit ツールで行う`];
  }
  if (ctx.agentId && catForRead(command)) {
    return ["deny", "ファイルは Read ツールで読む（範囲は offset・limit）。cat・sed -n で見ただけでは既読にならず、あとの Edit・Write が失敗する"];
  }
  const trailing = pkillTrailingOption(command);
  if (trailing) {
    return [
      "deny",
      `macOS の pkill・pgrep はパターンの後ろの「${trailing}」もパターンとして扱い、無関係のプロセスまで対象にする。` +
        "オプションはパターンより前に書き（例: pkill -n -f 'foo'）、先に同じ引数の pgrep で対象を確かめる。起動時に控えた PID があれば kill <pid> で止める",
    ];
  }
  if (maskedCheckThenShip(command)) {
    return [
      "deny",
      "検査の出力を | tail・head に通すと終了コードが消え、失敗しても commit・push に進む。" +
        "検査は > .local/check.log 2>&1; echo exit=$? で走らせて終了コードを確かめ、0 のときだけ別のコマンドで commit・push する（つなぐなら set -o pipefail）",
    ];
  }
  const eq = equalsWord(command);
  if (eq && !quoteEqualsWords(command)) {
    return ["deny", `zsh は「${eq}」のような = で始まる語をコマンドのパスに展開して失敗する。'${eq}' と引用符で囲むか、比較は [[ ]] を使う`];
  }
  const split = wordSplitUse(command);
  if (split) {
    const [name, value] = split;
    return [
      "deny",
      `zsh は $${name} を単語分割しないので「${value}」が 1 つのコマンド名として扱われ失敗する。` +
        '関数（例: ab() { agent-browser --session x "$@"; }）か配列で書き直す。' +
        "agent-browser なら export AGENT_BROWSER_SESSION=<名前> で渡す",
    ];
  }
  if (herdrCloseAllWorkspaces(command)) {
    return [
      "ask",
      "herdr tab list は全ワークスペースのタブを返すので、ほかのワークスペースのタブ（司令塔など）まで閉じる。" +
        'まとめて閉じるのは herdr tab list --workspace "$HERDR_WORKSPACE_ID" の自分のワークスペースだけにする',
    ];
  }
  const stripped = stripLiterals(command);
  const hit = RULES.find(([pattern]) => pattern.test(stripped));
  if (!hit) return null;
  const alt = hit[1] === "git reset --hard" ? "。最新の main に合わせるだけなら `git fetch origin main` のあと `git switch -C <ブランチ> origin/main`" : "";
  return ["ask", `${hit[1]} は他のセッションのコミットを消す恐れがあるため確認します${alt}`];
}

if (import.meta.main) {
  const input = JSON.parse(await Bun.stdin.text());
  const command: string = input?.tool_input?.command ?? "";
  const result = decide(command, { cwd: input?.cwd, agentId: input?.agent_id });
  const quoted = result ? null : quoteEqualsWords(command);
  if (quoted) {
    // permissionDecision は付けない（通常の権限判定・auto mode の判定はそのまま走る）
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...input.tool_input, command: quoted } } }));
  } else if (result) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: result[0],
        permissionDecisionReason: result[1],
      },
    }));
  }
}
