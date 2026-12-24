// KSH: 開いている画面に、届いた新しい版を合成して入れる。土台の番号は、合成できた時だけ進める。
import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoDetail } from "@edgeever/shared";
import { kshMerge, kshSameContent, type KshChoice, type KshConflict, type KshSide } from "@edgeever/shared/ksh-merge";
import { api } from "@/lib/api";
import { isLocalMemoId } from "@/lib/local-mirror";
import { MEMO_SYNC_ACKNOWLEDGED_EVENT } from "@/lib/sync-events";
import { baseSideFor, isKshMerged, isKshMergeable, sideOfMemo } from "./stale-sync";

export type KshHost = {
  /** 今の画面の土台 (番号が、最後に合成した版)。 */
  getMemo: () => MemoDetail | null;
  getLive: () => KshSide | null;
  /** 変換中・読み込み中は false。日本語の変換中に本文を差し替えると、変換が壊れる。 */
  isReady: () => boolean;
  hasLocalEdits: () => Promise<boolean>;
  apply: (next: KshSide, remote: MemoDetail, dirty: boolean) => void;
  onConflict: () => void;
  /** 選び終わった後、止まっていた保存を片付ける。 */
  onResolved: (memoId: string) => Promise<void>;
};
export type KshConflictState = { memoId: string; remote: MemoDetail; items: KshConflict[] };
export const conflictKey = (item: KshConflict) => `${item.base}\u0000${item.theirs}`;

const RETRY_MS = 200;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const useKshLiveMerge = (host: KshHost) => {
  const hostRef = useRef(host);
  hostRef.current = host;
  const pendingRef = useRef<MemoDetail | null>(null);
  const runningRef = useRef(false);
  const aliveRef = useRef(true);
  const [conflict, setConflict] = useState<KshConflictState | null>(null);

  const step = useCallback(async (remote: MemoDetail): Promise<"done" | "retry"> => {
    const current = hostRef.current.getMemo();
    if (!current || current.id !== remote.id || remote.revision <= current.revision) return "done";
    const base = await baseSideFor(remote.id, current.revision);
    const edited = base ? true : await hostRef.current.hasLocalEdits();
    if (hostRef.current.getMemo()?.id !== remote.id) return "done";
    if (hostRef.current.getMemo()?.revision !== current.revision || !hostRef.current.isReady()) return "retry";
    const live = hostRef.current.getLive();
    if (!live) return "retry";
    const theirs = sideOfMemo(remote);
    if (!base) {
      // 土台の版が無い (古すぎる)。書きかけが無ければ新しい版を出し、あれば保存の時の「競合」に任せる。
      if (!edited) hostRef.current.apply(theirs, remote, false);
      return "done";
    }
    const result = kshMerge(base, live, theirs);
    if (result.conflicts.length) {
      setConflict({ memoId: remote.id, remote, items: result.conflicts });
      hostRef.current.onConflict();
      return "done";
    }
    hostRef.current.apply(result, remote, !kshSameContent(result, theirs));
    setConflict(null);
    return "done";
  }, []);

  const run = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      let failures = 0;
      while (aliveRef.current && pendingRef.current) {
        const remote = pendingRef.current;
        const outcome = await step(remote).catch(() => { failures += 1; return failures < 5 ? "retry" as const : "done" as const; });
        if (outcome === "retry") { await wait(RETRY_MS * (1 + failures * 5)); continue; }
        if (pendingRef.current === remote) pendingRef.current = null;
      }
    } finally { runningRef.current = false; }
  }, [step]);

  const absorb = useCallback((remote: MemoDetail) => {
    const current = hostRef.current.getMemo();
    if (!current || current.id !== remote.id || isLocalMemoId(remote.id) || remote.revision <= current.revision
      || window.edgeeverDesktop?.isAvailable || !isKshMergeable(remote) || !isKshMergeable(current)) return false;
    if (!pendingRef.current || pendingRef.current.id !== remote.id || pendingRef.current.revision < remote.revision) pendingRef.current = remote;
    void run();
    return true;
  }, [run]);

  /** 保存が「競合」で止まった時。今の版を取り直して、ぶつかった段落を出す。 */
  const inspect = useCallback(async () => {
    const memoId = hostRef.current.getMemo()?.id;
    if (!memoId || isLocalMemoId(memoId) || window.edgeeverDesktop?.isAvailable) return;
    const { memo: remote } = await api.getMemo(memoId);
    const current = hostRef.current.getMemo(), live = hostRef.current.getLive();
    if (!current || current.id !== memoId || !live || !isKshMergeable(remote) || !isKshMergeable(current)) return;
    const base = await baseSideFor(memoId, current.revision);
    if (!base) return;
    const items = kshMerge(base, live, sideOfMemo(remote)).conflicts;
    if (items.length) { setConflict({ memoId, remote, items }); return; }
    for (let tries = 0; !hostRef.current.isReady() && tries < 50; tries += 1) await wait(RETRY_MS);
    const latest = hostRef.current.getLive();
    if (!latest || hostRef.current.getMemo()?.revision !== current.revision) return;
    await hostRef.current.onResolved(memoId);
    const next = kshMerge(base, latest, sideOfMemo(remote));
    if (!next.conflicts.length) hostRef.current.apply(next, remote, !kshSameContent(next, sideOfMemo(remote)));
    setConflict(null);
  }, []);

  const resolve = useCallback(async (choices: ReadonlyMap<string, KshChoice>) => {
    const memoId = hostRef.current.getMemo()?.id;
    if (!memoId) return;
    const { memo: remote } = await api.getMemo(memoId);
    const base = await baseSideFor(memoId, hostRef.current.getMemo()!.revision);
    const live = hostRef.current.getLive();
    if (!base || !live || hostRef.current.getMemo()?.id !== memoId) return;
    const unresolved: KshConflict[] = [];
    const next = kshMerge(base, live, sideOfMemo(remote), (item) => {
      const choice = choices.get(conflictKey(item));
      if (!choice) unresolved.push(item);
      return choice;
    });
    // 選んでいる間に相手がまた直していたら、その段落だけもう一度聞く。
    if (unresolved.length) { setConflict({ memoId, remote, items: next.conflicts }); return; }
    await hostRef.current.onResolved(memoId);
    hostRef.current.apply(next, remote, !kshSameContent(next, sideOfMemo(remote)));
    setConflict(null);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    const onAcknowledged = (event: Event) => {
      const memo = (event as CustomEvent<MemoDetail>).detail;
      if (isKshMerged(memo)) absorb(memo);
    };
    window.addEventListener(MEMO_SYNC_ACKNOWLEDGED_EVENT, onAcknowledged);
    return () => { aliveRef.current = false; window.removeEventListener(MEMO_SYNC_ACKNOWLEDGED_EVENT, onAcknowledged); };
  }, [absorb]);

  return { absorb, inspect, resolve, conflict, clearConflict: useCallback(() => setConflict(null), []) };
};
