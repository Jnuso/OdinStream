import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchShareFriends, titleShareUrl, type ShareFriend } from "../data/titleShares";
import type { TitleSummary } from "../data/social";
import { routeToHash, sharedProfileId } from "../data/routes";
import { sendMessage } from "../data/messages";
import "./TitleShares.css";

export default function ShareTitle({ title, token, viewerId }: { title: TitleSummary; token: string | null; viewerId?: string }) {
  const [sendOpen, setSendOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const [message, setMessage] = useState("");
  const [includeProfile, setIncludeProfile] = useState(true);
  const sendPanelId = useId();
  const sendButton = useRef<HTMLButtonElement>(null);
  const copyField = useRef<HTMLInputElement>(null);
  const focusCopyField = useCallback((field: HTMLInputElement | null) => {
    copyField.current = field;
    field?.focus();
  }, []);

  function closeSendPanel() {
    setSendOpen(false);
    sendButton.current?.focus();
  }

  const profile = token ? sharedProfileId(viewerId) : undefined;
  const sharedProfile = includeProfile ? profile : undefined;
  const previewUrl = titleShareUrl(title.media_type, title.id, sharedProfile);
  const titleHash = routeToHash({ name: "title", mediaType: title.media_type, id: title.id, sharedProfile });
  const copyUrl = new URL(titleHash, window.location.origin).href;
  const data = { title: title.name, text: `Check out ${title.name} on OdinStream.`, url: previewUrl };
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const sms = `sms:${appleMobile ? "&" : "?"}body=${encodeURIComponent(`${data.text} ${previewUrl}`)}`;
  const canShare = typeof navigator.share === "function" && (navigator.canShare?.(data) ?? true);

  async function share() {
    setMessage("");
    try {
      await navigator.share(data);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setMessage("Couldn’t open sharing. You can copy the link instead.");
      }
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(copyUrl);
      setManualCopy(false);
      setMessage("Link copied.");
    } catch {
      setManualCopy(true);
      copyField.current?.focus();
      setMessage("Select and copy the title link.");
    }
  }

  return <div className="title-share-actions">
    {profile && <label className="share-profile-option">
      <input type="checkbox" checked={includeProfile} onChange={event => {
        setIncludeProfile(event.target.checked);
        setMessage("");
      }} />
      Include my profile in the link
    </label>}
    <div className="share-buttons">
      <a className="secondary" href={sms}>Text a friend</a>
      {canShare && <button className="secondary" onClick={() => void share()}>Share</button>}
      <button className="secondary" onClick={() => void copy()}>Copy link</button>
      {token && <button ref={sendButton} className="secondary" aria-expanded={sendOpen}
        aria-controls={sendOpen ? sendPanelId : undefined} aria-disabled={sending || undefined}
        onClick={() => {
          if (sending) return;
          setMessage("");
          setSendOpen(value => !value);
        }}>Send in Messages</button>}
    </div>
    {manualCopy && <input ref={focusCopyField} type="url" aria-label="Public title link" readOnly value={copyUrl} onFocus={event => event.target.select()} />}
    {message && <p role="status">{message}</p>}
    {token && sendOpen && <SendToFriend id={sendPanelId} token={token} title={title} sending={sending} onSending={setSending} onClose={closeSendPanel}
      onSent={result => { closeSendPanel(); setMessage(result); }} />}
  </div>;
}

const MAX_RECIPIENTS = 10;

function SendToFriend({ id, token, title, sending, onSending, onClose, onSent }: {
  id: string; token: string; title: TitleSummary; sending: boolean; onSending: (sending: boolean) => void; onClose: () => void; onSent: (message: string) => void;
}) {
  const [friends, setFriends] = useState<ShareFriend[]>([]);
  const [offset, setOffset] = useState<number | null>(0);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [sendError, setSendError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [sentTo, setSentTo] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const pending = useRef(false);

  useEffect(() => {
    mounted.current = true;
    heading.current?.focus();
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (next: number, signal: AbortSignal) => {
    try {
      const page = await fetchShareFriends(token, next, signal);
      if (signal.aborted) return;
      setFriends(previous => next === 0 ? page.items : [...previous, ...page.items.filter(item =>
        !previous.some(friend => friend.user_id === item.user_id))]);
      setOffset(page.next_offset);
      setLoaded(true);
      setLoadError("");
    } catch (error) {
      if (!signal.aborted) setLoadError(error instanceof Error ? error.message : "Couldn’t load your friends.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    queueMicrotask(() => { if (!request.signal.aborted) void load(0, request.signal); });
    return () => request.abort();
  }, [load]);

  async function send() {
    if (pending.current || !selected.length) return;
    pending.current = true;
    onSending(true);
    setSendError("");
    try {
      const attachment = { media_type: title.media_type, tmdb_id: title.id, name: title.name, poster_path: title.poster_path };
      const results = await Promise.allSettled(selected.map(friend => sendMessage(token, friend, note, attachment)));
      if (!mounted.current) return;
      const delivered = [...sentTo, ...selected.filter((_, index) => results[index].status === "fulfilled")];
      const failed = selected.filter((_, index) => results[index].status === "rejected");
      if (!failed.length) {
        onSent(`Sent to ${delivered.length} ${delivered.length === 1 ? "friend" : "friends"} in Messages.`);
        return;
      }
      setSentTo(delivered);
      setSelected(failed);
      const firstError = results.find(result => result.status === "rejected")?.reason;
      const detail = firstError instanceof Error ? firstError.message : "Couldn’t send this title.";
      setSendError(delivered.length ? `Sent to ${delivered.length}. ${detail}` : detail);
    } finally {
      pending.current = false;
      if (mounted.current) onSending(false);
    }
  }

  return <section id={id} className="send-title-panel" aria-labelledby={`${id}-heading`} onKeyDown={event => {
    if (event.key === "Escape" && !sending) {
      event.stopPropagation();
      onClose();
    }
  }}>
    <h2 id={`${id}-heading`} ref={heading} tabIndex={-1}>Send in Messages</h2>
    <p>{title.name}</p>
    {loaded && !friends.length && <p>You can message people who follow you back.</p>}
    {loading && <p role="status">Loading friends…</p>}
    {loadError && <p className="form-error" role="alert">{loadError}</p>}
    <form className="share-friends-form" onSubmit={event => { event.preventDefault(); void send(); }}>
      {friends.length > 0 && <fieldset disabled={sending}>
        <legend>Choose up to {MAX_RECIPIENTS} friends</legend>
        <div className="share-friend-options">{friends.map(friend => {
          const alreadySent = sentTo.includes(friend.user_id);
          const checked = selected.includes(friend.user_id);
          return <label key={friend.user_id}>
            <input type="checkbox" checked={checked || alreadySent}
              disabled={alreadySent || (!checked && selected.length >= MAX_RECIPIENTS)}
              onChange={() => setSelected(previous => checked ? previous.filter(id => id !== friend.user_id) : [...previous, friend.user_id])} />
            <span>{friend.display_name} <small className="muted">@{friend.handle}{alreadySent && " · Sent"}</small></span>
          </label>;
        })}</div>
      </fieldset>}
      {(loadError || (loaded && offset !== null)) && <button type="button" className="secondary" disabled={loading || sending}
        onClick={() => {
          if (!controller.current || offset === null) return;
          setLoading(true);
          setLoadError("");
          void load(offset, controller.current.signal);
        }}>
        {loadError ? "Retry" : "More friends"}
      </button>}
      {friends.length > 0 && <>
        <label className="share-note">Note (optional)<textarea maxLength={280} rows={3} value={note}
          onChange={event => setNote(event.target.value)} disabled={sending} /></label>
        <button className="primary" disabled={!selected.length} aria-disabled={sending || undefined} type="submit">{sending ? "Sending…" : "Send"}</button>
      </>}
      <button type="button" className="secondary" disabled={sending} onClick={onClose}>Cancel</button>
      {sendError && <p className="form-error" role="alert">{sendError}</p>}
    </form>
  </section>;
}
