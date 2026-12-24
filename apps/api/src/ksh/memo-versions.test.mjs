import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { sha256 } from "../hash-utils.ts";
import { fetchEdgeEverApp } from "../index.ts";
import { createSelfHostedStorageAdapter } from "../self-hosted-storage-adapter.ts";

const migrations = new URL("../../../../migrations/", import.meta.url);
let sqlite, call, mcp;

beforeEach(async () => {
  sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const name of readdirSync(migrations).filter((value) => value.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
  sqlite.exec(`INSERT OR IGNORE INTO workspaces (id, name, is_personal) VALUES ('ws_default', 'KSH', 1), ('ws_other', 'Other', 1);
    INSERT INTO notebooks (id, workspace_id, name) VALUES ('nb', 'ws_default', 'N')`);
  for (const [user, name, workspace] of [["rion", "りおん", "ws_default"], ["mame", "まめ", "ws_default"], ["other", "外", "ws_other"]]) {
    sqlite.query("INSERT INTO users (id, username, password_hash, display_name) VALUES (?, ?, 'x', ?)").run(`usr_${user}`, user, name);
    sqlite.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'member')").run(workspace, `usr_${user}`);
    sqlite.query("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
      .run(`s_${user}`, `usr_${user}`, await sha256(`t_${user}`), new Date(Date.now() + 86_400_000).toISOString());
  }
  for (const name of ["mame", "bot"]) sqlite.query("INSERT INTO api_tokens (id, workspace_id, name, token_hash, scopes_json) VALUES (?, 'ws_default', ?, ?, ?)")
    .run(`tok_${name}`, name, await sha256(`k_${name}`), JSON.stringify(["read:memos", "write:memos"]));
  const env = { storage: createSelfHostedStorageAdapter(sqlite, "/tmp/ksh-versions-test"), EDGE_EVER_AUTH_PASSWORD: "x" };
  const send = (path, token, method, body) => fetchEdgeEverApp(new Request(`https://n.example.com${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, ...(body ? { body: JSON.stringify(body) } : {}),
  }), env, { waitUntil: () => {}, passThroughOnException: () => {} });
  call = async (user, method, path, body) => { const response = await send(path, `t_${user}`, method, body); return { status: response.status, ...await response.json() }; };
  mcp = async (key, name, args) => (await (await send("/mcp", `k_${key}`, "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json()).result;
});

const create = async (contentMarkdown) => (await call("rion", "POST", "/api/v1/memos", { notebookId: "nb", title: "題", contentMarkdown })).memo;
const save = async (user, memo, contentMarkdown) => {
  const { editSession } = await call(user, "POST", `/api/v1/memos/${memo.id}/edit-sessions`, {});
  return call(user, "PATCH", `/api/v1/memos/${memo.id}`, { expectedRevision: memo.revision, expectedContentHash: memo.contentHash, editSessionId: editSession.id, contentMarkdown });
};

describe("ksh memo versions", () => {
  test("保存のたびに、書いた人つきで版が残る", async () => {
    const first = await create("いち\n\nに");
    const second = await save("mame", first, "いち\n\nに B");
    expect(second.status).toBe(200);
    const result = await call("rion", "GET", `/api/v1/ksh/memos/${first.id}/changes?since=${first.revision}`);
    expect(result.versions.map((version) => [version.actor, version.isMe])).toEqual([["りおん", true], ["まめ", false]]);
    const { version } = await call("rion", "GET", `/api/v1/ksh/memos/${first.id}/versions/${first.revision}`);
    expect(version.content.contentJson.content.length).toBe(2);
  });

  test("最後に見た版から後だけを返す", async () => {
    const first = await create("いち");
    await call("rion", "POST", `/api/v1/ksh/memos/${first.id}/seen`, { revision: first.revision });
    expect((await call("rion", "GET", `/api/v1/ksh/memos/${first.id}/changes`)).versions).toEqual([]);
    await save("mame", first, "いち\n\n足した");
    const result = await call("rion", "GET", `/api/v1/ksh/memos/${first.id}/changes`);
    expect([result.seen.revision, result.versions.length]).toEqual([first.revision, 2]);
    // 古い番号で上書きして「見た」を巻き戻さない
    await call("rion", "POST", `/api/v1/ksh/memos/${first.id}/seen`, { revision: result.revision });
    await call("rion", "POST", `/api/v1/ksh/memos/${first.id}/seen`, { revision: first.revision });
    expect((await call("rion", "GET", `/api/v1/ksh/memos/${first.id}/changes`)).seen.revision).toBe(result.revision);
  });

  test("別の置き場の人には見えない", async () => {
    const memo = await create("ひみつ");
    for (const path of ["changes", `versions/${memo.revision}`]) expect((await call("other", "GET", `/api/v1/ksh/memos/${memo.id}/${path}`)).status).toBe(404);
  });

  test("ほぼ同時の 2 つの保存は、片方だけが通る", async () => {
    const memo = await create("いち\n\nに");
    const results = await Promise.all([save("rion", memo, "いち A\n\nに"), save("mame", memo, "いち\n\nに B")]);
    expect(results.map((item) => item.status).sort()).toEqual([200, 409]);
  });

  test("AI は番号なしで本文を書き換えられず、古い番号なら合成される", async () => {
    const memo = await create("いち\n\nに");
    expect((await mcp("mame", "update_memo", { memoId: memo.id, contentMarkdown: "ぜんぶ消す" })).structuredContent.error.code).toBe("expected_revision_required");
    await save("rion", memo, "いち 人が書いた\n\nに");
    const merged = await mcp("mame", "update_memo", { memoId: memo.id, contentMarkdown: "いち\n\nに AI が書いた", expectedRevision: memo.revision });
    expect(merged.isError).toBe(false);
    const { memo: now } = await call("rion", "GET", `/api/v1/memos/${memo.id}`);
    expect(now.contentMarkdown.trim()).toBe("いち 人が書いた\n\nに AI が書いた");
    const clash = await mcp("bot", "update_memo", { memoId: memo.id, contentMarkdown: "いち ちがう文\n\nに", expectedRevision: memo.revision });
    expect(clash.isError).toBe(true);
    expect((await call("rion", "GET", `/api/v1/memos/${memo.id}`)).memo.revision).toBe(now.revision);
    // 題名だけの変更は、これまでどおり番号なしで通る
    expect((await mcp("bot", "update_memo", { memoId: memo.id, title: "新しい題" })).isError).toBe(false);
    const { versions } = await call("rion", "GET", `/api/v1/ksh/memos/${memo.id}/changes?since=-1`);
    expect(versions.map((version) => version.actor)).toEqual(["りおん", "まめの AI", "AI (bot)"]);
  });

  test("ノートブックを絞った鍵でも、書ける場所なら合成し、書けない場所の文は漏らさない", async () => {
    const limit = (value) => sqlite.query("UPDATE api_tokens SET notebook_access_json = ?, notebook_access_level = 'write' WHERE id = 'tok_bot'").run(JSON.stringify(value));
    const memo = await create("いち\n\nに");
    await save("rion", memo, "いち ひみつ\n\nに");
    const update = (contentMarkdown) => mcp("bot", "update_memo", { memoId: memo.id, contentMarkdown, expectedRevision: memo.revision });
    limit([]);
    const denied = await update("いち 別の文\n\nに");
    expect([denied.isError, JSON.stringify(denied).includes("ひみつ")]).toEqual([true, false]);
    limit([{ notebookId: "nb", read: true, write: true }]);
    expect((await update("いち\n\nに AI")).isError).toBe(false);
    expect((await call("rion", "GET", `/api/v1/memos/${memo.id}`)).memo.contentMarkdown.trim()).toBe("いち ひみつ\n\nに AI");
  });

  test("変わった物だけを短く返す", async () => {
    const { cursor } = await call("rion", "GET", "/api/v1/ksh/pulse");
    const memo = await create("いち");
    const next = await call("mame", "GET", `/api/v1/ksh/pulse?since=${cursor}`);
    expect(next.changed).toEqual([{ type: "memo", id: memo.id, updatedAt: memo.updatedAt }]);
    expect(next.cursor).toBeGreaterThan(cursor);
    expect((await call("mame", "GET", `/api/v1/ksh/pulse?since=${next.cursor}`)).changed).toEqual([]);
    expect((await call("other", "GET", `/api/v1/ksh/pulse?since=${cursor}`)).changed).toEqual([]);
  });

  test("1 日たった途中の版だけを間引き、消したノートの版は残さない", async () => {
    let memo = await create("0");
    for (const text of ["1", "2", "3"]) memo = (await save("rion", memo, text)).memo;
    memo = (await save("mame", memo, "4")).memo;
    sqlite.exec("UPDATE ksh_memo_versions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-2 days')");
    await call("mame", "POST", `/api/v1/ksh/memos/${memo.id}/seen`, { revision: memo.revision, opened: true });
    const rows = sqlite.query("SELECT revision FROM ksh_memo_versions WHERE memo_id = ? ORDER BY revision").all(memo.id).map((row) => row.revision);
    expect(rows).toEqual([memo.revision - 1, memo.revision]);
    sqlite.query("DELETE FROM memos WHERE id = ?").run(memo.id);
    expect(sqlite.query("SELECT COUNT(*) AS count FROM ksh_memo_versions WHERE memo_id = ?").get(memo.id).count).toBe(0);
  });
});
