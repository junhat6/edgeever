# KSH の資料置き場 (EdgeEver の改造版)

[EdgeEver](https://github.com/tianma-if/edgeever) を、KSH の運営 3 人が同じ資料を同時に編集できるように直した非公式の版。https://ksh-docs.junhat6.com で動いている。ライセンスは本家と同じ AGPL-3.0 で、動いている版のソースはいつもこの `main`。

## 本家との違い

| したこと | 場所 |
| --- | --- |
| 別の段落の変更は自動で合成し、同じ段落だけ「どちらを残しますか」と聞く | `packages/shared/src/ksh-merge.ts`、`apps/web/src/ksh/` |
| 自分の変更は約 2 秒で送り、相手の変更は約 3 秒ごとに見に行く | `apps/web/src/ksh/useKshPulse.ts` |
| 「前回から変わった所」と、だれがいつ変えたかの履歴 | `apps/web/src/ksh/KshChangesPanel.tsx`、`apps/api/src/ksh/`、`migrations/9001_*` |
| AI (MCP) が人の書いた文を黙って上書きできない | `apps/api/src/ksh/memo-versions.ts` |

本家のファイルに足した行はなるべく少なくし、`KSH:` と書いてある。文字単位のリアルタイム編集はしない (編集画面の大改造になり、本家の更新が取り込めなくなるため)。

## 本番に出る道

`.github/workflows/ksh.yml` の 1 本だけ。

- 毎週月曜 4:17 に本家の最新の正式版を取り込み、テストが全部通れば `main` に入れて本番に出す
- `main` に push しても、同じテストを通ってから出る
- 今すぐ出すときは Actions の「ksh-docs」で Run workflow

止まったとき、本番は前の版のまま動く。mini の Orca の予約が月曜の朝に見に行き、失敗していたら AI が直す。

## ぶつかったとき・テストが落ちたとき

```sh
git switch -c fix/upstream main
bash ksh/merge-upstream.sh v2.75.0   # 本家の最新のタグ。ぶつかったファイルに <<<<<<< が入る
# 直してから
bun install && bun run typecheck && bun run lint
git add -A && git commit -m "chore: 本家 v2.75.0 を取り込む"
```

PR を出し、テストが通ったら merge する。テストを消す・飛ばす、合成の決まりを緩める直し方はしない。

## 手元で動かす

```sh
bun install && bun run build:web && bun run dev   # http://127.0.0.1:5173 (作り物の資料だけ)
bun ksh/e2e/setup.mjs           # 作り物の 3 アカウント
node ksh/e2e/collab.mjs         # 3 人の同時編集をブラウザで確かめる
bash ksh/test.sh 1/1            # 本家のテスト
```

## 鍵

`CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` は environment「production」にあり、`main` からしか使えない。この鍵はじゅんさん個人の Cloudflare 全体に届くので、ほかの人に書き込み権限を渡さない。
