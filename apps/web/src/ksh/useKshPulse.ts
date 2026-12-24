// KSH: 数秒おきに「誰かが何か変えたか」だけを聞き、変わっていた時だけ本家の取り込みを走らせる。
import { useEffect, useRef } from "react";
import { localDb } from "@/lib/local-db";
import { isBrowserOffline } from "@/lib/network-status";
import type { WorkspaceRefreshMode } from "@/lib/workspace-refresh";
import { kshApi } from "./ksh-api";

export const PULSE_MS = 3_000;
export const IDLE_PULSE_MS = 30_000;
const IDLE_AFTER_MS = 5 * 60_000;

/** 3 秒おきに tick を呼ぶ。隠れている間は止め、5 分さわっていなければ 30 秒おきに落とす (無料枠の 1 日 10 万回を守るため)。 */
export const useVisiblePulse = (tick: () => Promise<unknown>, enabled = true) => {
  const tickRef = useRef(tick);
  tickRef.current = tick;
  useEffect(() => {
    if (!enabled || window.edgeeverDesktop?.isAvailable) return;
    let timer: number | undefined, active = true, running = false, touched = Date.now();
    const loop = async () => {
      window.clearTimeout(timer);
      if (!active || running) return;
      if (document.visibilityState !== "hidden" && !isBrowserOffline()) {
        running = true;
        await tickRef.current().catch(() => undefined);
        running = false;
      }
      if (active) timer = window.setTimeout(loop, Date.now() - touched > IDLE_AFTER_MS ? IDLE_PULSE_MS : PULSE_MS);
    };
    const touch = () => {
      const wasIdle = Date.now() - touched > IDLE_AFTER_MS;
      touched = Date.now();
      if (wasIdle) void loop();
    };
    const events = ["pointerdown", "keydown", "focus"] as const;
    events.forEach((name) => window.addEventListener(name, touch, { passive: true }));
    document.addEventListener("visibilitychange", loop);
    void loop();
    return () => {
      active = false;
      window.clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, touch));
      document.removeEventListener("visibilitychange", loop);
    };
  }, [enabled]);
};

export const useKshPulse = ({ scope, refreshWorkspace }: {
  scope: string;
  refreshWorkspace: (mode: WorkspaceRefreshMode) => Promise<unknown>;
}) => {
  const cursorRef = useRef<{ scope: string; value: number } | null>(null);
  useVisiblePulse(async () => {
    const known = cursorRef.current?.scope === scope ? cursorRef.current.value : null;
    const pulse = await kshApi.pulse(known);
    const locals = await Promise.all(pulse.changed.map((item) => item.type === "memo" ? localDb.memos.get([scope, item.id]) : null));
    const news = known === null || pulse.more
      || pulse.changed.some((item, index) => item.type !== "memo" || locals[index]?.updatedAt !== item.updatedAt);
    if (news) {
      const result = await refreshWorkspace("background") as { skipped?: boolean } | undefined;
      if (result?.skipped) return; // 自分の保存待ちがある。次の回でもう一度
    }
    cursorRef.current = { scope, value: pulse.cursor };
  });
};
