#!/bin/zsh
# ~/dev/github.com/<owner> の下で worktree を持つリポジトリごとに、マージ済みの worktree を消す。
# 対象の owner は ~/.config/launchd/gwt-clean-merged-owners に 1 行 1 つで書く（chezmoi で暗号化して管理）
# 判定は gwt-clean-merged --auto（未コミットの変更があるもの・ロック中のものは残す）
# あわせて、3 日以上使っていない worktree の .build（Swift のビルド成果物）を消す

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

  # 3 日以上使っていない worktree の Swift の .build を消す（APFS クローンにならず 1 個 1〜2GB の実体になる）
  # 「使った」は .build（build.db・.lock）と、その worktree の HEAD・reflog の新しいほうの時刻で見る
  now=$(date +%s)
  git -C "$repo" worktree list --porcelain | awk '/^worktree /{sub(/^worktree /, ""); print}' | tail -n +2 |
  while IFS= read -r wt; do
    [[ -d "$wt/.build" ]] || continue
    wt_gitdir=$(git -C "$wt" rev-parse --absolute-git-dir 2>/dev/null) || continue
    [[ -e "$wt_gitdir/locked" ]] && continue
    last=0
    for f in "$wt/.build" "$wt/.build/build.db" "$wt/.build/.lock" "$wt_gitdir/HEAD" "$wt_gitdir/logs/HEAD"; do
      [[ -e "$f" ]] && (( $(stat -f %m "$f") > last )) && last=$(stat -f %m "$f")
    done
    (( now - last >= 3 * 86400 )) || continue
    echo "削除: .build ($(du -sh "$wt/.build" | cut -f1), $(( (now - last) / 86400 )) 日前) (${wt})"
    rm -rf "$wt/.build"
  done
done

# 30 日以上触っていないプロジェクトの node_modules を消す（npm・bun hoisted の node_modules は Spotlight の索引の大半を占める）
# 対象は ~/dev・~/Memo・~/Downloads の、ロックファイルがあるプロジェクトだけ（入れ直しで同じ版に戻せるもの）。
# 隠しフォルダの中（worktree など）は索引されず pnpm のクローンで小さいので見ない
# 「触った」はプロジェクトの 3 階層までのファイル（node_modules・隠しファイル・ビルド成果物を除く）の新しい時刻で見る
# GWT_CLEAN_DRY_RUN=1 なら消さずに一覧だけ出す
now=$(date +%s)
# 触っていなくても実行時に使うもの（Claude のプラグイン・マーケットプレイス、LaunchAgent が動かすもの）は消さない
keep=(${(f)"$(grep -hoE "$HOME/dev/[^\"<]+" ~/.claude/plugins/installed_plugins.json ~/.claude/plugins/known_marketplaces.json \
  ~/Library/LaunchAgents/*.plist 2>/dev/null | sort -u)"})
find ~/dev ~/Memo ~/Downloads \( -name '.*' -o -name node_modules \) -prune -name node_modules -type d -print 2>/dev/null |
while IFS= read -r nm; do
  proj=${nm:h}
  locks=($proj/(package-lock.json|bun.lock|bun.lockb|pnpm-lock.yaml|yarn.lock)(N))
  (( ${#locks} )) || continue
  used=0
  for k in $keep; do [[ $proj == $k || $proj == $k/* || $k == $proj/* ]] && { used=1; break; }; done
  (( used )) && continue
  last=$(find "$proj" -maxdepth 3 \( -name node_modules -o -name '.*' -o -name dist -o -name build -o -name out \) -prune \
    -o -type f -print0 2>/dev/null | xargs -0 stat -f %m 2>/dev/null | sort -nr | head -1)
  [[ -n $last ]] || continue
  (( now - last >= 30 * 86400 )) || continue
  echo "削除: node_modules ($(du -sh "$nm" | cut -f1), $(( (now - last) / 86400 )) 日前) (${proj})"
  [[ -n $GWT_CLEAN_DRY_RUN ]] || rm -rf "$nm"
done

echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] done (空き $(df -g /System/Volumes/Data | awk 'NR==2 {print $4}')GB) ==="
