import { useCallback } from "react";
import { extractContentTags, imetaTagForMedia } from "../utils.js";

export default function usePublish({ signAndPublish, pubkey }) {
  const publish = useCallback(async content => {
    if (!content.trim()) return null;
    try {
      return await signAndPublish({ kind: 1, content: content.trim(), tags: [] });
    } catch { return null; }
  }, [signAndPublish]);

  const publishEvent = useCallback(async (tmpl, opts) => {
    try {
      return await signAndPublish(tmpl, opts);
    } catch { return null; }
  }, [signAndPublish]);

  // `comment` is composed like a note (mentions, emoji, media URLs); its
  // p/t/emoji/imeta tags ride on the highlight itself (NIP-84 quote highlight).
  const publishHighlight = useCallback(async ({ text, context, sourceEvent, comment, media = [], emojiTags = [] }) => {
    if (!text?.trim()) return null;
    const tags = [];
    if (sourceEvent) {
      if (sourceEvent.kind === 30023) {
        const d = sourceEvent.tags?.find(t => t[0] === "d")?.[1] ?? "";
        tags.push(["a", `30023:${sourceEvent.pubkey}:${d}`]);
      } else {
        tags.push(["e", sourceEvent.id]);
      }
      tags.push(["p", sourceEvent.pubkey, "", "author"]);
    }
    if (context?.trim()) tags.push(["context", context.trim()]);
    const fullComment = [comment?.trim(), ...media.map(m => m.url)].filter(Boolean).join("\n");
    if (fullComment) {
      tags.push(["comment", fullComment]);
      const existingPubkeys = new Set(tags.filter(t => t[0] === "p").map(t => t[1]));
      for (const t of extractContentTags(fullComment, { existingPubkeys })) tags.push(t);
      for (const et of emojiTags) tags.push(et);
      for (const m of media) { const t = imetaTagForMedia(m); if (t) tags.push(t); }
    }
    try {
      return await signAndPublish({ kind: 9802, content: text.trim(), tags });
    } catch (e) {
      console.error("[highlight] publish failed:", e);
      return null;
    }
  }, [signAndPublish]);

  return { publish, publishEvent, publishHighlight };
}
