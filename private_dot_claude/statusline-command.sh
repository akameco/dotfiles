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

# エージェント状態（agy のみ。idle 時は隠し、作業中などのみ黄色で表示）
agent_state=$(echo "$input" | jq -r '.agent_state // empty')
if [ -n "$agent_state" ] && [ "$agent_state" != "idle" ]; then
    printf -v seg '%s \033[33m[%s]\033[0m' "$seg" "$agent_state"
    seg=${seg# }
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

# セッションコスト・経過時間・変更行数（agy は .cost.total_usd 形式、数値の場合もある）
read -r cost duration_ms lines_added lines_removed <<< "$(echo "$input" | jq -r '
  [(if (.cost | type) == "number" then .cost else (.cost.total_cost_usd // .cost.total_usd // "") end),
   (.cost.total_duration_ms? // ""),
   (.cost.total_lines_added? // ""), (.cost.total_lines_removed? // "")]
  | map(if . == "" then "-" else tostring end) | join(" ")')"

# 経過時間が無ければ transcript_path の作成時刻から算出（agy 用）
if [ "$duration_ms" = "-" ]; then
    transcript_path=$(echo "$input" | jq -r '.transcript_path // empty')
    if [ -n "$transcript_path" ] && [ -f "$transcript_path" ]; then
        birth=$(stat -f %B "$transcript_path" 2>/dev/null)
        if [[ "$birth" =~ ^[0-9]+$ ]] && [ "$birth" -gt 0 ]; then
            elapsed=$(( $(date +%s) - birth ))
            [ "$elapsed" -lt 0 ] && elapsed=0
            duration_ms=$(( elapsed * 1000 ))
        fi
    fi
fi

seg=""
if [ "$cost" != "-" ]; then
    LC_NUMERIC=C printf -v seg '\033[33m$%.2f\033[0m' "$cost"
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

# 変更行数が無ければ未コミット差分から算出（agy 用）
if [ "$lines_added" = "-" ] && [ "$lines_removed" = "-" ] && { [ -n "$branch" ] || [ -n "$is_worktree" ]; }; then
    diff_stats=$(cd "$current_dir" 2>/dev/null && git diff --numstat HEAD 2>/dev/null | awk '$1 ~ /^[0-9]+$/ { a += $1 } $2 ~ /^[0-9]+$/ { d += $2 } END { if (a + d > 0) printf "%d %d", a, d }')
    if [ -n "$diff_stats" ]; then
        read -r lines_added lines_removed <<< "$diff_stats"
    fi
fi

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

# モード表示（agy の cycle_mode: plan / auto / accept-edits のときのみ表示）
cycle_mode=$(echo "$input" | jq -r '.cycle_mode // empty')
if [ -n "$cycle_mode" ]; then
    case "$cycle_mode" in
        plan)         printf -v seg '\033[36mplan\033[0m' ;;
        auto)         printf -v seg '\033[33mauto\033[0m' ;;
        accept-edits) printf -v seg '\033[35maccept-edits\033[0m' ;;
        *)            printf -v seg '\033[33m%s\033[0m' "$cycle_mode" ;;
    esac
    segs+=("$seg")
fi

# 端末幅を取得（agy: JSON の .terminal_width / Claude Code: 環境変数 COLUMNS / フォールバック: 200）
term_width=$(echo "$input" | jq -r '(.terminal_width // empty) | floor' 2>/dev/null)
if ! [[ "$term_width" =~ ^[0-9]+$ ]] || [ "$term_width" -le 0 ]; then
    term_width="${COLUMNS:-200}"
fi
if ! [[ "$term_width" =~ ^[0-9]+$ ]] || [ "$term_width" -le 0 ]; then
    term_width=200
fi
# 左右の余白ぶんを引く
max_width=$(( term_width - 4 ))
[ "$max_width" -lt 1 ] && max_width=$term_width

# セグメントを画面幅に収まるよう折り返して結合する（1回の perl 呼び出しで正確な表示幅と ANSI 色を維持）
if [ "${#segs[@]}" -gt 0 ]; then
    /usr/bin/perl -CSDA -e '
        use strict;
        use warnings;

        my $max_width = shift @ARGV;

        sub char_width {
            my ($c) = @_;
            return 0 if $c =~ /\p{Mn}|\p{Me}|\p{Cf}/;
            return 2 if $c =~ /\p{East_Asian_Width=W}|\p{East_Asian_Width=F}/;
            return 1;
        }

        sub vis_width {
            my ($s) = @_;
            $s =~ s/\e\[[0-9;]*m//g;
            my $w = 0;
            $w += char_width($_) for split //, $s;
            return $w;
        }

        sub wrap_seg {
            my ($s, $max_w) = @_;
            my @out;
            my $cur = "";
            my $cur_w = 0;
            my $active_sgr = "";
            my $i = 0;
            my $len = length($s);
            while ($i < $len) {
                if (substr($s, $i) =~ /\A(\e\[([0-9;]*)m)/) {
                    my ($seq, $code) = ($1, $2);
                    $cur .= $seq;
                    if ($code eq "" || $code eq "0") {
                        $active_sgr = "";
                    } else {
                        $active_sgr .= $seq;
                    }
                    $i += length($seq);
                    next;
                }
                my $ch = substr($s, $i, 1);
                my $cw = char_width($ch);
                if ($cw > 0 && $cur_w > 0 && $cur_w + $cw > $max_w) {
                    $cur .= "\e[0m" if $active_sgr ne "";
                    push @out, $cur;
                    $cur = $active_sgr;
                    $cur_w = 0;
                }
                $cur .= $ch;
                $cur_w += $cw;
                $i++;
            }
            push @out, $cur if $cur ne "" || !@out;
            return @out;
        }

        my $sep_ansi = " \e[90m|\e[0m ";
        my $sep_w = 3;
        my @lines;
        my $line = "";
        my $line_w = 0;

        for my $seg (@ARGV) {
            my $w = vis_width($seg);
            if ($line ne "" && $line_w + $sep_w + $w <= $max_width) {
                $line .= $sep_ansi . $seg;
                $line_w += $sep_w + $w;
                next;
            }
            if ($line ne "") {
                push @lines, $line;
                $line = "";
                $line_w = 0;
            }
            if ($w <= $max_width) {
                $line = $seg;
                $line_w = $w;
            } else {
                my @wrapped = wrap_seg($seg, $max_width);
                if (@wrapped > 1) {
                    push @lines, @wrapped[0 .. $#wrapped - 1];
                }
                $line = $wrapped[-1];
                $line_w = vis_width($line);
            }
        }
        push @lines, $line if $line ne "";
        print join("\n", @lines);
    ' "$max_width" "${segs[@]}"
fi
