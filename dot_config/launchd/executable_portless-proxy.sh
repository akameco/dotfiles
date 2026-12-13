#!/bin/zsh
# launchd（/Library/LaunchDaemons/sh.portless.proxy.plist, root）から portless のプロキシを起動する。
# mise の upgrade で node・portless の版やインストール先の配置が変わっても、起動のたびにここで解決し直す。
# plist に dist/cli.js などの中のパスを直書きすると、配置が変わった時点で MODULE_NOT_FOUND の再起動ループになる。

mise_installs=/Users/akameco/.local/share/mise/installs
export PATH="$mise_installs/node/latest/bin:/usr/bin:/bin:/usr/sbin:/sbin"

echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] portless proxy (re)start ==="

for bin in \
  "$mise_installs/npm-portless/latest/node_modules/.bin/portless" \
  "$mise_installs/npm-portless/latest/bin/portless"; do
  if [[ -x $bin ]]; then
    exec "$bin" proxy start --foreground --port 443 --https --skip-trust
  fi
done

echo "portless が見つからない（mise の upgrade 中かもしれない）。30 秒後に launchd が起動し直す"
sleep 30
exit 1
