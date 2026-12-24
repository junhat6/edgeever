// KSH: 古い版の上に書いた変更を、今の版へ合成して送り直す。
import {
  hasDiagramDocumentMarker, hasInfographicDocumentMarker, hasPosterDocumentMarker, hasTableDocumentMarker, hasWhiteboardDocumentMarker,
  resolveMemoContentDoc, type MemoDetail,
} from "@edgeever/shared";
import { kshMerge, kshSameContent, type KshSide } from "@edgeever/shared/ksh-merge";
import { api } from "@/lib/api";
import { getEditableMemoTitle } from "@/lib/app-helpers";
import type { MemoUpdateSyncPayload } from "@/lib/local-db";
import { isMemoSaveConflictError } from "@/lib/memo-save-conflict";
import { kshApi } from "./ksh-api";

export const sideOfMemo = (memo: Pick<MemoDetail, "title" | "tags" | "contentJson" | "contentMarkdown">): KshSide => ({
  title: getEditableMemoTitle(memo.title), tags: memo.tags, contentJson: resolveMemoContentDoc(memo.contentJson, memo.contentMarkdown),
});
const sideOfPayload = (payload: Pick<MemoUpdateSyncPayload, "title" | "tags" | "contentJson">): KshSide => ({
  title: getEditableMemoTitle(payload.title), tags: payload.tags, contentJson: payload.contentJson,
});

/** 図・表・ポスターなどは本文が暗号のような 1 塊なので、段落の合成に向かない。本家の「競合」に任せる。 */
export const isKshMergeable = (memo: Pick<MemoDetail, "contentMarkdown" | "isDeleted">) => !memo.isDeleted
  && ![hasDiagramDocumentMarker, hasInfographicDocumentMarker, hasPosterDocumentMarker, hasTableDocumentMarker, hasWhiteboardDocumentMarker]
    .some((hasMarker) => hasMarker(memo.contentMarkdown));

// この画面が保存した中身。別のタブが保存した分を「自分の画面にもう入っている」と取り違えないために覚える。
const ownSaves = new Map<string, string[]>();
const fingerprint = (side: Pick<KshSide, "title" | "contentJson">) => `${getEditableMemoTitle(side.title)}\n${JSON.stringify(side.contentJson)}`;
export const noteOwnSave = (memoId: string, payload: MemoUpdateSyncPayload) => {
  ownSaves.set(memoId, [...(ownSaves.get(memoId) ?? []).slice(-4), fingerprint(payload)]);
};
const isOwnSave = (memoId: string, payload: MemoUpdateSyncPayload) => ownSaves.get(memoId)?.includes(fingerprint(payload)) ?? false;

// 版 R の上の変更 sent は、合成されて今の版に入った。R の上で書き続けている画面にとっては、R の中身より sent の方が正しい土台になる。
const lineage = new Map<string, { fromRevision: number; sent: KshSide; own: boolean }>();
const merged = new WeakSet<MemoDetail>();
const foreign = new WeakSet<MemoDetail>();

export const isKshMerged = (memo: MemoDetail) => merged.has(memo);
/** 保存の知らせを受けた画面が、中身はそのままで版の番号だけ進めてよいか。 */
export const canAdvanceBase = (memo: MemoDetail) => !merged.has(memo) && !foreign.has(memo);
export const markForeignSave = (memo: MemoDetail, payload: MemoUpdateSyncPayload) => {
  if (!isOwnSave(memo.id, payload)) foreign.add(memo);
};
/** 合成が済んだ版の上の下書きを、番号だけ新しくして送ると相手の文を消してしまう。 */
export const isStaleAfterMerge = (memoId: string, revision: number) => lineage.get(memoId)?.fromRevision === revision;

const versionCache = new Map<string, KshSide>();
export const baseSideFor = async (memoId: string, revision: number): Promise<KshSide | null> => {
  const known = lineage.get(memoId);
  if (known?.own && known.fromRevision === revision) return known.sent;
  const key = `${memoId}:${revision}`;
  const cached = versionCache.get(key);
  if (cached) return cached;
  const version = await kshApi.version(memoId, revision).catch((error: { status?: number }) => {
    if (error.status === 404) return null;
    throw error;
  });
  if (!version?.content) return null;
  const side = { ...version.content, title: getEditableMemoTitle(version.content.title) };
  versionCache.set(key, side);
  if (versionCache.size > 30) versionCache.delete(versionCache.keys().next().value!);
  return side;
};

/** 合成できたら保存後のノートを返す。同じ段落がぶつかる・土台が無いときは null (呼び出し側が競合にする)。 */
export const syncStaleMemoUpdate = async (payload: MemoUpdateSyncPayload): Promise<MemoDetail | null> => {
  const mine = sideOfPayload(payload);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { memo: remote } = await api.getMemo(payload.memoId);
    if (!remote || !isKshMergeable(remote)) return null;
    const base = await baseSideFor(payload.memoId, payload.expectedRevision);
    if (!base) return null;
    const result = kshMerge(base, mine, sideOfMemo(remote));
    if (result.conflicts.length) return null;
    let saved = { ...remote };
    if (!kshSameContent(result, sideOfMemo(remote))) {
      const { editSession } = await api.createMemoEditSession(payload.memoId);
      if (editSession.baseRevision !== remote.revision) continue;
      try {
        saved = (await api.updateMemo(payload.memoId, {
          expectedRevision: remote.revision, expectedContentHash: remote.contentHash, editSessionId: editSession.id,
          title: result.title, contentJson: result.contentJson, tags: result.tags,
        })).memo;
      } catch (error) {
        if (isMemoSaveConflictError(error)) continue; // その間にまた誰かが保存した
        throw error;
      }
    }
    merged.add(saved);
    lineage.set(payload.memoId, { fromRevision: payload.expectedRevision, sent: mine, own: isOwnSave(payload.memoId, payload) });
    return saved;
  }
  throw new Error("Note keeps changing; retrying soon"); // 競合ではなく、後でもう一度試す
};
