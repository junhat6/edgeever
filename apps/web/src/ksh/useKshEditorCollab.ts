// KSH: 本家の EditorPane の部品 (ref と setter) を、合成の部品につなぐ。
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { Editor } from "@tiptap/react";
import { docToMarkdown, normalizeImageGalleries, type MemoDetail, type MemoEditSession, type TiptapDoc } from "@edgeever/shared";
import { isEditorReady, setMobilePlainTextElementValue, type MobilePlainTextElement } from "@/components/editor/editor-pane-helpers";
import type { EditorMemoFields } from "@/components/editor/editor-draft-state";
import type { MarkdownSourceEditorRef } from "@/components/editor/MarkdownSourceEditor";
import type { EditorSavePhase } from "@/components/editor/useEditorSaveStatus";
import type { useEditorMarkdownMode } from "@/components/editor/useEditorMarkdownMode";
import { localDb } from "@/lib/local-db";
import type { MemoSaveConflictInfo } from "@/lib/memo-save-conflict";
import { getMemoUpdateQueueId } from "@/lib/sync-queue";
import { parseTagsText } from "@/lib/utils";
import { patchEditorContent } from "./patch-editor";
import { useKshLiveMerge } from "./useKshLiveMerge";

export const useKshEditorCollab = (refs: {
  memoId: string | undefined;
  editorRef: MutableRefObject<Editor | null>;
  memoRef: MutableRefObject<MemoDetail | null>;
  editSessionRef: MutableRefObject<MemoEditSession | null>;
  hydratingRef: MutableRefObject<boolean>;
  hydratedMemoIdRef: MutableRefObject<string | null>;
  memoFieldsRef: MutableRefObject<EditorMemoFields>;
  setMemoFields: Dispatch<SetStateAction<EditorMemoFields>>;
  saveMutationPending: boolean;
  saveState: EditorSavePhase;
  setSaveState: Dispatch<SetStateAction<EditorSavePhase>>;
  setSaveConflictInfo: Dispatch<SetStateAction<MemoSaveConflictInfo | null>>;
  hasUnsavedChangesRef: MutableRefObject<boolean>;
  setHasUnsavedChanges: Dispatch<SetStateAction<boolean>>;
  markDirtyStatus: () => void;
  getCurrentContentJson: () => TiptapDoc | null;
  useMarkdownSourceEditor: boolean;
  hydrateMarkdownSource: ReturnType<typeof useEditorMarkdownMode>["hydrateMarkdownSource"];
  markdownSourceEditorRef: MutableRefObject<MarkdownSourceEditorRef | null>;
  useMobilePlainTextEditor: boolean;
  setMobilePlainText: Dispatch<SetStateAction<string>>;
  mobileTextAreaRef: MutableRefObject<MobilePlainTextElement | null>;
}) => {
  const merge = useKshLiveMerge({
    getMemo: () => refs.hydratedMemoIdRef.current === refs.memoRef.current?.id ? refs.memoRef.current : null,
    getLive: () => {
      const fields = refs.memoFieldsRef.current, contentJson = refs.getCurrentContentJson();
      return contentJson && fields.memoId === refs.memoRef.current?.id
        ? { title: fields.title, tags: parseTagsText(fields.tagsText), contentJson } : null;
    },
    isReady: () => !refs.hydratingRef.current && !refs.saveMutationPending
      && isEditorReady(refs.editorRef.current) && !refs.editorRef.current.view.composing,
    hasLocalEdits: async () => refs.hasUnsavedChangesRef.current
      || Boolean(refs.memoRef.current && await localDb.syncQueue.get(getMemoUpdateQueueId(refs.memoRef.current.id))),
    apply: (next, remote, dirty) => {
      const editor = refs.editorRef.current;
      const contentJson = normalizeImageGalleries(next.contentJson);
      refs.hydratingRef.current = true; // 差し替えを「人が書いた」と数えない
      try {
        if (isEditorReady(editor)) patchEditorContent(editor, contentJson);
        if (refs.useMarkdownSourceEditor || refs.useMobilePlainTextEditor) {
          const markdown = docToMarkdown(contentJson);
          refs.hydrateMarkdownSource(remote.id, contentJson, markdown, { force: true });
          if (refs.useMarkdownSourceEditor) refs.markdownSourceEditorRef.current?.replaceDocument(markdown);
          refs.setMobilePlainText(markdown);
          setMobilePlainTextElementValue(refs.mobileTextAreaRef.current, markdown);
        }
      } finally { refs.hydratingRef.current = false; }
      refs.memoRef.current = remote;
      if (refs.editSessionRef.current?.memoId === remote.id) {
        refs.editSessionRef.current = { ...refs.editSessionRef.current, baseRevision: remote.revision, baseContentHash: remote.contentHash };
      }
      const fields = refs.memoFieldsRef.current;
      const tagsText = next.tags.join(", ") === parseTagsText(fields.tagsText).join(", ") ? fields.tagsText : next.tags.join(", ");
      if (fields.title !== next.title || fields.tagsText !== tagsText) {
        const updated = { memoId: remote.id, title: next.title, tagsText };
        refs.memoFieldsRef.current = updated;
        refs.setMemoFields(updated);
      }
      refs.setSaveConflictInfo(null);
      refs.setSaveState((state) => dirty ? "idle" : state === "queued" || state === "conflict" ? "saved" : state);
      if (dirty) refs.markDirtyStatus(); else refs.setHasUnsavedChanges(false);
    },
    onConflict: () => {
      refs.setSaveConflictInfo({ code: "revision_conflict" });
      refs.setSaveState("conflict");
    },
    onResolved: async (memoId) => {
      const queued = await localDb.syncQueue.get(getMemoUpdateQueueId(memoId));
      if (queued?.status === "conflict") await localDb.syncQueue.delete(queued.id);
    },
  });

  const { inspect, clearConflict } = merge;
  useEffect(() => {
    if (refs.saveState === "conflict") void inspect().catch(() => undefined);
    else clearConflict();
  }, [clearConflict, inspect, refs.memoId, refs.saveState]);

  return merge;
};
