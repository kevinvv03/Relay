import { useSyncExternalStore } from "react";
import type { ChatMode, GroupDelivery } from "./model";
import type { ImageAttachment } from "./imageAttachments";
import type { AttachedSnippet } from "./MessageComposer";

interface Draft {
  input: string;
  mode: ChatMode;
  delivery?: GroupDelivery;
  fresh?: boolean;
  images: ImageAttachment[];
  attachments: AttachedSnippet[];
  replyTarget: { id: string; sender: string; snippet: string } | null;
  teamCallLimit?: number;
}

const empty = (mode: ChatMode = "chat"): Draft => ({
  input: "", mode, images: [], attachments: [], replyTarget: null,
});

export function createDraft() {
  let value = empty();
  let generation = 0;
  const listeners = new Set<() => void>();
  function publish(next: Draft) {
    value = next;
    listeners.forEach(listener => listener());
  }
  return {
    read: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setter<K extends keyof Draft>(key: K) {
      const expected = generation;
      return (change: Draft[K] | ((prev: Draft[K]) => Draft[K])) => {
        if (generation !== expected) return;
        publish({ ...value, [key]: typeof change === "function" ? change(value[key]) : change });
      };
    },
    sent(snapshot: Draft) {
      // A late acknowledgement must never clear a newer edit or a different recipient.
      if (snapshot !== value) return;
      generation++;
      publish(empty(value.mode));
    },
  };
}

type Owner = `group:${string}` | `direct:${string}`;
const drafts = new Map<Owner, ReturnType<typeof createDraft>>();
export function forgetDraft(owner: Owner) {
  if (owner.startsWith("group:")) {
    try { sessionStorage.removeItem("relay.question.v1."+owner.slice("group:".length)); } catch { /* session store unavailable */ }
  }
  drafts.delete(owner);
}
export function useDraft(owner: Owner) {
  let draft = drafts.get(owner);
  if (!draft) {
    draft = createDraft();
    drafts.set(owner, draft);
  }
  const snapshot = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  return { draft, snapshot };
}
