// KSH: 版の記録 (migrations/9001) の読み出し、最後に見た版、AI の書き込みの合成。
import { resolveMemoContentDoc, docToMarkdown, markdownToDoc, type MemoDetail, type TiptapDoc } from "@edgeever/shared";
import { kshMerge, type KshSide } from "@edgeever/shared/ksh-merge";
import type { Hono } from "hono";
import type { AppContext, AppEnv } from "../api-context";
import { AppError } from "../app-error";
import { isoNow } from "../entity-utils";
import { notFound } from "../http-errors";
import { getMemoDetail } from "../memo-query-service";
import { getWorkspaceId, requireUser } from "../request-auth";
import type { DatabaseAdapter } from "../storage-contract";
import { hasNotebook, resolveRequestNotebookAccess } from "../token-notebook-access";

type VersionRow = {
  revision: number; title: string | null; tags_json: string; content_json: string | null;
  actor_type: string; actor_id: string | null; created_at: string; actor_name: string | null;
};
type VersionMeta = Omit<VersionRow, "title" | "tags_json" | "content_json">;

const RUN_GAP_MS = 10 * 60_000;
const MAX_RUNS = 20;

// AI の鍵の名前が人のユーザー名と同じなら「まめ の AI」、違えば「AI (bot)」と出す。
const actorNameSql = `CASE v.actor_type
  WHEN 'user' THEN (SELECT COALESCE(NULLIF(u.display_name, ''), u.username) FROM users u WHERE u.id = v.actor_id)
  WHEN 'agent' THEN (SELECT COALESCE((SELECT COALESCE(NULLIF(u.display_name, ''), u.username) || 'の AI' FROM users u WHERE lower(u.username) = lower(t.name)), 'AI (' || t.name || ')') FROM api_tokens t WHERE t.id = v.actor_id)
END`;
const metaColumns = `v.revision, v.actor_type, v.actor_id, v.created_at, ${actorNameSql} AS actor_name`;

const sideOf = (row: VersionRow): KshSide => ({
  title: row.title ?? "",
  tags: JSON.parse(row.tags_json) as string[],
  contentJson: resolveMemoContentDoc(JSON.parse(row.content_json!) as TiptapDoc, ""),
});

const present = (row: VersionRow, me: string | null) => ({
  revision: row.revision,
  at: row.created_at,
  actor: row.actor_name ?? (row.actor_type === "agent" ? "AI" : row.actor_type === "user" ? "メンバー" : "以前の版"),
  isMe: row.actor_type === "user" && row.actor_id === me,
  isAi: row.actor_type === "agent",
  // 表の中身は別の置き場にあるため、版には本文が無い。
  content: row.content_json === null ? null : sideOf(row),
});

export const getKshVersion = (db: DatabaseAdapter, memoId: string, revision: number) =>
  db.prepare(`SELECT ${metaColumns}, v.title, v.tags_json, v.content_json FROM ksh_memo_versions v WHERE v.memo_id = ? AND v.revision = ?`)
    .bind(memoId, revision).first<VersionRow>();

/** 同じ人が 10 分以内に続けて保存した分は 1 回の書き込みとみなし、その最後の版だけを返す。 */
const runEnds = (rows: VersionMeta[]) => rows.filter((row, index) => {
  const next = rows[index + 1];
  return !next || next.actor_type !== row.actor_type || next.actor_id !== row.actor_id
    || Date.parse(next.created_at) - Date.parse(row.created_at) > RUN_GAP_MS;
});

const ownMemo = async (c: AppContext) => {
  const id = c.req.param("id")!;
  const row = await c.env.storage.db.prepare(
    `SELECT c.revision FROM memos m JOIN memo_contents c ON c.memo_id = m.id WHERE m.id = ? AND m.workspace_id = ?`,
  ).bind(id, getWorkspaceId(c)).first<{ revision: number }>();
  return row ? { id, revision: row.revision } : null;
};

export const registerKshRoutes = (app: Hono<AppEnv>) => {
  app.use("/api/v1/ksh/*", async (c, next) => {
    const denied = requireUser(c);
    if (denied) return denied;
    c.header("Cache-Control", "private, no-store");
    await next();
  });

  // 数秒おきに聞かれるので、索引だけで済む問い合わせにする。何が変わったかも返し、自分の保存で全体を読み直さないようにする。
  app.get("/api/v1/ksh/pulse", async (c) => {
    const since = c.req.query("since");
    const rows = since === undefined ? [] : (await c.env.storage.db.prepare(
      `SELECT c.id, c.entity_type AS type, c.entity_id, m.updated_at FROM mobile_sync_changes c
       LEFT JOIN memos m ON c.entity_type = 'memo' AND m.id = c.entity_id
       WHERE c.workspace_id = ? AND c.id > ? ORDER BY c.id LIMIT 50`,
    ).bind(getWorkspaceId(c), Number(since) || 0).all<{ id: number; type: "memo" | "notebook"; entity_id: string; updated_at: string | null }>()).results;
    const cursor = since === undefined
      ? await c.env.storage.db.prepare(`SELECT MAX(id) AS cursor FROM mobile_sync_changes WHERE workspace_id = ?`)
        .bind(getWorkspaceId(c)).first<number>("cursor") ?? 0
      : rows.at(-1)?.id ?? (Number(since) || 0);
    const changed = [...new Map(rows.map((row) => [row.entity_id, { type: row.type, id: row.entity_id, updatedAt: row.updated_at }])).values()];
    return c.json({ cursor, changed, more: rows.length === 50 });
  });

  app.get("/api/v1/ksh/memos/:id/versions/:revision", async (c) => {
    const memo = await ownMemo(c);
    const row = memo && await getKshVersion(c.env.storage.db, memo.id, Number(c.req.param("revision")));
    if (!row || row.content_json === null) return notFound(c, "Version not found");
    return c.json({ version: present(row, c.get("auth").actorId) });
  });

  app.get("/api/v1/ksh/memos/:id/changes", async (c) => {
    const memo = await ownMemo(c);
    if (!memo) return notFound(c, "Memo not found");
    const db = c.env.storage.db, me = c.get("auth").actorId;
    const seen = await db.prepare(`SELECT revision, seen_at FROM ksh_memo_reads WHERE user_id = ? AND memo_id = ?`)
      .bind(me, memo.id).first<{ revision: number; seen_at: string }>();
    const requested = c.req.query("since");
    const since = requested === undefined ? seen?.revision ?? memo.revision : Number(requested) || 0;
    const metas = (await db.prepare(
      `SELECT ${metaColumns} FROM ksh_memo_versions v WHERE v.memo_id = ? AND v.revision > ? ORDER BY v.revision DESC LIMIT 500`,
    ).bind(memo.id, since).all<VersionMeta>()).results.reverse();
    const ends = runEnds(metas).slice(-MAX_RUNS);
    // 比べる元になる、その 1 つ前の版。
    const first = ends.length ? await db.prepare(
      `SELECT MAX(revision) AS revision FROM ksh_memo_versions WHERE memo_id = ? AND revision ${ends.length === MAX_RUNS ? "<" : "<="} ?`,
    ).bind(memo.id, ends.length === MAX_RUNS ? ends[0].revision : since).first<number>("revision") : null;
    const wanted = [...(first === null ? [] : [first]), ...ends.map((row) => row.revision)];
    const rows = wanted.length ? (await db.prepare(
      `SELECT ${metaColumns}, v.title, v.tags_json, v.content_json FROM ksh_memo_versions v
       WHERE v.memo_id = ? AND v.revision IN (${wanted.map(() => "?").join(", ")}) ORDER BY v.revision`,
    ).bind(memo.id, ...wanted).all<VersionRow>()).results : [];
    return c.json({
      seen: seen ? { revision: seen.revision, at: seen.seen_at } : null,
      since,
      revision: memo.revision,
      hasBase: first !== null,
      versions: rows.map((row) => present(row, me)),
    });
  });

  app.post("/api/v1/ksh/memos/:id/seen", async (c) => {
    const memo = await ownMemo(c);
    if (!memo) return notFound(c, "Memo not found");
    const db = c.env.storage.db, now = isoNow();
    const input = await c.req.json().catch(() => ({})) as { revision?: unknown; opened?: unknown };
    const revision = Math.min(memo.revision, Number.isInteger(input.revision) ? input.revision as number : 0);
    await db.batch([
      db.prepare(
        `INSERT INTO ksh_memo_reads (user_id, memo_id, revision, seen_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, memo_id) DO UPDATE SET revision = excluded.revision, seen_at = excluded.seen_at
         WHERE excluded.revision > ksh_memo_reads.revision`,
      ).bind(c.get("auth").actorId, memo.id, revision, now),
      // 数秒おきの保存で増え続けないよう、開いた時に 1 回、1 日たったら続けて書いた分の途中の版を間引く。
      ...(input.opened !== true ? [] : [db.prepare(
        `DELETE FROM ksh_memo_versions AS v WHERE v.memo_id = ? AND v.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM ksh_memo_reads r WHERE r.memo_id = v.memo_id AND r.revision = v.revision)
           AND EXISTS (SELECT 1 FROM ksh_memo_versions n WHERE n.memo_id = v.memo_id
             AND n.revision = (SELECT MIN(x.revision) FROM ksh_memo_versions x WHERE x.memo_id = v.memo_id AND x.revision > v.revision)
             AND n.actor_type = v.actor_type AND n.actor_id IS v.actor_id
             AND julianday(n.created_at) - julianday(v.created_at) < 10.0 / 1440)`,
      ).bind(memo.id, new Date(Date.now() - 86_400_000).toISOString())]),
    ]);
    return c.json({ ok: true });
  });
};

const sideOfMemo = (memo: MemoDetail): KshSide => ({
  title: memo.title ?? "", tags: memo.tags, contentJson: resolveMemoContentDoc(memo.contentJson, memo.contentMarkdown),
});

/**
 * AI の update_memo が、読んだ後に人が書いた分を消さないようにする。
 * 本文を渡すときは読んだ版の番号を必須にし、古ければ段落ごとに合成する。同じ段落なら書かずに返す。
 */
export const guardKshMcpUpdate = async (c: AppContext, args: Record<string, unknown>) => {
  if (typeof args.contentMarkdown !== "string" || typeof args.memoId !== "string") return args;
  if (!Number.isInteger(args.expectedRevision)) {
    // 自分 (同じ鍵) しか書いていないノートなら、番号なしでも消える他人の文は無い。
    const other = await c.env.storage.db.prepare(
      "SELECT 1 AS found FROM audit_events WHERE entity_type = 'memo' AND entity_id = ? AND actor_id IS NOT ? LIMIT 1",
    ).bind(args.memoId, c.get("auth").actorId ?? null).first<{ found: number }>();
    if (!other) return args;
    throw new AppError("expected_revision_required",
      "expectedRevision is required when replacing contentMarkdown. Call get_memo first, edit that text, and pass its revision as expectedRevision (本文を書き換えるときは、get_memo で読んだ revision を expectedRevision に渡してください).", 400);
  }
  const db = c.env.storage.db;
  const current = await getMemoDetail(db, getWorkspaceId(c), args.memoId);
  if (!current || current.isDeleted || current.revision === args.expectedRevision) return args;
  // 書けないノートは、ここで中身に触れず、本家の確認に断らせる。
  if (!hasNotebook(await resolveRequestNotebookAccess(c), "write", current.notebookId)) return args;
  const base = await getKshVersion(db, current.id, args.expectedRevision as number);
  if (!base || base.content_json === null) return args; // 土台が無ければ、本家の「競合」で止まる
  const baseSide = sideOf(base);
  const merged = kshMerge(baseSide, {
    title: typeof args.title === "string" ? args.title : baseSide.title,
    tags: Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === "string") : baseSide.tags,
    contentJson: markdownToDoc(args.contentMarkdown),
  }, sideOfMemo(current));
  if (merged.conflicts.length) {
    throw new AppError("revision_conflict",
      `Someone edited the same paragraph after revision ${args.expectedRevision} (current: ${current.revision}). Nothing was written. Call get_memo again and redo the edit. Paragraphs: ${merged.conflicts.map((item) => JSON.stringify(item.theirs.slice(0, 120))).join(", ")}`, 409);
  }
  return { ...args, title: merged.title, tags: merged.tags, contentMarkdown: docToMarkdown(merged.contentJson), expectedRevision: current.revision };
};
