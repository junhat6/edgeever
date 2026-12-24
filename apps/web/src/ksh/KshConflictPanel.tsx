import { useState } from "react";
import type { KshChoice } from "@edgeever/shared/ksh-merge";
import "./ksh-conflict.css";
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
    <section role="alert" aria-label="同じ段落の確認" className="ksh-conflict">
      <p className="ksh-lead">同じ段落を、ほかの人も書き換えました。どちらを残しますか？</p>
      <p className="ksh-note">選ぶまで、この資料への自分の変更は送られません（この端末には残っています）。</p>
      {conflict.items.map((item) => {
        const key = conflictKey(item);
        return (
          <div key={item.id} className="ksh-item">
            <div className="ksh-sides">
              {([["自分", item.mine], ["相手", item.theirs]] as const).map(([label, text]) => (
                <div key={label}>
                  <div className="ksh-label">{label}</div>
                  <div className="ksh-text">{text || "（この段落を消した）"}</div>
                </div>
              ))}
            </div>
            <div className="ksh-row">
              {CHOICES.map(([choice, label]) => (
                <button key={choice} type="button" aria-pressed={choices.get(key) === choice}
                  onClick={() => setChoices((current) => new Map(current).set(key, choice))}>{label}</button>
              ))}
            </div>
          </div>
        );
      })}
      <div className="ksh-row">
        <button type="button" disabled={left > 0 || state === "sending"}
          className="ksh-save"
          onClick={() => {
            setState("sending");
            void onResolve(choices).then(() => setState("idle"), () => setState("failed"));
          }}>{state === "sending" ? "保存しています…" : left ? `あと ${left} か所えらぶ` : "これで保存する"}</button>
        {state === "failed" ? <span role="status" className="ksh-failed">つながりませんでした。もう一度押してください。</span> : null}
      </div>
    </section>
  );
};
