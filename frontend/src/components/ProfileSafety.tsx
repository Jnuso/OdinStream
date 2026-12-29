import OverflowMenu from "./OverflowMenu";
import { useEffect, useRef, useState } from "react";
import { api } from "../data/api";
import Modal from "./Modal";

type SafetyAction = "block" | "mute";
type SafetyEntry = { target_id: string; kind: SafetyAction; display_name: string; handle: string };

function changeSafety(token: string, id: string, kind: SafetyAction, method: "PUT" | "DELETE") {
  return api(`/api/me/profile-safety/${id}/${kind}`, token, { method });
}

export function ProfileSafetyActions({ token, profileId, name, onChanged, onBlocked }: {
  token: string; profileId: string; name: string; onChanged: () => void; onBlocked: () => void;
}) {
  const [blockedDialog, setBlockedDialog] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const cancelBlock = useRef<HTMLButtonElement>(null);
  const [muted, setMuted] = useState<boolean | null>(null);
  const [muteLoadFailed, setMuteLoadFailed] = useState(false);
  const [muteAttempt, setMuteAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [muteNotice, setMuteNotice] = useState("");
  const mounted = useRef(true);
  const pending = useRef(false);
  const statusRead = useRef<AbortController | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (menu.current && !blockedDialog && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [blockedDialog]);

  useEffect(() => {
    const controller = new AbortController();
    statusRead.current = controller;
    void api<{ items: SafetyEntry[] }>("/api/me/profile-safety", token, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setMuted(data.items?.some(item => item.target_id === profileId && item.kind === "mute") ?? false);
      setMuteLoadFailed(false);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setMuted(null);
        setMuteLoadFailed(true);
      }
    });
    return () => controller.abort();
  }, [token, profileId, muteAttempt]);

  async function save(kind: SafetyAction) {
    if (pending.current || (kind === "mute" && muted === null)) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setMuteNotice("");
    try {
      await changeSafety(token, profileId, kind, kind === "mute" && muted ? "DELETE" : "PUT");
      statusRead.current?.abort();
      onChanged();
      if (!mounted.current) return;
      if (kind === "block") {
        setBlockedDialog(false);
        onBlocked();
      } else {
        setMuted(!muted);
        setMuteLoadFailed(false);
        setMuteNotice(`${muted ? "Unmuted" : "Muted"} ${name}.`);
      }
    } catch {
      if (mounted.current) setError("Couldn’t save this change. Please try again.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <div className="profile-safety-actions">
    <OverflowMenu menuRef={menu} className="profile-overflow" label="More profile actions"
      summaryClassName="secondary" summary={<span aria-hidden="true">⋯</span>} keepOpen={blockedDialog}>
      <div className="profile-overflow-panel">
        <button type="button" disabled={muted === null} aria-disabled={busy || muted === null}
          onClick={() => void save("mute")}>{muted ? "Unmute" : "Mute"}</button>
        <button type="button" disabled={busy} onClick={() => { setError(""); setBlockedDialog(true); }}>Block</button>
        {muteLoadFailed && <div>
          <p className="form-error" role="alert">Couldn’t load mute status.</p>
          <button type="button" onClick={() => {
            setMuteLoadFailed(false);
            setMuteAttempt(value => value + 1);
          }}>Retry mute status</button>
        </div>}
        {error && !blockedDialog && <p className="form-error" role="alert">{error}</p>}
        <div className="profile-overflow-status" role="status">{muteNotice && <p>{muteNotice}</p>}</div>
      </div>
    </OverflowMenu>
    {blockedDialog && <Modal label="Block profile" closeDisabled={busy} initialFocus={cancelBlock} onClose={() => setBlockedDialog(false)}>
      <h2>Block {name}?</h2>
      <p>This removes follows in both directions and hides their profile, reviews, and shared titles. You can unblock them in Settings.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="confirmation-actions">
        <button ref={cancelBlock} type="button" className="secondary" disabled={busy} onClick={() => setBlockedDialog(false)}>Cancel</button>
        <button type="button" className="primary" aria-disabled={busy} onClick={() => void save("block")}>{busy ? "Blocking…" : "Block profile"}</button>
      </div>
    </Modal>}
  </div>;
}

export default function ProfileSafetySettings({ token, onChanged }: { token: string; onChanged: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(true);
  const pending = useRef(false);
  const listRead = useRef<AbortController | null>(null);
  const [items, setItems] = useState<SafetyEntry[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    listRead.current = controller;
    void api<{ items: SafetyEntry[] }>("/api/me/profile-safety", token, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) {
        setItems(data.items ?? []);
        setLoadFailed(false);
      }
    }).catch(() => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [token, attempt]);

  async function remove(item: SafetyEntry, trigger: HTMLButtonElement) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await changeSafety(token, item.target_id, item.kind, "DELETE");
      listRead.current?.abort();
      onChanged();
      if (!mounted.current) return;
      if (document.activeElement === trigger || document.activeElement === document.body) heading.current?.focus();
      setItems(previous => previous?.filter(entry => entry.target_id !== item.target_id || entry.kind !== item.kind) ?? []);
      setLoadFailed(false);
      setNotice(`${item.kind === "block" ? "Unblocked" : "Unmuted"} ${item.display_name}.`);
    } catch {
      if (mounted.current) setError("Couldn’t save this change. Please try again.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return <section className="account-preferences">
    <h2 ref={heading} tabIndex={-1}>Blocked and muted accounts</h2>
    <div role="status">{notice && <p>{notice}</p>}</div>
    {loadFailed && <div>
      <p className="form-error" role="alert">Couldn’t load your blocked and muted accounts.</p>
      <button type="button" className="secondary" onClick={() => { setLoadFailed(false); setAttempt(value => value + 1); }}>Retry account list</button>
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {!items && !loadFailed && <p role="status">Loading accounts…</p>}
    {items?.length === 0 && <p className="muted">You haven’t blocked or muted anyone.</p>}
    {!!items?.length && <ul className="profile-safety-list">{items.map(item => <li key={`${item.target_id}:${item.kind}`}>
      <span>{item.display_name} <span className="muted">@{item.handle}</span></span>
      <button type="button" className="secondary" disabled={busy} onClick={event => void remove(item, event.currentTarget)}
        aria-label={`${item.kind === "block" ? "Unblock" : "Unmute"} ${item.display_name}`}>
        {item.kind === "block" ? "Unblock" : "Unmute"}
      </button>
    </li>)}</ul>}
  </section>;
}
