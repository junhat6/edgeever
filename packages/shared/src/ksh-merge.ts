// KSH: 段落 (ブロック) 単位の 3 者合成と差分。画面・スマホ・MCP の全部がこれを使う。
import { docToMarkdown, type TiptapDoc } from "./content";

type Node = { type: string; attrs?: Record<string, unknown>; content?: Node[]; text?: string; marks?: unknown[] };
export type KshSide = { title: string; tags: string[]; contentJson: TiptapDoc };
export type KshChoice = "mine" | "theirs" | "both";
export type KshConflict = { id: string; base: string; mine: string; theirs: string };
export type KshMergeResult = KshSide & { conflicts: KshConflict[] };
export type KshBlockChange = { type: "added" | "removed" | "changed"; before: string; after: string };

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const CONTAINERS = new Set([...LISTS, "listItem", "taskItem", "blockquote", "table", "tableRow", "tableCell", "tableHeader"]);
const EMPTY_ATTR = new Set<unknown>([null, undefined, false, ""]);
// 本文に出ない違い (エディタが足す既定の属性) を「変更」と数えないための形。
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key, item]) =>
    !EMPTY_ATTR.has(item) && !((key === "colspan" || key === "rowspan" || key === "start") && item === 1)
    && !(key === "attrs" && Object.keys(canonical(item) as object).length === 0)
    && !(Array.isArray(item) && item.length === 0)).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, canonical(item)]));
};

const wrap = (node: Node, parent: string): Node => LISTS.has(parent) ? { type: parent, content: [node] } : node;
const markdownOf = (node: Node, parent: string) => {
  if (parent === "table" || parent === "tableRow") return plain(node);
  try { return docToMarkdown({ type: "doc", content: [wrap(node, parent)] }).trim(); } catch { return plain(node); }
};
const plain = (node: Node): string => node.text ?? (node.content ?? []).map(plain).join(node.type === "tableRow" ? " | " : "");

const jsonCache = new WeakMap<object, string>();
const jsonOf = (node: Node) => {
  let value = jsonCache.get(node);
  if (value === undefined) jsonCache.set(node, value = JSON.stringify(canonical(node)));
  return value;
};
const keyCache = new WeakMap<object, string>();
const keyOf = (node: Node, parent: string) => {
  let value = keyCache.get(node);
  if (value === undefined) {
    const inTable = parent === "table" || parent === "tableRow";
    const markdown = inTable ? "" : markdownOf(node, parent);
    // Markdown に出ない部品 (空行・埋め込み) は JSON で見分ける。
    keyCache.set(node, value = `${node.type}\n${markdown || jsonOf(node)}`);
  }
  return value;
};
const same = (a: Node, b: Node, parent: string) => a === b || jsonOf(a) === jsonOf(b) || keyOf(a, parent) === keyOf(b, parent);
const isEmptyParagraph = (node?: Node) => node?.type === "paragraph" && !node.content?.length;

const bigrams = (text: string) => {
  const counts = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) counts.set(text.slice(i, i + 2), (counts.get(text.slice(i, i + 2)) ?? 0) + 1);
  return counts;
};
const similarity = (a: Node, b: Node) => {
  const left = plain(a), right = plain(b);
  if (!left || !right) return left === right && a.type === b.type ? 1 : 0;
  if (left === right) return 1;
  if (left.startsWith(right) || right.startsWith(left)) return 0.9;
  if (left.length < 2 || right.length < 2) return 0;
  const x = bigrams(left.slice(0, 4000)), y = bigrams(right.slice(0, 4000));
  let shared = 0, total = 0;
  for (const [gram, count] of x) { shared += Math.min(count, y.get(gram) ?? 0); total += count; }
  for (const count of y.values()) total += count;
  return (2 * shared) / total;
};

type Pairing = { match: number[]; inserts: Node[][] }; // match[i] = 相手の添字 (-1 は削除)、inserts[i] = base[i] の前に足された物

/** base の各ブロックが side のどれに当たるか。まず同じ物を、残りは似た物を、順番を保って対にする。 */
const align = (base: Node[], side: Node[], parent: string): Pairing => {
  const match = base.map(() => -1);
  let head = 0;
  while (head < base.length && head < side.length && same(base[head], side[head], parent)) { match[head] = head; head += 1; }
  let tail = 0;
  while (tail < base.length - head && tail < side.length - head
    && same(base[base.length - 1 - tail], side[side.length - 1 - tail], parent)) {
    match[base.length - 1 - tail] = side.length - 1 - tail; tail += 1;
  }
  const pair = (b0: number, b1: number, s0: number, s1: number, score: (b: Node, s: Node) => number) => {
    const rows = b1 - b0, cols = s1 - s0;
    if (!rows || !cols || rows * cols > 1_000_000) return;
    const table = Array.from({ length: rows + 1 }, () => new Float64Array(cols + 1));
    const scores = Array.from({ length: rows }, (_, i) => Float64Array.from({ length: cols }, (_, j) => score(base[b0 + i], side[s0 + j])));
    for (let i = rows - 1; i >= 0; i -= 1) for (let j = cols - 1; j >= 0; j -= 1) {
      table[i][j] = Math.max(table[i + 1][j], table[i][j + 1], scores[i][j] > 0 ? table[i + 1][j + 1] + scores[i][j] : 0);
    }
    for (let i = 0, j = 0; i < rows && j < cols;) {
      if (scores[i][j] > 0 && table[i][j] === table[i + 1][j + 1] + scores[i][j]) { match[b0 + i] = s0 + j; i += 1; j += 1; }
      else if (table[i][j] === table[i + 1][j]) i += 1; else j += 1;
    }
  };
  const gaps = (visit: (b0: number, b1: number, s0: number, s1: number) => void) => {
    let b0 = 0, s0 = 0;
    for (let i = 0; i <= base.length; i += 1) {
      const at = i === base.length ? side.length : match[i];
      if (at < 0) continue;
      if (i > b0 && at > s0) visit(b0, i, s0, at);
      b0 = i + 1; s0 = at + 1;
    }
  };
  // 空行どうしは、たまたま同じなだけなので弱く数える。
  pair(head, base.length - tail, head, side.length - tail, (b, s) => same(b, s, parent) ? (isEmptyParagraph(b) ? 0.1 : 1) : 0);
  gaps((b0, b1, s0, s1) => pair(b0, b1, s0, s1, (b, s) => {
    const value = similarity(b, s) + (b.type === s.type ? 0.05 : 0);
    return value >= 0.35 ? value : 0;
  }));
  // 前後が決まっていて数も種類も同じなら、丸ごと書き直した段落とみなす。
  gaps((b0, b1, s0, s1) => {
    if (b1 - b0 !== s1 - s0) return;
    for (let i = 0; i < b1 - b0; i += 1) {
      const b = base[b0 + i], s = side[s0 + i];
      if (b.type === s.type && !isEmptyParagraph(b) && !isEmptyParagraph(s)) match[b0 + i] = s0 + i;
    }
  });
  const inserts: Node[][] = Array.from({ length: base.length + 1 }, () => []);
  let cursor = 0;
  for (let i = 0; i <= base.length; i += 1) {
    const at = i === base.length ? side.length : match[i];
    if (at < 0) continue;
    // 消えた段落と足された段落が並ぶときは、足された物を消えた段落の後ろに置く。
    inserts[i].push(...side.slice(cursor, at));
    cursor = at + 1;
  }
  return { match, inserts };
};

type Context = { conflicts: KshConflict[]; choose?: (item: KshConflict) => KshChoice | undefined };

const conflict = (context: Context, base: string, mine: string, theirs: string): KshChoice => {
  const id = `c${context.conflicts.length}`;
  const item = { id, base, mine, theirs };
  context.conflicts.push(item);
  return context.choose?.(item) ?? "mine";
};

const mergeNodes = (base: Node[], mine: Node[], theirs: Node[], parent: string, context: Context): Node[] => {
  const a = align(base, mine, parent), b = align(base, theirs, parent);
  const out: Node[] = [];
  const insert = (left: Node[], right: Node[]) => {
    const rest = left.filter((node) => isEmptyParagraph(node) ? !right.some(isEmptyParagraph) : !right.some((other) => same(node, other, parent)));
    out.push(...right, ...rest);
  };
  for (let i = 0; i <= base.length; i += 1) {
    insert(a.inserts[i], b.inserts[i]);
    if (i === base.length) break;
    const origin = base[i];
    const left = a.match[i] < 0 ? null : mine[a.match[i]], right = b.match[i] < 0 ? null : theirs[b.match[i]];
    if (!left && !right) continue;
    const leftSame = left !== null && same(left, origin, parent), rightSame = right !== null && same(right, origin, parent);
    if (left && right) {
      if (leftSame && rightSame) { out.push(jsonOf(left) === jsonOf(origin) ? right : left); continue; }
      if (leftSame) { out.push(right); continue; }
      if (rightSame || same(left, right, parent)) { out.push(left); continue; }
      if (left.type === origin.type && right.type === origin.type && CONTAINERS.has(origin.type)) {
        const sizes = [origin, left, right].map((node) => node.content?.length ?? 0);
        const attrsClash = JSON.stringify(canonical(left.attrs ?? {})) !== JSON.stringify(canonical(right.attrs ?? {}));
        const widths = [origin, left, right].map((node) => node.content?.[0]?.content?.length ?? 0);
        const mergeable = !attrsClash && (origin.type === "tableRow" ? sizes[0] === sizes[1] && sizes[0] === sizes[2]
          : origin.type !== "table" || (widths[0] === widths[1] && widths[0] === widths[2]));
        if (mergeable) {
          const content = origin.type === "tableRow"
            ? origin.content!.map((cell, index) => {
                const [mineCell, theirCell] = [left.content![index], right.content![index]];
                if (jsonOf(mineCell) === jsonOf(cell)) return theirCell;
                if (jsonOf(theirCell) === jsonOf(cell) || jsonOf(mineCell) === jsonOf(theirCell)) return mineCell;
                return { ...mineCell, content: mergeNodes(cell.content ?? [], mineCell.content ?? [], theirCell.content ?? [], cell.type, context) };
              })
            : mergeNodes(origin.content ?? [], left.content ?? [], right.content ?? [], origin.type, context);
          out.push({ ...left, content });
          continue;
        }
      }
    } else if (left ? leftSame : rightSame) continue; // 片方が消し、もう片方は触っていない
    const choice = conflict(context, markdownOf(origin, parent), left ? markdownOf(left, parent) : "", right ? markdownOf(right, parent) : "");
    if (choice !== "mine" && right) out.push(right);
    if (choice !== "theirs" && left) out.push(left);
  }
  return out;
};

const dropTrailingEmpty = (nodes: Node[]) => {
  let end = nodes.length;
  while (end > 1 && isEmptyParagraph(nodes[end - 1])) end -= 1;
  return nodes.slice(0, end);
};

const normalizeTitle = (title: string) => title.trim();

export const kshMerge = (base: KshSide, mine: KshSide, theirs: KshSide, choose?: (item: KshConflict) => KshChoice | undefined): KshMergeResult => {
  const context: Context = { conflicts: [], choose };
  const nodes = (side: KshSide) => (side.contentJson.content ?? []) as Node[];
  const mineTrimmed = dropTrailingEmpty(nodes(mine));
  const content = mergeNodes(dropTrailingEmpty(nodes(base)), mineTrimmed, dropTrailingEmpty(nodes(theirs)), "doc", context);
  // 末尾の空行はカーソルの置き場なので、自分の側の物を残す。
  content.push(...nodes(mine).slice(mineTrimmed.length));
  const [baseTitle, mineTitle, theirTitle] = [base, mine, theirs].map((side) => normalizeTitle(side.title));
  let title = mine.title;
  if (mineTitle === baseTitle && theirTitle !== mineTitle) title = theirs.title;
  else if (theirTitle !== baseTitle && theirTitle !== mineTitle) {
    const choice = conflict(context, base.title, mine.title, theirs.title);
    title = choice === "theirs" ? theirs.title : choice === "both" ? `${theirTitle} / ${mineTitle}` : mine.title;
  }
  const tags = [...theirs.tags.filter((tag) => mine.tags.includes(tag) || !base.tags.includes(tag)),
    ...mine.tags.filter((tag) => !theirs.tags.includes(tag) && !base.tags.includes(tag))];
  return {
    title,
    tags: tags.length === mine.tags.length && mine.tags.every((tag) => tags.includes(tag)) ? mine.tags : tags,
    contentJson: { type: "doc", content: content.length ? content : [{ type: "paragraph" }] } as TiptapDoc,
    conflicts: context.conflicts,
  };
};

export const kshSameContent = (left: KshSide, right: KshSide) => {
  if (normalizeTitle(left.title) !== normalizeTitle(right.title)) return false;
  if (left.tags.length !== right.tags.length || !left.tags.every((tag) => right.tags.includes(tag))) return false;
  const a = dropTrailingEmpty((left.contentJson.content ?? []) as Node[]), b = dropTrailingEmpty((right.contentJson.content ?? []) as Node[]);
  return a.length === b.length && a.every((node, index) => same(node, b[index], "doc"));
};

const diffNodes = (before: Node[], after: Node[], parent: string, out: KshBlockChange[]) => {
  const { match, inserts } = align(before, after, parent);
  const text = (node: Node) => markdownOf(node, parent);
  const add = (node: Node) => { if (!isEmptyParagraph(node)) out.push({ type: "added", before: "", after: text(node) }); };
  for (let i = 0; i <= before.length; i += 1) {
    inserts[i].forEach(add);
    if (i === before.length) break;
    const node = before[i], next = match[i] < 0 ? null : after[match[i]];
    if (!next) { if (!isEmptyParagraph(node)) out.push({ type: "removed", before: text(node), after: "" }); continue; }
    if (same(node, next, parent)) continue;
    if (node.type === next.type && (LISTS.has(node.type) || node.type === "blockquote" || node.type === "table")) {
      const count = out.length;
      diffNodes(node.content ?? [], next.content ?? [], node.type, out);
      if (out.length > count) continue;
    }
    if (text(node) !== text(next)) out.push({ type: "changed", before: text(node), after: text(next) });
  }
};

export const kshDiff = (before: KshSide, after: KshSide): KshBlockChange[] => {
  const out: KshBlockChange[] = [];
  if (normalizeTitle(before.title) !== normalizeTitle(after.title)) out.push({ type: "changed", before: before.title, after: after.title });
  diffNodes((before.contentJson.content ?? []) as Node[], (after.contentJson.content ?? []) as Node[], "doc", out);
  return out;
};
