#!/bin/bash

# 標準入力からJSONデータを読み取る
input=$(cat)

# 利用率（5 時間・週）をファイルに残す（自律ループの停止判定用）
rate_limits_json=$(echo "$input" | jq -c '.rate_limits // empty' 2>/dev/null)
if [ -n "$rate_limits_json" ]; then
    printf '%s\n' "$rate_limits_json" > "$HOME/.claude/cache/rate-limits.json" 2>/dev/null
fi

# 現在の作業ディレクトリ名を取得
current_dir=$(echo "$input" | jq -r '.workspace.current_dir')
dir_name=$(basename "$current_dir")

# gitブランチ名を取得
branch=$(cd "$current_dir" 2>/dev/null && git branch --show-current 2>/dev/null || echo "")

# PRタイトルを取得（ブランチ単位で5分キャッシュ。PRなしの結果もキャッシュする）
PR_CACHE_TTL=300
PR_CACHE_DIR="${TMPDIR:-/tmp}/claude-statusline-pr-cache"
pr_title=""
if [ -n "$branch" ]; then
    mkdir -p "$PR_CACHE_DIR"
    cache_key=$(printf '%s:%s' "$current_dir" "$branch" | md5 -q)
    cache_file="$PR_CACHE_DIR/$cache_key"
    now=$(date +%s)
    if [ -f "$cache_file" ] && [ $((now - $(stat -f %m "$cache_file"))) -lt "$PR_CACHE_TTL" ]; then
        pr_title=$(cat "$cache_file")
    else
        pr_title=$(cd "$current_dir" 2>/dev/null && gh pr view --json title --jq '.title' 2>/dev/null || echo "")
        printf '%s' "$pr_title" > "$cache_file"
    fi
fi

# push/pull差分を取得
ahead_behind=""
if [ -n "$branch" ]; then
    # リモートブランチの存在確認とahead/behind情報を取得
    remote_branch=$(cd "$current_dir" 2>/dev/null && git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null || echo "")

    if [ -n "$remote_branch" ]; then
        # ahead/behindの数を取得
        counts=$(cd "$current_dir" 2>/dev/null && git rev-list --left-right --count "$remote_branch"...HEAD 2>/dev/null || echo "")

        if [ -n "$counts" ]; then
            behind=$(echo "$counts" | awk '{print $1}')
            ahead=$(echo "$counts" | awk '{print $2}')

            if [ "$ahead" -gt 0 ] && [ "$behind" -gt 0 ]; then
                ahead_behind=" \033[35m↑${ahead}↓${behind}\033[0m"
            elif [ "$ahead" -gt 0 ]; then
                ahead_behind=" \033[35m↑${ahead}\033[0m"
            elif [ "$behind" -gt 0 ]; then
                ahead_behind=" \033[35m↓${behind}\033[0m"
            fi
        fi
    fi
fi

# worktreeかどうかを判別し、メインリポジトリ名を取得
is_worktree=""
display_name="$dir_name"
if [ -f "$current_dir/.git" ]; then
    # .gitがファイルの場合はworktree
    # .gitファイルからメインリポジトリのパスを取得
    git_content=$(cat "$current_dir/.git")
    main_repo_path=$(echo "$git_content" | sed -n 's/^gitdir: \(.*\)\/\.git\/worktrees\/.*/\1/p')

    if [ -n "$main_repo_path" ]; then
        main_repo_name=$(basename "$main_repo_path")
        display_name="${main_repo_name}\033[90m/\033[0m\033[36m${dir_name}"
        is_worktree=" \033[33m[worktree]\033[0m"
    fi
fi

# 表示する区切りを segs に集め、最後に端末幅で折り返して出力する
segs=()

if [ -n "$is_worktree" ]; then
    # worktreeの場合: メインリポジトリ名/worktreeディレクトリ名 [worktree]
    printf -v seg '\033[36m%b\033[0m%b%b' "$display_name" "$is_worktree" "$ahead_behind"
elif [ -n "$branch" ]; then
    # 通常のリポジトリでブランチがある場合: ディレクトリ名 (ブランチ名) ↑↓
    printf -v seg '\033[36m%b\033[0m \033[90m(\033[0m\033[32m%s\033[0m\033[90m)\033[0m%b' "$display_name" "$branch" "$ahead_behind"
else
    printf -v seg '\033[36m%b\033[0m' "$display_name"
fi
segs+=("$seg")

if [ -n "$pr_title" ] && { [ -n "$is_worktree" ] || [ -n "$branch" ]; }; then
    printf -v seg '\033[35mPR:\033[0m \033[36m%s\033[0m' "$pr_title"
    segs+=("$seg")
fi

# 閾値に応じた色（50%未満: 緑 / 50-69%: 黄 / 70%以上: 赤）
pct_color() {
    if [ "$1" -ge 70 ]; then
        printf '\033[31m'
    elif [ "$1" -ge 50 ]; then
        printf '\033[33m'
    else
        printf '\033[32m'
    fi
}

# モデル名
seg=""
model=$(echo "$input" | jq -r '.model.display_name // empty')
if [ -n "$model" ]; then
    printf -v seg '\033[94m%s\033[0m' "$model"
fi

# エージェント状態（agy のみ。idle 以外は黄色）
agent_state=$(echo "$input" | jq -r '.agent_state // empty')
if [ -n "$agent_state" ]; then
    if [ "$agent_state" = "idle" ]; then
        printf -v seg '%s \033[90m[%s]\033[0m' "$seg" "$agent_state"
    else
        printf -v seg '%s \033[33m[%s]\033[0m' "$seg" "$agent_state"
    fi
fi
[ -n "$seg" ] && segs+=("$seg")

# コンテキスト使用率（used_percentage がなければ current_usage から算出）
ctx_pct=$(echo "$input" | jq -r '
  .context_window as $c
  | if $c == null then empty
    elif $c.used_percentage != null then $c.used_percentage
    elif $c.current_usage != null and ($c.context_window_size // 0) > 0 then
      (($c.current_usage.input_tokens // 0)
       + ($c.current_usage.cache_creation_input_tokens // 0)
       + ($c.current_usage.cache_read_input_tokens // 0)) * 100 / $c.context_window_size
    else empty end
  | floor' 2>/dev/null)
if [ -n "$ctx_pct" ]; then
    printf -v seg '%bctx:%s%%\033[0m' "$(pct_color "$ctx_pct")" "$ctx_pct"
    segs+=("$seg")
fi

# セッションコスト・経過時間・変更行数（agy の cost は数値の場合がある）
read -r cost duration_ms lines_added lines_removed <<< "$(echo "$input" | jq -r '
  [(if (.cost | type) == "number" then .cost else (.cost.total_cost_usd // "") end),
   (.cost.total_duration_ms? // ""),
   (.cost.total_lines_added? // ""), (.cost.total_lines_removed? // "")]
  | map(if . == "" then "-" else tostring end) | join(" ")')"

seg=""
if [ "$cost" != "-" ]; then
    printf -v seg '\033[33m$%.2f\033[0m' "$cost"
fi

if [ "$duration_ms" != "-" ]; then
    mins=$((${duration_ms%.*} / 60000))
    if [ "$mins" -ge 60 ]; then
        printf -v seg '%s \033[90m%dh%02dm\033[0m' "$seg" $((mins / 60)) $((mins % 60))
    else
        printf -v seg '%s \033[90m%dm\033[0m' "$seg" "$mins"
    fi
    seg=${seg# }
fi
[ -n "$seg" ] && segs+=("$seg")

if [ "$lines_added" != "-" ] || [ "$lines_removed" != "-" ]; then
    [ "$lines_added" = "-" ] && lines_added=0
    [ "$lines_removed" = "-" ] && lines_removed=0
    printf -v seg '\033[32m+%s\033[0m\033[90m/\033[0m\033[31m-%s\033[0m' "$lines_added" "$lines_removed"
    segs+=("$seg")
fi

# レート制限（5時間枠 / 週枠）
# Claude Code: rate_limits.*.used_percentage
# agy: quota.{gemini,3p}-{5h,weekly}.remaining_fraction（Claude/GPT 系のみ 3p 枠、それ以外は gemini 枠）
read -r rl_5h rl_7d <<< "$(echo "$input" | jq -r '
  def used(q): if q.remaining_fraction == null then "" else (1 - q.remaining_fraction) * 100 end;
  (if (((.model.id // "") + " " + (.model.display_name // "")) | ascii_downcase | test("claude|gpt|openai|anthropic|opus|sonnet|haiku")) then "3p" else "gemini" end) as $b
  | if .quota != null then
      [used(.quota["\($b)-5h"] // {}), used(.quota["\($b)-weekly"] // {})]
    else
      [(.rate_limits.five_hour.used_percentage // ""), (.rate_limits.seven_day.used_percentage // "")]
    end
  | map(if . == "" then "-" else (floor | tostring) end) | join(" ")' 2>/dev/null)"

# 表示が幅で切れても読めるよう、エージェント向けに最新の値をファイルにも残す（Claude Code のみ）
[ -n "$rate_limits_json" ] && [ -n "$rl_7d" ] && [ "$rl_7d" != "-" ] && printf '5h:%s%% 7d:%s%%\n' "$rl_5h" "$rl_7d" > "${TMPDIR:-/tmp}/claude-rate-limits.txt"

seg=""
if [ -n "$rl_5h" ] && [ "$rl_5h" != "-" ]; then
    printf -v seg '%b5h:%s%%\033[0m' "$(pct_color "$rl_5h")" "$rl_5h"
fi
if [ -n "$rl_7d" ] && [ "$rl_7d" != "-" ]; then
    printf -v seg '%s %b7d:%s%%\033[0m' "$seg" "$(pct_color "$rl_7d")" "$rl_7d"
    seg=${seg# }
fi
[ -n "$seg" ] && segs+=("$seg")

# 表示幅（ANSI を除き、マルチバイト文字は全角として数える。↑↓ なども 2 と数えるので少し早めに折り返す）
vis_width() {
    local s chars bytes
    s=$(printf '%s' "$1" | sed $'s/\033\\[[0-9;]*m//g')
    chars=$(LC_ALL=en_US.UTF-8; printf '%s' "${#s}")
    bytes=$(LC_ALL=C; printf '%s' "${#s}")
    echo $(( chars + (bytes - chars) / 2 ))
}

# Claude Code が左右に余白を取るぶんを引く
max_width=$(( ${COLUMNS:-200} - 4 ))
sep_plain=' | '
sep_ansi=$' \033[90m|\033[0m '
line=""
line_width=0
for seg in "${segs[@]}"; do
    w=$(vis_width "$seg")
    if [ -z "$line" ]; then
        line="$seg"
        line_width=$w
    elif [ $(( line_width + ${#sep_plain} + w )) -le "$max_width" ]; then
        line="$line$sep_ansi$seg"
        line_width=$(( line_width + ${#sep_plain} + w ))
    else
        printf '%s\n' "$line"
        line="$seg"
        line_width=$w
    fi
done
[ -n "$line" ] && printf '%s' "$line"
