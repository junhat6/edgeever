import type { KshSide } from "@edgeever/shared/ksh-merge";
import { ApiRequestError } from "@/lib/api";

export type KshVersion = { revision: number; at: string; actor: string; isMe: boolean; isAi: boolean; content: KshSide | null };
export type KshChanges = {
  seen: { revision: number; at: string } | null; since: number; revision: number; hasBase: boolean; versions: KshVersion[];
};
export type KshPulse = { cursor: number; changed: Array<{ type: "memo" | "notebook"; id: string; updatedAt: string | null }>; more: boolean };

const request = async <T>(path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`/api/v1/ksh/${path}`, {
    credentials: "include",
    signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new ApiRequestError(response.statusText || "Request failed", response.status);
  return response.json() as Promise<T>;
};
const memoPath = (memoId: string) => `memos/${encodeURIComponent(memoId)}`;

export const kshApi = {
  pulse: (since: number | null) => request<KshPulse>(`pulse${since === null ? "" : `?since=${since}`}`),
  version: async (memoId: string, revision: number) =>
    (await request<{ version: KshVersion }>(`${memoPath(memoId)}/versions/${revision}`)).version,
  changes: (memoId: string, since?: number) =>
    request<KshChanges>(`${memoPath(memoId)}/changes${since === undefined ? "" : `?since=${since}`}`),
  seen: (memoId: string, revision: number, opened: boolean) => request<{ ok: true }>(`${memoPath(memoId)}/seen`, { revision, opened }),
};
