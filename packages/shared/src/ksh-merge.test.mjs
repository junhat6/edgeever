import { describe, expect, test } from "bun:test";
import { docToMarkdown, markdownToDoc } from "./content";
import { kshDiff, kshMerge, kshSameContent } from "./ksh-merge";

const side = (markdown, title = "題", tags = []) => ({ title, tags, contentJson: markdownToDoc(markdown) });
const merge = (base, mine, theirs, choose) => {
  const result = kshMerge(side(base), side(mine), side(theirs), choose);
  return { text: docToMarkdown(result.contentJson).trim(), conflicts: result.conflicts };
};
const clean = (base, mine, theirs) => {
  const forward = merge(base, mine, theirs);
  expect(forward.conflicts).toEqual([]);
  return forward.text;
};

describe("ksh-merge", () => {
  test("別々の段落は両方残る", () => {
    expect(clean("いち\n\nに\n\nさん", "いち A\n\nに\n\nさん", "いち\n\nに\n\nさん B")).toBe("いち A\n\nに\n\nさん B");
    expect(clean("いち\n\nに", "いち A\n\nに", "いち\n\nに B")).toBe("いち A\n\nに B");
  });
  test("隣の段落を書き直しても混ざらない", () => {
    expect(clean("今日の予定\n\n明日の予定\n\nあさっての予定", "ぜんぶ書き直した\n\n明日の予定\n\nあさっての予定", "今日の予定\n\n別の文にした\n\nあさっての予定"))
      .toBe("ぜんぶ書き直した\n\n別の文にした\n\nあさっての予定");
  });
  test("同じ場所に足した物は両方残る", () => {
    expect(clean("いち", "いち\n\n自分の追加", "いち\n\n相手の追加")).toBe("いち\n\n相手の追加\n\n自分の追加");
  });
  test("同じ物を両方が足したら 1 つ", () => {
    expect(clean("いち", "いち\n\n追加", "いち\n\n追加")).toBe("いち\n\n追加");
  });
  test("同じ段落は確認に回し、選んだ方になる", () => {
    const base = "会場は未定です\n\nおわり", mine = "会場は三宮です\n\nおわり", theirs = "会場は元町です\n\nおわり";
    const result = merge(base, mine, theirs);
    expect(result.conflicts).toEqual([{ id: "c0", base: "会場は未定です", mine: "会場は三宮です", theirs: "会場は元町です" }]);
    expect(merge(base, mine, theirs, () => "theirs").text).toBe(theirs);
    expect(merge(base, mine, theirs, () => "mine").text).toBe(mine);
    expect(merge(base, mine, theirs, () => "both").text).toBe("会場は元町です\n\n会場は三宮です\n\nおわり");
  });
  test("消した段落を相手が直していたら確認に回す", () => {
    expect(merge("いち\n\n会場は未定です\n\nさん", "いち\n\nさん", "いち\n\n会場は未定ですが三宮です\n\nさん").conflicts.length).toBe(1);
    expect(clean("いち\n\nに\n\nさん", "いち\n\nさん", "いち\n\nに\n\nさん B")).toBe("いち\n\nさん B");
  });
  test("箇条書き・表の中も項目ごとに合成する", () => {
    expect(clean("- りんご\n- みかん\n- ぶどう", "- りんご A\n- みかん\n- ぶどう", "- りんご\n- みかん\n- ぶどう\n- もも"))
      .toBe("- りんご A\n- みかん\n- ぶどう\n- もも");
    const table = (a, b) => `| 名前 | 数 |\n| --- | --- |\n| りんご | ${a} |\n| みかん | ${b} |`;
    const text = clean(table(1, 2), table(5, 2), table(1, 9));
    expect(text).toContain("5"); expect(text).toContain("9");
    const cells = clean("| a | b |\n| --- | --- |\n| いち | に |", "| a | b |\n| --- | --- |\n| いち X | に |", "| a | b |\n| --- | --- |\n| いち | に Y |");
    expect(cells).toContain("いち X"); expect(cells).toContain("に Y");
  });
  test("チェックと文は別の項目なら両方残る", () => {
    expect(clean("- [ ] 会場をとる\n- [ ] 告知を出す", "- [x] 会場をとる\n- [ ] 告知を出す", "- [ ] 会場をとる\n- [ ] 告知を出す 12/25"))
      .toBe("- [x] 会場をとる\n- [ ] 告知を出す 12/25");
  });
  test("題名とタグ", () => {
    const result = kshMerge(side("x", "題", ["a", "b"]), side("x", "題 2", ["a", "b", "c"]), side("x", "題", ["b"]));
    expect(result.title).toBe("題 2"); expect(result.tags).toEqual(["b", "c"]); expect(result.conflicts).toEqual([]);
    expect(kshMerge(side("x", "題"), side("x", "甲"), side("x", "乙")).conflicts.length).toBe(1);
  });
  test("エディタが足す既定の属性は変更と数えない", () => {
    const base = side("いち\n\nに");
    const mine = { ...base, contentJson: { type: "doc", content: [...base.contentJson.content.map((node) => ({ ...node, attrs: { textAlign: null } })), { type: "paragraph" }] } };
    expect(kshSameContent(base, mine)).toBe(true);
    const result = kshMerge(base, mine, side("いち\n\nに B"));
    expect(result.conflicts).toEqual([]);
    expect(docToMarkdown(result.contentJson)).toContain("に B");
  });
  test("乱数: 触った段落が別なら、どちらの文も必ず残る", () => {
    let seed = 7; const random = (max) => (seed = (seed * 1103515245 + 12345) % 2147483648) % max;
    for (let round = 0; round < 300; round += 1) {
      const size = 2 + random(8), base = Array.from({ length: size }, (_, i) => `段落${i}の文${"あいうえおかきくけこ".slice(random(9))}${i * 7919}`);
      const mine = [...base], theirs = [...base], expected = [];
      for (let i = 0; i < size; i += 1) {
        const pick = random(4), target = pick === 0 ? mine : pick === 1 ? theirs : null;
        if (target) { target[i] = `${base[i]} 書いた${round}-${i}`; expected.push(target[i]); }
      }
      const added = `足した${round}`; mine.splice(random(size + 1), 0, added); expected.push(added);
      const text = clean(base.join("\n\n"), mine.join("\n\n"), theirs.join("\n\n"));
      for (const line of expected) expect(text.split("\n\n").filter((item) => item === line).length).toBe(1);
      expect(text.split("\n\n").length).toBe(size + 1);
    }
  });
  test("差分", () => {
    expect(kshDiff(side("いち\n\nに\n\n- a\n- b"), side("いち\n\nに 2\n\n- a\n- b\n- c\n\nおまけ"))).toEqual([
      { type: "changed", before: "に", after: "に 2" }, { type: "added", before: "", after: "- c" }, { type: "added", before: "", after: "おまけ" }]);
  });
});
