#!/usr/bin/env bash
# 本家の正式版を取り込む。使い方: bash ksh/merge-upstream.sh v2.75.0
# ぶつからなければ 1 つのコミットを作って 0 で終わる。ぶつかれば印 (<<<<<<<) を入れたまま、ファイル名を出して 1 で終わる。
# 普通の git merge を使わないのは、本家の .github/workflows の変更が履歴に入ると、Actions の権限では push できないため。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
tag="$1"; last="$(cat ksh/UPSTREAM)"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "版の名前が変です: $tag" >&2; exit 2; }
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "先に変更をコミットしてください" >&2; exit 2; }
git fetch --quiet --no-tags https://github.com/tianma-if/edgeever.git "+refs/tags/$last:refs/ksh/last" "+refs/tags/$tag:refs/ksh/next"

out="$(git merge-tree --write-tree --name-only --merge-base=refs/ksh/last HEAD refs/ksh/next)" && clean=1 || clean=0
tree="$(head -1 <<<"$out")"
git cat-file -e "$tree^{tree}"
git read-tree -u --reset "$tree"
# 動かすのは自分の workflow だけ
git rm -r -q -f --ignore-unmatch .github/workflows
git checkout HEAD -- .github/workflows
echo "$tag" > ksh/UPSTREAM; git add ksh/UPSTREAM

conflicts="$( [ "$clean" = 1 ] || sed -n '2,/^$/p' <<<"$out" | grep -v '^$' | grep -v '^\.github/workflows/' || true)"
if [ -n "$conflicts" ]; then echo "本家 $tag とぶつかったファイル:"; echo "$conflicts"; exit 1; fi
git commit -q -m "chore: 本家 $tag を取り込む" -m "EdgeEver-Upstream-Commit: $(git rev-parse 'refs/ksh/next^{commit}')"
echo "本家 $last → $tag を取り込みました"
