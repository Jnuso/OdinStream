import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "../data/auth";
import { googleSignInEnabled, signInWithGoogle, usesOnlyExternalSignIn } from "../data/googleAuth";
import { cachedCatalog, catalogImageUrl } from "../data/catalogCache";
import { ApiError, api } from "../data/api";
import Skeleton from "./Skeleton";
import BrandWordmark from "./BrandWordmark";
import FavoritesPicker from "./FavoritesPicker";
import StreamingServicePicker from "./StreamingServicePicker";
import { favoriteKey, fetchFavorites, type Favorite } from "../data/favorites";
import { preferenceOptions, type createPreferencesCache, type Preferences } from "../data/preferencesCache";

type Artwork = { poster_path?: string; backdrop_path?: string };

function AccountArtwork() {
  const [titles, setTitles] = useState<Artwork[]>([]);
  useEffect(() => {
    if (!window.matchMedia?.("(min-width: 1050px)").matches) return;
    let active = true;
    cachedCatalog<{ items: Artwork[] }>("/api/catalog/trending")
      .then(data => { if (active) setTitles(data.items ?? []); })
      .catch(() => { /* Artwork is optional when the catalog is offline. */ });
    return () => { active = false; };
  }, []);
  const posters = titles.flatMap(item => item.poster_path ? [item.poster_path] : []).slice(0, 2);
  const scene = titles.find(item => item.backdrop_path)?.backdrop_path;
  if (posters.length < 2 || !scene) return null;
  return <div className="account-art" aria-hidden="true">
    {posters.map((path, index) => <img key={index} alt="" src={catalogImageUrl(path, "w342")} />)}
    <img alt="" src={catalogImageUrl(scene, "w780")} />
  </div>;
}

export function AccountFavorites({ token, onChange, onPersisted }: {
  token: string; onChange?: () => void; onPersisted?: () => void;
}) {
  const mounted = useRef(true);
  const pending = useRef(false);
  const [items, setItems] = useState<Favorite[] | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchFavorites(token, controller.signal).then(({ titles, people }) => {
      if (!controller.signal.aborted) setItems([...titles, ...people]);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load favorites.");
    });
    return () => controller.abort();
  }, [token, attempt]);

  async function change(item: Favorite, method: "PUT" | "DELETE") {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    const path = item.media_type ? `favorite-titles/${item.media_type}/${item.id}` : `favorite-people/${item.id}`;
    try {
      await api(`/api/me/${path}`, token, { method });
      onPersisted?.();
      if (!mounted.current) return;
      onChange?.();
      setNotice("Saved");
      setItems(previous => {
        const remaining = (previous ?? []).filter(value => favoriteKey(value) !== favoriteKey(item));
        return method === "PUT" ? [item, ...remaining] : remaining;
      });
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : "Could not update favorites.");
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return <section className="account-preferences preferences">
    <h2>Favorites</h2>
    <div role="status">{notice}</div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {items ? <>
      <FavoritesPicker scope="titles" selected={items.filter(item => Boolean(item.media_type))} disabled={saving}
        onAdd={item => void change(item, "PUT")} onRemove={item => void change(item, "DELETE")} />
      <FavoritesPicker scope="people" selected={items.filter(item => !item.media_type)} disabled={saving}
        onAdd={item => void change(item, "PUT")} onRemove={item => void change(item, "DELETE")} />
    </>
      : error ? <button type="button" className="secondary" onClick={() => {
        setError("");
        setAttempt(value => value + 1);
      }}>Retry loading favorites</button>
        : <Skeleton label="Loading favorites…" variant="form" />}
  </section>;
}

export function AccountPreferences({ token, cache, onChange, onPersisted }: {
  token: string; cache?: ReturnType<typeof createPreferencesCache>; onChange?: () => void; onPersisted?: () => void;
}) {
  const mounted = useRef(true);
  const pending = useRef(false);
  const [preferences, setPreferences] = useState<Preferences | null>(() => cache?.peekFresh() ?? null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [request, setRequest] = useState(() => preferences ? null : { token, cache });
  const cacheRef = useRef(cache);
  useLayoutEffect(() => { cacheRef.current = cache; }, [cache]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!request) return;
    let active = true;
    (request.cache?.load() ?? api<Preferences>("/api/me/preferences", request.token))
      .then(data => { if (active) setPreferences(data); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Could not load your taste."); });
    return () => { active = false; };
  }, [request]);

  function updateChoices(key: keyof Preferences, update: (selected: string[]) => string[]) {
    setPreferences(previous => {
      if (!previous) return previous;
      return { ...previous, [key]: update(previous[key]) };
    });
    setMessage(""); setError("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!preferences || pending.current) return;
    pending.current = true;
    const savingCache = cacheRef.current;
    setSaving(true); setError(""); setMessage("");
    try {
      const saved = await api<Preferences>("/api/me/preferences", token, { method: "PUT", body: JSON.stringify(preferences) });
      savingCache?.store(saved);
      // The keyed editor retains its account identity through token renewal.
      if (cacheRef.current !== savingCache) cacheRef.current?.store(saved);
      onPersisted?.();
      if (!mounted.current) return;
      onChange?.();
      setPreferences(saved); setMessage("Taste saved.");
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not save your taste."); }
    finally { pending.current = false; if (mounted.current) setSaving(false); }
  }

  let content;
  if (preferences) content = (
      <form onSubmit={save}>
        {!preferences.favorite_genres.length && !preferences.streaming_services.length && <p>Choose favorites to personalize your account, or leave them empty for now.</p>}
        <fieldset disabled={saving}><legend>Favorite genres</legend>
          {preferenceOptions.favorite_genres.map(option => <label className="service-check" key={option}>
            <input type="checkbox" checked={preferences.favorite_genres.includes(option)}
              onChange={() => updateChoices("favorite_genres", selected =>
                selected.includes(option) ? selected.filter(item => item !== option) : [...selected, option])} />{option}
          </label>)}
        </fieldset>
        <fieldset disabled={saving}><legend>Streaming services</legend>
          <StreamingServicePicker selected={preferences.streaming_services}
            onChange={names => updateChoices("streaming_services", () => names)} />
        </fieldset>
        <p className="muted">Streaming recommendations use U.S. availability. You can choose another country in title details.</p>
        <button className="primary" type="submit" aria-disabled={saving}>{saving ? "Saving…" : "Save taste"}</button>
        {message && <p role="status">{message}</p>}
      </form>);
  else content = error
    ? <button className="secondary" onClick={() => { setError(""); setRequest({ token, cache }); }}>Retry loading taste</button>
    : <Skeleton label="Loading taste…" variant="form" />;
  return <section className="account-preferences preferences"><h2>Genres and streaming services</h2>
    {error && <p className="form-error" role="alert">{error}</p>}
    {content}
  </section>;
}

type Mode = "signin" | "signup" | "reset" | "recovery";

function ChangeCredential({ field }: { field: "email" | "password" }) {
  const mounted = useRef(true);
  const pending = useRef(false);
  const submitButton = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "success" | "error"; text: string }>();
  const isEmail = field === "email";
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!supabase || pending.current) return;
    pending.current = true;
    if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) submitButton.current?.focus();
    setBusy(true);
    setStatus(undefined);
    try {
      const { error } = isEmail
        ? await supabase.auth.updateUser({ email: value.trim() }, { emailRedirectTo: window.location.origin + "/" })
        : await supabase.auth.updateUser({ password: value });
      if (error) throw error;
      if (!mounted.current) return;
      setValue("");
      setStatus({ kind: "success", text: isEmail ? "Check your inbox for confirmation instructions." : "Password updated." });
    } catch (error) {
      if (mounted.current) setStatus({ kind: "error", text: error instanceof Error ? error.message : `Could not change your ${field}.` });
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  return <form className="account-form change-credential" onSubmit={submit}>
    <label htmlFor={`change-${field}`}>New {field}</label>
    <input id={`change-${field}`} type={field} value={value} required disabled={busy}
      autoComplete={isEmail ? "email" : "new-password"} minLength={isEmail ? undefined : 8}
      onChange={event => setValue(event.target.value)} />
    <button ref={submitButton} className="secondary" type="submit" disabled={!value} aria-disabled={busy}>{busy ? "Updating…" : `Change ${field}`}</button>
    {status && <p className={status.kind === "error" ? "form-error" : undefined}
      role={status.kind === "error" ? "alert" : "status"}>{status.text}</p>}
  </form>;
}

function DeleteAccount({ token, onDeleted, passwordless = false }: {
  token: string; onDeleted: () => void; passwordless?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [needsReauth, setNeedsReauth] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (confirmation !== "DELETE" || (!passwordless && !password) || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNeedsReauth(false);
    try {
      await api<void>("/api/me", token, {
        method: "DELETE",
        body: JSON.stringify(passwordless ? {} : { password }),
      });
      if (mounted.current) onDeleted();
    } catch (err) {
      if (!mounted.current) return;
      setNeedsReauth(passwordless && err instanceof ApiError && err.code === "reauthentication_required");
      setError(err instanceof Error ? err.message : "Could not delete the account.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <section className="account-danger">
      <h2>Delete account</h2>
      <p>This permanently removes your profile, library, reviews, and taste settings. This cannot be undone.</p>
      <form onSubmit={submit}>
        {passwordless ? <p className="muted">You sign in with Google, so there’s no password to confirm. If it’s been more than 10 minutes since you signed in, you’ll be asked to sign in with Google again first.</p> : <>
        <label htmlFor="delete-account-password">Current password</label>
        <input
          id="delete-account-password"
          type="password"
          value={password}
          onChange={event => setPassword(event.target.value)}
          required
          autoComplete="current-password"
          disabled={busy}
        /></>}
        <label htmlFor="delete-account-confirmation">Type DELETE to confirm</label>
        <input
          id="delete-account-confirmation"
          value={confirmation}
          onChange={event => setConfirmation(event.target.value)}
          required
          pattern="DELETE"
          disabled={busy}
        />
        {error && <p className="form-error" role="alert">{error}</p>}
        {needsReauth && <button type="button" className="secondary" onClick={() => { void signInWithGoogle(); }}>Sign in with Google again</button>}
        <button className="danger" type="submit" disabled={confirmation !== "DELETE" || (!passwordless && !password)} aria-disabled={busy}>
          {busy ? "Deleting account…" : "Permanently delete account"}
        </button>
      </form>
    </section>
  );
}

export default function Account({ session, recovery, callbackError, onClearCallbackError, onRecoveryComplete, onDeleted,
  onSignedIn, embedded = false }: {
  session: Session | null; recovery: boolean; callbackError: string | null;
  onClearCallbackError: () => void; onRecoveryComplete: () => void; onDeleted: () => void;
  onSignedIn?: () => void;
  embedded?: boolean;
}) {
  const [formMode, setMode] = useState<Mode>("signin");
  const mode = recovery ? "recovery" : formMode;
  const submitButton = useRef<HTMLButtonElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (!supabase) return <p>Account access is not configured. Set the public Supabase URL and publishable key for the frontend.</p>;
  const client = supabase;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    if (document.activeElement instanceof HTMLInputElement && event.currentTarget.contains(document.activeElement)) submitButton.current?.focus();
    setError(""); setMessage(""); onClearCallbackError(); setBusy(true);
    try {
      if (mode === "signin") {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        if (mounted.current) setMessage("Signed in.");
        onSignedIn?.();
      } else if (mode === "signup") {
        const { error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/" } });
        if (error) throw error;
        if (mounted.current) setMessage("If registration is available for this address, check your email for a confirmation link.");
      } else if (mode === "reset") {
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + "/" });
        if (error) throw error;
        if (mounted.current) setMessage("If the account exists, check your email for a password reset link.");
      } else {
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        if (!mounted.current) return;
        setMessage("Password updated."); setMode("signin"); onRecoveryComplete();
      }
      if (mounted.current) setPassword("");
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Account request failed."); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }

  async function cancelRecovery() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await client.auth.signOut({ scope: "local" });
      if (result.error) throw result.error;
    } catch {
      if (mounted.current) setError("Couldn’t sign out. Please try again.");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function resend() {
    if (pending.current || !email) return;
    pending.current = true;
    setBusy(true); setError(""); setMessage(""); onClearCallbackError();
    try {
      const { error } = await client.auth.resend({ type: "signup", email, options: { emailRedirectTo: window.location.origin + "/" } });
      if (error) throw error;
      if (mounted.current) setMessage("If confirmation is pending, check your email for a new link.");
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not resend confirmation."); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }

  const googleOnly = usesOnlyExternalSignIn(session?.user);

  async function continueWithGoogle() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(""); setMessage(""); onClearCallbackError();
    try {
      const { error } = await signInWithGoogle();
      if (error) throw error;
      // On success the browser leaves for Google, so the button stays busy.
    } catch (err) {
      pending.current = false;
      if (mounted.current) { setBusy(false); setError(err instanceof Error ? err.message : "Could not start Google sign-in."); }
    }
  }

  if (session && !recovery) return <section className="account-page">
    {!embedded && <div className="page-heading"><h1>Account settings</h1></div>}
    {callbackError && <p className="form-error" role="alert">{callbackError}</p>}
    <section className="account-preferences">
      <h3>Sign-in details</h3>
      <p className="muted">{session.user.email}</p>
      <ChangeCredential key={`${session.user.id}:email`} field="email" />
      <ChangeCredential key={`${session.user.id}:password`} field="password" />
    </section>
    {embedded ? <details className="profile-danger-zone"><summary>Danger zone</summary>
      <DeleteAccount key={session.user.id} token={session.access_token} onDeleted={onDeleted} passwordless={googleOnly} />
    </details> : <DeleteAccount key={session.user.id} token={session.access_token} onDeleted={onDeleted} passwordless={googleOnly} />}
  </section>;

  return <div className="account-access">
    <AccountArtwork />
    <section className="account-page account-auth">
      <div className="account-auth-brand"><BrandWordmark large /></div>
      <span className="eyebrow">Your next watch starts here</span><h1>{mode === "signup" ? "Create account" : mode === "reset" ? "Reset password" : mode === "recovery" ? "Choose a new password" : "Welcome back"}</h1><p className="muted">{mode === "signup" ? "Save your favorites and share what’s worth watching." : mode === "signin" ? "Sign in to your library, reviews, and picks." : "Let’s get you back into your account."}</p>
      <form className="composer account-form" onSubmit={submit}>
        {mode !== "recovery" && <><label htmlFor="account-email">Email</label><input id="account-email" type="email" value={email} onChange={e => setEmail(e.target.value)} required disabled={busy} autoComplete="email" /></>}
        {mode !== "reset" && <><label htmlFor="account-password">Password</label><input id="account-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required disabled={busy} minLength={mode === "signin" ? 1 : 8} autoComplete={mode === "signin" ? "current-password" : "new-password"} /></>}
        {(error || callbackError) && <p className="form-error" role="alert">{error || callbackError}</p>}{message && <p role="status">{message}</p>}
        <button ref={submitButton} className="primary" aria-disabled={busy} type="submit">{mode === "signup" ? "Create account" : mode === "reset" ? "Send reset link" : mode === "recovery" ? "Update password" : "Sign in"}</button>
      </form>
      {googleSignInEnabled && (mode === "signin" || mode === "signup") && <div className="account-oauth">
        <span className="account-oauth-divider" aria-hidden="true">or</span>
        <button type="button" className="secondary account-google" aria-disabled={busy} onClick={continueWithGoogle}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
          Continue with Google
        </button>
      </div>}
      {mode === "recovery" && <button type="button" className="secondary" disabled={busy}
        onClick={() => void cancelRecovery()}>Cancel and sign out</button>}
      {mode !== "recovery" && <div className="account-actions">
        <button className="secondary" disabled={busy} onClick={() => { setMode(mode === "signup" ? "signin" : "signup"); setError(""); setMessage(""); }}>{mode === "signup" ? "Sign in" : "Create account"}</button>
        <button className="secondary" disabled={busy} onClick={() => { setMode(mode === "reset" ? "signin" : "reset"); setError(""); setMessage(""); }}>{mode === "reset" ? "Back to sign in" : "Forgot password?"}</button>
        <button className="secondary" disabled={!email} aria-disabled={busy} onClick={resend}>Resend confirmation</button>
      </div>}
    </section>
  </div>;
}
