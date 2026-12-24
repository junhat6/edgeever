// KSH: 「前回から変わった所」と、これまでの変更の一覧。
import { useEffect, useMemo, useRef, useState } from "react";
import { kshDiff, type KshBlockChange } from "@edgeever/shared/ksh-merge";
import type { MemoDetail } from "@edgeever/shared";
import { isLocalMemoId } from "@/lib/local-mirror";
import { kshApi, type KshChanges, type KshVersion } from "./ksh-api";

type Run = Omit<KshVersion, "content"> & { changes: KshBlockChange[] | null; first: boolean };

export const toRuns = (data: KshChanges): Run[] => data.versions.flatMap<Run>((version, index) => {
  const { content, ...run } = version;
  const before = data.versions[index - 1];
  if (!before) return data.hasBase ? [] : [{ ...run, changes: null, first: true }];
  // 表は中身を版に持たないので「表を変えた」とだけ出す。
  if (!content || !before.content) return [{ ...run, changes: null, first: false }];
  const changes = kshDiff(before.content, content);
  return changes.length ? [{ ...run, changes, first: false }] : [];
}).reverse();

const LABEL = { added: ["足した", "bg-emerald-100 text-emerald-900"], changed: ["直した", "bg-sky-100 text-sky-900"], removed: ["消した", "bg-rose-100 text-rose-900"] } as const;
const time = (at: string) => new Date(at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const readable = (markdown: string) => markdown.replace(/\*\*|__|`/g, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "（画像）").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^#+\s*/gm, "").trim();

const scrollToText = (text: string) => {
  const needle = readable(text).replace(/^[-*\d.\s[\]x]+/, "").split("\n")[0].slice(0, 40);
  if (!needle) return;
  const blocks = [...document.querySelectorAll<HTMLElement>(".ProseMirror p, .ProseMirror li, .ProseMirror td, .ProseMirror th, .ProseMirror pre, .ProseMirror :is(h1,h2,h3,h4,h5,h6)")];
  const target = blocks.find((block) => block.textContent?.includes(needle) && !block.querySelector("p, li"));
  target?.scrollIntoView({ block: "center" });
  target?.animate([{ backgroundColor: "#fde68a" }, { backgroundColor: "transparent" }], { duration: 2400 });
};

const RunList = ({ runs }: { runs: Run[] }) => (
  <ol className="space-y-4">
    {runs.map((run) => (
      <li key={run.revision}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold">{run.isMe ? "自分" : run.actor}</span>
          <time className="text-xs text-slate-600" dateTime={run.at}>{time(run.at)}</time>
        </div>
        {run.changes ? (
          <ul className="mt-1 space-y-1.5">
            {run.changes.map((change, index) => {
              const [label, color] = LABEL[change.type];
              return (
                <li key={index}>
                  <button type="button" disabled={change.type === "removed"} onClick={() => scrollToText(change.after)}
                    className="w-full rounded-md border border-slate-200 bg-white p-2 text-left enabled:hover:border-slate-400">
                    <span className={`mr-1.5 rounded px-1.5 py-0.5 text-xs font-medium ${color}`}>{label}</span>
                    {change.before ? <span className="block max-h-24 overflow-hidden whitespace-pre-wrap break-words text-slate-600 line-through">{readable(change.before)}</span> : null}
                    {change.after ? <span className="block max-h-40 overflow-hidden whitespace-pre-wrap break-words">{readable(change.after)}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : <p className="mt-1 text-slate-700">{run.first ? "ここから記録が始まっています" : "表を変えました"}</p>}
      </li>
    ))}
  </ol>
);

export const KshChangesPanel = ({ memo }: { memo: MemoDetail }) => {
  const [recent, setRecent] = useState<KshChanges | null>(null);
  const [all, setAll] = useState<KshChanges | null>(null);
  const [open, setOpen] = useState<"recent" | "all" | null>(null);
  const [dismissed, setDismissed] = useState(-1);
  const sinceRef = useRef<{ memoId: string; since: number; posted: number } | null>(null);
  const available = !isLocalMemoId(memo.id) && !memo.isDeleted && !window.edgeeverDesktop?.isAvailable;

  useEffect(() => { setRecent(null); setAll(null); setOpen(null); setDismissed(-1); sinceRef.current = null; }, [memo.id]);

  useEffect(() => {
    if (!available) return;
    let active = true;
    const load = async () => {
      const known = sinceRef.current;
      const data = await kshApi.changes(memo.id, known?.since);
      if (!active) return;
      sinceRef.current = { memoId: memo.id, since: data.since, posted: known?.posted ?? -1 };
      setRecent(data);
      if (document.visibilityState !== "hidden" && data.revision > sinceRef.current.posted) {
        sinceRef.current.posted = data.revision;
        await kshApi.seen(memo.id, data.revision, !known);
      }
    };
    // 開いた時はすぐ、開いている間の保存では少し待ってまとめて読む。
    const timer = window.setTimeout(() => void load().catch(() => undefined), sinceRef.current ? 4_000 : 300);
    return () => { active = false; window.clearTimeout(timer); };
  }, [available, memo.id, memo.revision]);

  useEffect(() => {
    if (open !== "all") return;
    let active = true;
    void kshApi.changes(memo.id, -1).then((data) => { if (active) setAll(data); }).catch(() => undefined);
    return () => { active = false; };
  }, [memo.id, memo.revision, open]);

  const recentRuns = useMemo(() => recent ? toRuns(recent).filter((run) => !run.isMe) : [], [recent]);
  const allRuns = useMemo(() => all ? toRuns(all) : null, [all]);
  if (!available) return null;

  const counts = new Map<string, number>();
  for (const run of recentRuns) counts.set(run.actor, (counts.get(run.actor) ?? 0) + (run.changes?.length ?? 1));
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const newest = recentRuns[0]?.revision ?? -1;
  const runs = open === "all" ? allRuns : recentRuns;

  return (
    <>
      {total > 0 && newest > dismissed && !open ? (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-sky-200 bg-sky-50 px-3 py-1.5 text-xs text-slate-900 sm:px-5">
          <span className="min-w-0 flex-1"><b>前回から {total} か所変わっています</b>（{[...counts].map(([actor, count]) => `${actor} ${count}`).join("・")}）</span>
          <button type="button" className="min-h-8 rounded-md bg-sky-800 px-3 font-semibold text-white" onClick={() => setOpen("recent")}>見る</button>
          <button type="button" className="min-h-8 px-2 text-slate-700" onClick={() => setDismissed(newest)}>とじる</button>
        </div>
      ) : null}
      {open ? (
        <aside aria-label="変更の履歴" className="absolute inset-y-0 right-0 z-40 flex w-full max-w-sm flex-col border-l border-slate-300 bg-slate-50 text-sm text-slate-900 shadow-xl">
          <div className="flex items-center gap-1 border-b border-slate-200 p-2">
            {([["recent", "前回から"], ["all", "これまで"]] as const).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={open === value} onClick={() => setOpen(value)}
                className={`min-h-9 rounded-md px-3 font-medium ${open === value ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-200"}`}>{label}</button>
            ))}
            <button type="button" className="ml-auto min-h-9 px-3 text-slate-700" onClick={() => { setOpen(null); setDismissed(newest); }}>とじる</button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {runs === null ? <p>読み込んでいます…</p> : runs.length ? <RunList runs={runs} />
              : <p>{open === "recent" ? "前に開いてから、ほかの人の変更はありません。" : "まだ変更の記録がありません。"}</p>}
          </div>
          <a href="https://github.com/junhat6/edgeever" target="_blank" rel="noreferrer" className="border-t border-slate-200 p-3 text-xs text-slate-600 underline">この改造版のソースコード (AGPL-3.0)</a>
        </aside>
      ) : (
        <button type="button" onClick={() => setOpen(total > 0 ? "recent" : "all")}
          className="absolute bottom-3 left-3 z-30 min-h-8 rounded-full border border-slate-300 bg-white/95 px-3 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50">変更の履歴</button>
      )}
    </>
  );
};
