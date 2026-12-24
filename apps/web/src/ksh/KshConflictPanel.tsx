import { useState } from "react";
import type { KshChoice } from "@edgeever/shared/ksh-merge";
import { conflictKey, type KshConflictState } from "./useKshLiveMerge";

const CHOICES: Array<[KshChoice, string]> = [["mine", "自分の文にする"], ["theirs", "相手の文にする"], ["both", "両方のこす"]];

export const KshConflictPanel = ({ conflict, onResolve }: {
  conflict: KshConflictState;
  onResolve: (choices: ReadonlyMap<string, KshChoice>) => Promise<void>;
}) => {
  const [choices, setChoices] = useState<ReadonlyMap<string, KshChoice>>(new Map());
  const [state, setState] = useState<"idle" | "sending" | "failed">("idle");
  const left = conflict.items.filter((item) => !choices.has(conflictKey(item))).length;
  return (
    <section role="alert" aria-label="同じ段落の確認" className="max-h-[50vh] shrink-0 overflow-y-auto border-y border-amber-300 bg-amber-50 px-3 py-3 text-sm text-slate-900 sm:px-5">
      <p className="font-semibold">同じ段落を、ほかの人も書き換えました。どちらを残しますか？</p>
      <p className="mt-0.5 text-xs text-slate-700">選ぶまで、この資料への自分の変更は送られません（この端末には残っています）。</p>
      {conflict.items.map((item) => {
        const key = conflictKey(item);
        return (
          <div key={item.id} className="mt-3 rounded-md border border-amber-200 bg-white p-2">
            <div className="grid gap-2 sm:grid-cols-2">
              {([["自分", item.mine], ["相手", item.theirs]] as const).map(([label, text]) => (
                <div key={label} className="min-w-0">
                  <div className="text-xs font-semibold text-slate-600">{label}</div>
                  <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{text || "（この段落を消した）"}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              {CHOICES.map(([choice, label]) => (
                <button key={choice} type="button" aria-pressed={choices.get(key) === choice}
                  className={`min-h-9 rounded-md border px-3 text-xs font-medium ${choices.get(key) === choice ? "border-emerald-700 bg-emerald-700 text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}`}
                  onClick={() => setChoices((current) => new Map(current).set(key, choice))}>{label}</button>
              ))}
            </div>
          </div>
        );
      })}
      <div className="mt-3 flex items-center gap-3">
        <button type="button" disabled={left > 0 || state === "sending"}
          className="min-h-9 rounded-md bg-emerald-700 px-4 text-xs font-semibold text-white disabled:bg-slate-300 disabled:text-slate-600"
          onClick={() => {
            setState("sending");
            void onResolve(choices).then(() => setState("idle"), () => setState("failed"));
          }}>{state === "sending" ? "保存しています…" : left ? `あと ${left} か所えらぶ` : "これで保存する"}</button>
        {state === "failed" ? <span role="status" className="text-xs text-rose-700">つながりませんでした。もう一度押してください。</span> : null}
      </div>
    </section>
  );
};
