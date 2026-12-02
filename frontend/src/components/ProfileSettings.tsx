import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../data/api";
import { profileSettingsSections, type ProfileSettingsSection } from "../data/navigation";
import { saveProfile, type Profile } from "../data/social";

const sectionNames: Record<ProfileSettingsSection, string> = {
  profile: "Profile",
  recommendations: "Recommendations",
  people: "People",
  data: "Data",
  account: "Account",
};

export type ProfileSettingsPanels = Record<Exclude<ProfileSettingsSection, "profile">, ReactNode>;

export function ProfileSettings({ panels, activePanel, onPanelChange, requests }: {
  panels: Record<ProfileSettingsSection, ReactNode>;
  activePanel?: ProfileSettingsSection;
  onPanelChange: (panel?: ProfileSettingsSection) => void;
  requests?: ReactNode;
}) {
  const activeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    activeButton.current?.focus();
  }, [activePanel]);

  return <section className="profile-settings" aria-label="Profile settings">
    {profileSettingsSections.map(panel => {
      const open = activePanel === panel;
      const id = `profile-settings-${panel}`;
      return <section className="profile-setting" key={panel}>
        <h2>
          <button ref={open ? activeButton : undefined} id={`${id}-trigger`} type="button"
            aria-expanded={open} aria-controls={id} onClick={() => onPanelChange(open ? undefined : panel)}>
            {sectionNames[panel]}{panel === "people" && requests}
            <span className="profile-chevron" aria-hidden="true" />
          </button>
        </h2>
        <div className="profile-setting-body" id={id} hidden={!open}>
          {open && panels[panel]}
        </div>
      </section>;
    })}
  </section>;
}

async function encodeProfilePicture(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error("Choose a JPEG, PNG, or WebP image up to 10 MB.");
  }
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("This image could not be opened.");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser could not resize the picture.");
    const side = Math.min(image.width, image.height);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, 192, 192);
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 192, 192);
    for (const quality of [0.85, 0.65, 0.45]) {
      const jpeg = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (jpeg && jpeg.length <= 60000) return jpeg;
    }
    throw new Error("The picture could not be resized. Choose another image.");
  } finally {
    image.close();
  }
}

export function ProfileEditor({ token, profile, onSaved, onPersisted }: {
  token: string;
  profile: Profile;
  onSaved: () => void;
  onPersisted?: () => void;
}) {
  const mounted = useRef(true);
  const pending = useRef(false);
  const [saved, setSaved] = useState(profile);
  const [displayName, setDisplayName] = useState(profile.display_name);
  const [handle, setHandle] = useState(profile.handle);
  const [bio, setBio] = useState(profile.bio);
  const [visibility, setVisibility] = useState(profile.visibility);
  const [pictureFile, setPictureFile] = useState<File | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pictureInput = useRef<HTMLInputElement>(null);
  const textChanged = displayName !== saved.display_name || handle !== saved.handle || bio !== saved.bio;
  const privacyChanged = visibility !== saved.visibility;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !(textChanged || privacyChanged || pictureFile)) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    let changed = false;
    try {
      const jpeg = pictureFile ? await encodeProfilePicture(pictureFile) : null;
      if (textChanged) {
        const updated = await saveProfile(token, { display_name: displayName, handle, bio });
        changed = true;
        if (mounted.current) {
          setSaved(previous => ({ ...previous, display_name: updated.display_name, handle: updated.handle, bio: updated.bio }));
          setDisplayName(updated.display_name);
          setHandle(updated.handle);
          setBio(updated.bio);
        }
      }
      if (jpeg) {
        await api("/api/me/profile/picture", token, { method: "PUT", body: JSON.stringify({ jpeg }) });
        changed = true;
        if (mounted.current) {
          setPictureFile(null);
          if (pictureInput.current) pictureInput.current.value = "";
        }
      }
      if (privacyChanged) {
        await api("/api/me/profile/visibility", token, { method: "PATCH", body: JSON.stringify({ visibility }) });
        changed = true;
        if (mounted.current) setSaved(previous => ({ ...previous, visibility }));
      }
      if (mounted.current) setMessage("Profile saved.");
    } catch (err) {
      if (!mounted.current) return;
      const detail = err instanceof Error ? err.message : "Could not save your profile.";
      setError(changed ? `Some changes were saved. ${detail} Try saving again to finish.` : detail);
    } finally {
      pending.current = false;
      if (changed) onPersisted?.();
      if (mounted.current) {
        setSaving(false);
        if (changed) onSaved();
      }
    }
  }

  return <form className="profile-editor account-form" onSubmit={submit}>
    <fieldset disabled={saving} onChange={() => { setError(""); setMessage(""); }}>
      <div className="profile-field">
        <label htmlFor="profile-picture">Profile picture</label>
        <input ref={pictureInput} id="profile-picture" type="file" accept="image/jpeg,image/png,image/webp"
          aria-describedby="profile-picture-hint" onChange={event => setPictureFile(event.target.files?.[0] ?? null)} />
        <p id="profile-picture-hint" className="muted small">JPEG, PNG, or WebP up to 10 MB.</p>
      </div>
      <div className="profile-field">
        <label htmlFor="profile-name">Display name</label>
        <input id="profile-name" value={displayName} maxLength={60} required onChange={event => setDisplayName(event.target.value)} />
      </div>
      <div className="profile-field">
        <label htmlFor="profile-handle">Handle</label>
        <input id="profile-handle" value={handle} maxLength={30} required pattern="[A-Za-z0-9_.]{3,30}"
          title="3–30 letters, numbers, dots or underscores" onChange={event => setHandle(event.target.value)} />
      </div>
      <div className="profile-field">
        <label htmlFor="profile-bio">Bio</label>
        <textarea id="profile-bio" value={bio} maxLength={280} rows={3} onChange={event => setBio(event.target.value)} />
        <span className="character-count">{bio.length}/280</span>
      </div>
      <div className="profile-field">
        <label htmlFor="profile-visibility">Profile privacy</label>
        <select id="profile-visibility" value={visibility} aria-describedby="profile-visibility-hint"
          onChange={event => setVisibility(event.target.value === "public" ? "public" : "private")}>
          <option value="private">Private</option>
          <option value="public">Public</option>
        </select>
        <p id="profile-visibility-hint" className="muted small">{visibility === "public"
          ? "OdinStream members can see your bio and reviews. Switching to public approves pending follow requests."
          : "Only approved followers can see your bio and reviews."}</p>
      </div>
    </fieldset>
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <button className="primary" type="submit" disabled={!(textChanged || privacyChanged || pictureFile)} aria-disabled={saving}>
      {saving ? "Saving…" : "Save profile"}
    </button>
  </form>;
}
