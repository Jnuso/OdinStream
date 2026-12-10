import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api } from "../data/api";
import { cachedCatalog, seasonPath, titleDetailsPath } from "../data/catalogCache";
import {
  episodeLabel, fetchConversations, fetchThread, markConversationRead, sendMessage,
  type Attachment, type Conversation, type Message, type MessageCursor, type MessageFriend,
} from "../data/messages";
import { navigateRoute } from "../data/navigation";
import type { MessageAttachRef } from "../data/routes";
import { avatarColor, formatYear, initials, type TitleSummary } from "../data/social";
import { fetchShareFriends, type ShareFriend } from "../data/titleShares";
import Poster from "./Poster";
import RouteLink from "./RouteLink";
import "./Messages.css";

const THREAD_POLL_MS = 8000;
const LIST_POLL_MS = 20000;

export default function Messages({ token, viewerId, friendId, attach, onRead }: {
  token: string;
  viewerId: string;
  friendId?: string;
  attach?: MessageAttachRef;
  onRead: () => void;
}) {
  const [list, setList] = useState<{ items: Conversation[]; nextOffset: number | null; pages: number } | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [listError, setListError] = useState("");
  const [listVersion, setListVersion] = useState(0);
  const [picking, setPicking] = useState(false);
  const pendingAttachment = useAttachmentFromRoute(attach);
  const conversations = list?.items ?? null;
  const expandingList = !!list && list.pages < pageCount;
  const loadingMore = expandingList && !listError;

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const items = new Map<string, Conversation>();
        let nextOffset: number | null = 0;
        // Refresh the visible prefix so an incoming message can move a chat to the top.
        for (let pageIndex = 0; pageIndex < pageCount && nextOffset !== null; pageIndex++) {
          const offset: number = nextOffset;
          const page = await fetchConversations(token, offset, controller.signal);
          if (controller.signal.aborted) return;
          for (const item of page.items) {
            if (!items.has(item.friend.id)) items.set(item.friend.id, item);
          }
          nextOffset = page.next_offset !== null && page.next_offset > offset ? page.next_offset : null;
        }
        setList({ items: [...items.values()], nextOffset, pages: pageCount });
        setListError("");
      } catch (error) {
        if (!controller.signal.aborted) setListError(error instanceof Error ? error.message : "Couldn’t load your messages.");
      } finally {
        pending = false;
      }
    }
    void load();
    const interval = window.setInterval(() => { if (document.visibilityState !== "hidden") void load(); }, LIST_POLL_MS);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [token, listVersion, pageCount]);

  const refreshList = useCallback(() => setListVersion(version => version + 1), []);
  const openFriend = (id: string) => {
    setPicking(false);
    navigateRoute({ name: "community", tab: "messages", friend: id, attach });
  };
  const choosingForAttachment = !!attach && !friendId;

  return <section className="messages-page" aria-label="Messages">
    <div className={`messages-layout ${friendId ? "thread-open" : ""}`}>
      <aside className="conversation-list" aria-label="Conversations">
        <div className="conversation-list-header">
          <h2>Chats</h2>
          <button className="secondary" aria-expanded={picking || choosingForAttachment}
            onClick={() => setPicking(value => !value)}>New message</button>
        </div>
        {choosingForAttachment && pendingAttachment && <p className="attach-prompt" role="status">
          Choose a friend to send <strong>{attachmentLabel(pendingAttachment)}</strong>.
        </p>}
        {(picking || choosingForAttachment) && <FriendPicker token={token} onPick={openFriend} />}
        {listError && <div role="alert">
          <p className="form-error">{listError}</p>
          {!expandingList && <button className="secondary" onClick={refreshList}>Retry</button>}
        </div>}
        {!conversations && !listError && <p className="muted" role="status">Loading chats…</p>}
        {conversations && !conversations.length && !picking && !choosingForAttachment && <p className="muted">
          No messages yet. Start a chat with someone who follows you back.
        </p>}
        {conversations && conversations.length > 0 && <ul>
          {conversations.map(conversation => <li key={conversation.friend.id}>
            <RouteLink to={{ name: "community", tab: "messages", friend: conversation.friend.id }}
              className={`conversation-row ${conversation.friend.id === friendId ? "active" : ""}`}
              aria-current={conversation.friend.id === friendId ? "page" : undefined}>
              <Avatar friend={conversation.friend} />
              <span className="conversation-text">
                <strong>{conversation.friend.display_name}</strong>
                <span className="muted">{previewText(conversation.last_message)}</span>
              </span>
              {conversation.unread_count > 0 && <span className="unread-pill"
                aria-label={`${conversation.unread_count} unread`}>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</span>}
            </RouteLink>
          </li>)}
        </ul>}
        {list && (list.nextOffset !== null || pageCount > 1) && <button type="button" className="secondary"
          aria-disabled={loadingMore || list.nextOffset === null} onClick={() => {
            if (loadingMore || list.nextOffset === null) return;
            if (expandingList) refreshList();
            else setPageCount(list.pages + 1);
          }}>
          {loadingMore ? "Loading chats…" : list.nextOffset === null ? "All chats loaded"
            : expandingList ? "Retry loading chats" : "Load more chats"}
        </button>}
      </aside>
      {friendId ? <ThreadView key={`${viewerId}:${friendId}`} token={token} friendId={friendId}
        initialAttachment={pendingAttachment} onActivity={() => { refreshList(); onRead(); }} />
        : <div className="thread-empty muted"><p>Choose a chat or start a new one.</p></div>}
    </div>
  </section>;
}

function ThreadView({ token, friendId, initialAttachment, onActivity }: {
  token: string; friendId: string; initialAttachment: Attachment | null; onActivity: () => void;
}) {
  const [friend, setFriend] = useState<MessageFriend | null>(null);
  const [canMessage, setCanMessage] = useState(true);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<MessageCursor | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const scroller = useRef<HTMLOListElement>(null);
  const stickToBottom = useRef(true);
  const activity = useRef(onActivity);
  const request = useRef<AbortController | null>(null);
  const readQueue = useRef(new Set<string>());
  const sendingRead = useRef(false);
  useLayoutEffect(() => { activity.current = onActivity; }, [onActivity]);

  const markLoadedRead = useCallback(async (items: Message[], signal: AbortSignal) => {
    for (const message of items) {
      if (!message.from_me && !message.read_at) readQueue.current.add(message.id);
    }
    if (sendingRead.current) return;
    sendingRead.current = true;
    try {
      while (readQueue.current.size && !signal.aborted) {
        const ids = [...readQueue.current].slice(0, 50);
        await markConversationRead(token, friendId, ids, signal);
        if (signal.aborted) return;
        for (const id of ids) readQueue.current.delete(id);
        activity.current();
      }
    } catch {
      // Keep failed acknowledgments for the next thread refresh.
    } finally {
      sendingRead.current = false;
    }
  }, [token, friendId]);

  const merge = useCallback((incoming: Message[]) => {
    setMessages(previous => {
      const byId = new Map(previous.map(message => [message.id, message]));
      for (const message of incoming) byId.set(message.id, message);
      return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    let first = true;
    let pending = false;
    async function load() {
      if (pending || (!first && document.visibilityState === "hidden")) return;
      pending = true;
      try {
        const page = await fetchThread(token, friendId, null, controller.signal);
        if (controller.signal.aborted) return;
        setFriend(page.friend);
        setCanMessage(page.can_message);
        merge(page.items);
        if (first) setCursor(page.next_cursor);
        setLoaded(true);
        setError("");
        first = false;
        await markLoadedRead(page.items, controller.signal);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Couldn’t load this chat.");
        setLoaded(true);
      } finally {
        pending = false;
      }
    }
    void load();
    const interval = window.setInterval(() => void load(), THREAD_POLL_MS);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [token, friendId, merge, markLoadedRead]);

  useLayoutEffect(() => {
    const list = scroller.current;
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight;
  }, [messages]);

  async function loadEarlier() {
    const signal = request.current?.signal;
    if (!cursor || loadingEarlier || !signal || signal.aborted) return;
    setLoadingEarlier(true);
    const list = scroller.current;
    const fromBottom = list ? list.scrollHeight - list.scrollTop : 0;
    try {
      const page = await fetchThread(token, friendId, cursor, signal);
      if (signal.aborted) return;
      stickToBottom.current = false;
      merge(page.items);
      setCursor(page.next_cursor);
      requestAnimationFrame(() => { if (list) list.scrollTop = list.scrollHeight - fromBottom; });
      void markLoadedRead(page.items, signal);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Couldn’t load earlier messages.");
    } finally {
      setLoadingEarlier(false);
    }
  }

  const name = friend?.display_name ?? "Chat";
  return <section className="thread" aria-label={friend ? `Chat with ${name}` : "Chat"}>
    <header className="thread-header">
      <RouteLink className="thread-back text-button" to={{ name: "community", tab: "messages" }} aria-label="Back to chats">‹ Chats</RouteLink>
      {friend && <RouteLink className="thread-person" to={{ name: "profile", id: friend.id, section: "overview" }}>
        <Avatar friend={friend} />
        <span><strong>{friend.display_name}</strong> <span className="muted">@{friend.handle}</span></span>
      </RouteLink>}
    </header>
    {!loaded && <p className="muted thread-status" role="status">Loading chat…</p>}
    {error && <p className="form-error thread-status" role="alert">{error}</p>}
    {loaded && <ol className="message-list" ref={scroller} aria-live="polite" onScroll={event => {
      const list = event.currentTarget;
      stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    }}>
      {cursor && <li className="load-earlier"><button className="text-button" onClick={() => void loadEarlier()}
        disabled={loadingEarlier}>{loadingEarlier ? "Loading…" : "Load earlier messages"}</button></li>}
      {!messages.length && !error && <li className="muted thread-start">Say hi to {name}, or send them something to watch.</li>}
      {messages.map((message, index) => {
        const previous = messages[index - 1];
        const showDay = !previous || dayKey(previous.created_at) !== dayKey(message.created_at);
        return <li key={message.id} className={`message ${message.from_me ? "mine" : "theirs"}`}>
          {showDay && <p className="message-day">{formatDay(message.created_at)}</p>}
          <div className="message-bubble">
            {message.title && <TitleCard title={message.title} />}
            {message.body && <p className="message-body">{message.body}</p>}
          </div>
          <time className="message-time" dateTime={message.created_at}>
            {formatTime(message.created_at)}{message.from_me && message.read_at ? " · Read" : ""}
          </time>
        </li>;
      })}
    </ol>}
    {loaded && (canMessage
      ? <Composer key={initialAttachment ? attachmentLabel(initialAttachment) : "plain"} token={token} friendId={friendId} friendName={name} initialAttachment={initialAttachment}
        onSent={message => { stickToBottom.current = true; merge([message]); activity.current(); }} />
      : <p className="thread-locked muted">You can read this chat, but you can only send messages to people who follow you back.</p>)}
  </section>;
}

function Composer({ token, friendId, friendName, initialAttachment, onSent }: {
  token: string; friendId: string; friendName: string; initialAttachment: Attachment | null; onSent: (message: Message) => void;
}) {
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<Attachment | null>(initialAttachment);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const textId = useId();

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (pending.current || (!text.trim() && !attachment)) return;
    pending.current = true;
    setSending(true);
    setError("");
    try {
      const message = await sendMessage(token, friendId, text, attachment);
      setText("");
      setAttachment(null);
      if (initialAttachment) navigateRoute({ name: "community", tab: "messages", friend: friendId }, true);
      onSent(message);
      field.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t send your message.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  return <form className="composer" onSubmit={submit}>
    {pickerOpen && <TitlePicker token={token} onPick={picked => { setAttachment(picked); setPickerOpen(false); field.current?.focus(); }}
      onClose={() => setPickerOpen(false)} />}
    {attachment && <div className="composer-attachment">
      <Poster name={attachment.name} posterPath={attachment.poster_path} size="w185" />
      <span>{attachmentLabel(attachment)}</span>
      <button type="button" className="text-button" aria-label={`Remove ${attachment.name}`} onClick={() => setAttachment(null)}>Remove</button>
    </div>}
    <div className="composer-row">
      <button type="button" className="secondary composer-attach" aria-expanded={pickerOpen}
        onClick={() => setPickerOpen(value => !value)} disabled={sending}>Attach title</button>
      <label htmlFor={textId} className="sr-only">Message {friendName}</label>
      <textarea id={textId} ref={field} rows={1} maxLength={2000} value={text} placeholder={`Message ${friendName}`}
        onChange={event => setText(event.target.value)} onKeyDown={onKeyDown} disabled={sending} />
      <button className="primary" type="submit" disabled={!text.trim() && !attachment} aria-disabled={sending || undefined}>
        {sending ? "Sending…" : "Send"}
      </button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </form>;
}

type Season = { season_number: number; name: string | null; episode_count: number | null };
type EpisodeOption = { episode_number: number; name: string | null };

function TitlePicker({ token, onPick, onClose }: { token: string; onPick: (attachment: Attachment) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TitleSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [show, setShow] = useState<TitleSummary | null>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => { search.current?.focus(); }, []);

  async function find(event: FormEvent) {
    event.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setError("");
    try {
      const page = await api<{ items: TitleSummary[] }>(`/api/catalog/search?query=${encodeURIComponent(query.trim())}`, token);
      setResults(page.items.slice(0, 8));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed. Try again.");
    } finally {
      setSearching(false);
    }
  }

  const base = (title: TitleSummary): Attachment => ({
    media_type: title.media_type, tmdb_id: title.id, name: title.name, poster_path: title.poster_path,
  });

  return <div className="title-picker" role="dialog" aria-label="Attach a title" onKeyDown={event => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); }
  }}>
    <div className="title-picker-header">
      <strong>{show ? `Send ${show.name}` : "Attach a movie or show"}</strong>
      <button type="button" className="text-button" onClick={show ? () => setShow(null) : onClose}>{show ? "Back" : "Close"}</button>
    </div>
    {show ? <EpisodePicker show={show} onPick={episode => onPick({ ...base(show), ...episode })} onWholeShow={() => onPick(base(show))} />
      : <>
        <div className="title-picker-search" role="search">
          <input ref={search} type="search" aria-label="Search titles to attach" placeholder="Search movies and shows"
            value={query} maxLength={200} onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter") void find(event); }} />
          <button type="button" className="secondary" onClick={event => void find(event)} disabled={searching || !query.trim()}>
            {searching ? "Searching…" : "Search"}
          </button>
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {results && !results.length && <p className="muted">No matches.</p>}
        {results && results.length > 0 && <ul className="title-picker-results">
          {results.map(title => <li key={`${title.media_type}:${title.id}`}>
            <button type="button" onClick={() => title.media_type === "tv" ? setShow(title) : onPick(base(title))}>
              <Poster name={title.name} posterPath={title.poster_path} size="w185" />
              <span><strong>{title.name}</strong>
                <span className="muted">{title.media_type === "tv" ? "TV show" : "Movie"}{title.release_date ? ` · ${formatYear(title.release_date)}` : ""}</span></span>
            </button>
          </li>)}
        </ul>}
      </>}
  </div>;
}

function EpisodePicker({ show, onPick, onWholeShow }: {
  show: TitleSummary; onPick: (episode: Pick<Attachment, "season_number" | "episode_number" | "episode_name">) => void; onWholeShow: () => void;
}) {
  const [seasons, setSeasons] = useState<Season[] | null>(null);
  const [season, setSeason] = useState<number | null>(null);
  const [loadedEpisodes, setLoadedEpisodes] = useState<{ season: number; items: EpisodeOption[] } | null>(null);
  const episodes = loadedEpisodes && loadedEpisodes.season === season ? loadedEpisodes.items : null;
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    cachedCatalog<{ seasons?: Season[] }>(titleDetailsPath("tv", show.id))
      .then(details => {
        if (!active) return;
        const list = (details.seasons ?? []).filter(item => (item.episode_count ?? 1) > 0);
        setSeasons(list);
        setSeason(list.find(item => item.season_number > 0)?.season_number ?? list[0]?.season_number ?? null);
      })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Couldn’t load seasons."); });
    return () => { active = false; };
  }, [show.id]);

  useEffect(() => {
    if (season === null) return;
    let active = true;
    cachedCatalog<{ episodes: EpisodeOption[] }>(seasonPath(show.id, season))
      .then(data => { if (active) setLoadedEpisodes({ season, items: data.episodes }); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Couldn’t load episodes."); });
    return () => { active = false; };
  }, [show.id, season]);

  return <div className="episode-picker">
    <button type="button" className="secondary" onClick={onWholeShow}>Send the whole show</button>
    <p className="muted">Or pick an episode:</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    {seasons && seasons.length > 0 && <label>Season
      <select value={season ?? ""} onChange={event => setSeason(Number(event.target.value))}>
        {seasons.map(item => <option key={item.season_number} value={item.season_number}>
          {item.name || (item.season_number === 0 ? "Specials" : `Season ${item.season_number}`)}
        </option>)}
      </select>
    </label>}
    {!seasons && !error && <p className="muted" role="status">Loading seasons…</p>}
    {season !== null && !episodes && !error && <p className="muted" role="status">Loading episodes…</p>}
    {episodes && <ul className="episode-options">
      {episodes.map(episode => <li key={episode.episode_number}>
        <button type="button" className="text-button" onClick={() => onPick({
          season_number: season!, episode_number: episode.episode_number, episode_name: episode.name,
        })}>{episodeLabel({ season_number: season!, episode_number: episode.episode_number, name: episode.name })}</button>
      </li>)}
    </ul>}
  </div>;
}

function FriendPicker({ token, onPick }: { token: string; onPick: (id: string) => void }) {
  const [friends, setFriends] = useState<ShareFriend[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetchShareFriends(token, 0, controller.signal)
      .then(page => { if (!controller.signal.aborted) setFriends(page.items); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Couldn’t load your friends."); });
    return () => controller.abort();
  }, [token]);
  return <div className="friend-picker">
    {!friends && !error && <p className="muted" role="status">Loading friends…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {friends && !friends.length && <p className="muted">You can message people who follow you back. Follow someone and ask them to follow you.</p>}
    {friends && friends.length > 0 && <ul aria-label="Friends you can message">
      {friends.map(friend => <li key={friend.user_id}>
        <button type="button" className="friend-option" onClick={() => onPick(friend.user_id)}>
          <Avatar friend={{ id: friend.user_id, display_name: friend.display_name, handle: friend.handle }} />
          <span><strong>{friend.display_name}</strong> <span className="muted">@{friend.handle}</span></span>
        </button>
      </li>)}
    </ul>}
  </div>;
}

function TitleCard({ title }: { title: NonNullable<Message["title"]> }) {
  return <RouteLink className="message-title" to={{ name: "title", mediaType: title.media_type, id: title.id,
    section: title.episode ? "progress" : undefined }}>
    <Poster name={title.name} posterPath={title.poster_path} size="w185" />
    <span>
      <strong>{title.name}</strong>
      <span className="muted">{title.episode ? episodeLabel(title.episode)
        : `${title.media_type === "tv" ? "TV show" : "Movie"}${title.release_date ? ` · ${formatYear(title.release_date)}` : ""}`}</span>
    </span>
  </RouteLink>;
}

function Avatar({ friend }: { friend: MessageFriend }) {
  return <span aria-hidden="true" className={`avatar ${avatarColor(friend.id)}`}>{initials(friend.display_name)}</span>;
}

/** Resolves a title (and episode) named in the address into an attachment preview. */
function useAttachmentFromRoute(attach?: MessageAttachRef) {
  const [attachment, setAttachment] = useState<{ key: string; value: Attachment } | null>(null);
  const mediaType = attach?.mediaType;
  const id = attach?.id;
  const seasonNumber = attach?.season;
  const episodeNumber = attach?.episode;
  useEffect(() => {
    if (!mediaType || !id) return;
    const ref = { mediaType, id, season: seasonNumber, episode: episodeNumber };
    let active = true;
    (async () => {
      const details = await cachedCatalog<{ name: string; poster_path: string | null }>(titleDetailsPath(ref.mediaType, ref.id));
      let episodeName: string | null = null;
      if (ref.season !== undefined && ref.episode !== undefined) {
        const season = await cachedCatalog<{ episodes: EpisodeOption[] }>(seasonPath(ref.id, ref.season)).catch(() => null);
        episodeName = season?.episodes.find(item => item.episode_number === ref.episode)?.name ?? null;
      }
      if (!active) return;
      setAttachment({
        key: `${ref.mediaType}:${ref.id}:${ref.season ?? ""}:${ref.episode ?? ""}`,
        value: {
          media_type: ref.mediaType, tmdb_id: ref.id, name: details.name, poster_path: details.poster_path,
          ...(ref.season !== undefined && ref.episode !== undefined
            ? { season_number: ref.season, episode_number: ref.episode, episode_name: episodeName } : {}),
        },
      });
    })().catch(() => {});
    return () => { active = false; };
  }, [mediaType, id, seasonNumber, episodeNumber]);
  const current = mediaType && id ? `${mediaType}:${id}:${seasonNumber ?? ""}:${episodeNumber ?? ""}` : "";
  return attachment?.key === current ? attachment.value : null;
}

function attachmentLabel(attachment: Attachment) {
  return attachment.season_number !== undefined && attachment.episode_number !== undefined
    ? `${attachment.name} · ${episodeLabel({ season_number: attachment.season_number, episode_number: attachment.episode_number, name: attachment.episode_name })}`
    : attachment.name;
}

function previewText(message: Message) {
  const prefix = message.from_me ? "You: " : "";
  if (message.body) return prefix + message.body;
  if (message.title) return `${prefix}Sent ${message.title.episode ? `${message.title.name} ${episodeLabel(message.title.episode)}` : message.title.name}`;
  return prefix;
}

function dayKey(iso: string) { return new Date(iso).toDateString(); }
function formatDay(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
function formatTime(iso: string) { return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
