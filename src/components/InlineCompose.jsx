import { useState } from "react";
import Avatar from "./Avatar.jsx";
import ComposeSheet from "./ComposeSheet.jsx";

/**
 * "Write a comment…" prompt under an article or event. Tapping it opens the
 * regular compose sheet as a reply, so comments get the same editor as every
 * other reply: mentions, emoji, GIFs, uploads and drafts.
 */
export default function InlineCompose({
  replyTo, myPubkey, myProfile, profiles, events = [],
  publishEvent, onSuccess,
  blossomServers = [], customEmojis = [],
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="cal-inline-compose">
        <Avatar pk={myPubkey} profiles={profiles} size={32} />
        <button type="button" className="cal-inline-compose-prompt" onClick={() => setOpen(true)}>
          Write a comment…
        </button>
      </div>
      {open && (
        <ComposeSheet
          replyTo={replyTo}
          profiles={profiles}
          myPubkey={myPubkey}
          myProfile={myProfile}
          events={events}
          publishEvent={publishEvent}
          onPrepend={ev => onSuccess?.(ev)}
          onDismiss={() => setOpen(false)}
          customEmojis={customEmojis}
          blossomServers={blossomServers}
        />
      )}
    </>
  );
}
