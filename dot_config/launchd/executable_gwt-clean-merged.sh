#!/bin/zsh
# ~/dev/github.com/<owner> の下で worktree を持つリポジトリごとに、マージ済みの worktree を消す。
# 対象の owner は ~/.config/launchd/gwt-clean-merged-owners に 1 行 1 つで書く（chezmoi で暗号化して管理）
# 判定は gwt-clean-merged --auto（未コミットの変更があるもの・ロック中のものは残す）

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
source ~/.config/zsh/functions.zsh

echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] start (空き $(df -g /System/Volumes/Data | awk 'NR==2 {print $4}')GB) ==="

owners=(${(f)"$(grep -v '^#' ~/.config/launchd/gwt-clean-merged-owners 2>/dev/null)"})
(( ${#owners} )) || { echo "対象の owner がありません (~/.config/launchd/gwt-clean-merged-owners)" >&2; exit 1; }

for git_dir in ~/dev/github.com/${^owners}/*/.git(N/); do
  repo=${git_dir:h}
  # worktree が本体だけのリポジトリは飛ばす
  (( $(git -C "$repo" worktree list | wc -l) > 1 )) || continue
  echo "== ${repo}"
  (cd "$repo" && gwt-clean-merged --auto) 2>&1 | grep -E '^(削除|スキップ|完了|fatal|error)'
done

echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] done (空き $(df -g /System/Volumes/Data | awk 'NR==2 {print $4}')GB) ==="
