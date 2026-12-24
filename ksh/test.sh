#!/usr/bin/env bash
# 本家の test:bulk を分けて流す。使い方: bash ksh/test.sh 2/4
# 1 つの process に大勢のテストが同居するとモックが混ざって落ちるので、落ちたファイルだけ 1 つずつ流し直して判定する。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
unset GITHUB_ACTIONS # あると bun の出力の形が変わり、落ちたファイルを拾えない
part="${1%/*}"; parts="${1#*/}"; out="$(mktemp -d)"
if [ -n "${CI:-}" ]; then
  # 本家のテストの一部は本家の workflow を読む。このリポジトリには置かないので、テストの間だけ借りる。
  git fetch --quiet --depth 1 https://github.com/tianma-if/edgeever.git "refs/tags/$(cat ksh/UPSTREAM)"
  git restore --source=FETCH_HEAD --worktree -- .github/workflows
fi
skip='^tests/e2e/|^ksh/e2e/|^apps/ios/build/|^apps/mobile/ios/|table-storage-migration.integration|companion-learning.test|resource-upload-integration.test|desktop/src/main/(workbuddy-auth|acp-cleanup).test'
git ls-files | grep -E '\.(test|spec)\.(mjs|ts|tsx|js)$' | grep -vE "$skip" | awk -v p="$part" -v n="$parts" 'NR%n==p%n {print "./" $0}' > "$out/files"
echo "ファイル $(wc -l < "$out/files")"
xargs bun test < "$out/files" > "$out/first.log" 2>&1 && { tail -4 "$out/first.log"; exit 0; }
awk '/^[^ ]+\.(test|spec)\.[a-z]+:$/{f=$1} /^\(fail\)|^error:|Unhandled/{print f}' "$out/first.log" | sed 's/:$//;s|^\./||' | grep . | sort -u > "$out/again" || true
[ -s "$out/again" ] || { tail -60 "$out/first.log"; exit 1; }
echo "1 つずつ流し直す $(wc -l < "$out/again")"
bad=0
while read -r file; do
  bun test "./$file" > "$out/one.log" 2>&1 < /dev/null || { bad=1; echo "::error::$file"; tail -40 "$out/one.log"; }
done < "$out/again"
exit "$bad"
