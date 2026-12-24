// KSH: 変わった所だけを ProseMirror に当てる。全体を入れ替えると、書いている人のカーソルが飛ぶため。
import type { Editor } from "@tiptap/react";
import type { TiptapDoc } from "@edgeever/shared";
import type { Node as ProseNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

const children = (node: ProseNode) => Array.from({ length: node.childCount }, (_, index) => node.child(index));

type Edit = { from: number; to: number; nodes: ProseNode[] };

const collect = (before: ProseNode, after: ProseNode, contentStart: number, edits: Edit[]) => {
  const old = children(before), next = children(after);
  let head = 0;
  while (head < old.length && head < next.length && old[head].eq(next[head])) head += 1;
  let tail = 0;
  while (tail < old.length - head && tail < next.length - head && old[old.length - 1 - tail].eq(next[next.length - 1 - tail])) tail += 1;
  const rows = old.slice(head, old.length - tail), cols = next.slice(head, next.length - tail);
  const table = Array.from({ length: rows.length + 1 }, () => new Uint32Array(cols.length + 1));
  for (let i = rows.length - 1; i >= 0; i -= 1) for (let j = cols.length - 1; j >= 0; j -= 1) {
    table[i][j] = rows[i].eq(cols[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  let position = contentStart;
  for (let i = 0; i < head; i += 1) position += old[i].nodeSize;
  let removed: ProseNode[] = [], added: ProseNode[] = [];
  const flush = () => {
    const size = removed.reduce((sum, node) => sum + node.nodeSize, 0);
    if (removed.length === added.length) {
      let start = position;
      removed.forEach((node, index) => {
        const target = added[index];
        if (node.sameMarkup(target) && !node.isTextblock && !node.isLeaf) collect(node, target, start + 1, edits);
        else if (node.sameMarkup(target) && node.isTextblock) {
          const from = node.content.findDiffStart(target.content);
          const end = node.content.findDiffEnd(target.content);
          if (from !== null && end) {
            const overlap = from - Math.min(end.a, end.b);
            const extra = overlap > 0 ? overlap : 0;
            edits.push({ from: start + 1 + from, to: start + 1 + end.a + extra, nodes: children(target.type.create(null, target.content.cut(from, end.b + extra))) });
          }
        } else edits.push({ from: start, to: start + node.nodeSize, nodes: [target] });
        start += node.nodeSize;
      });
    } else edits.push({ from: position, to: position + size, nodes: added });
    position += size; removed = []; added = [];
  };
  let i = 0, j = 0;
  while (i < rows.length || j < cols.length) {
    if (i < rows.length && j < cols.length && rows[i].eq(cols[j])) { flush(); position += rows[i].nodeSize; i += 1; j += 1; }
    else if (j >= cols.length || (i < rows.length && table[i + 1][j] >= table[i][j + 1])) removed.push(rows[i++]);
    else added.push(cols[j++]);
  }
  flush();
};

export const patchDocument = (tr: Transaction, target: ProseNode) => {
  const edits: Edit[] = [];
  collect(tr.doc, target, 0, edits);
  for (const edit of edits.filter(({ from, to, nodes }) => from !== to || nodes.length).sort((a, b) => b.from - a.from)) {
    if (edit.nodes.length) tr.replaceWith(edit.from, edit.to, edit.nodes); else tr.delete(edit.from, edit.to);
  }
  return tr;
};

export const patchEditorContent = (editor: Editor, content: TiptapDoc) => {
  const target = editor.schema.nodeFromJSON(content);
  const tr = patchDocument(editor.state.tr, target);
  if (!tr.docChanged) return;
  // 念のため: 差分を当てた結果が目当ての形と違えば、全体を入れ替える。
  if (!tr.doc.eq(target)) { editor.commands.setContent(content); return; }
  editor.view.dispatch(tr.setMeta("addToHistory", false));
};
