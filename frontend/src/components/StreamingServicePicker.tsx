import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { api } from "../data/api";
import { createPageCache } from "../data/pageCache";
import { preferenceOptions } from "../data/preferencesCache";
import Modal from "./Modal";
import "./StreamingServicePicker.css";

const servicesPath = "/api/catalog/streaming-services";
const popularCache = createPageCache(async () => {
  const { items } = await api<{ items: string[] }>(`${servicesPath}/popular`);
  return items;
});
const directoryCache = createPageCache(async () => {
  const { items } = await api<{ items: string[] }>(`${servicesPath}?view=directory`);
  return items;
});

const serviceLabels: Record<string, string> = {
  "Amazon Prime Video": "Prime Video",
  "Apple TV+": "Apple TV",
  Max: "HBO Max",
  "Paramount Plus Essential": "Paramount+ Essential",
  "Paramount Plus Premium": "Paramount+ Premium",
  "Peacock Premium": "Peacock",
  Starz: "STARZ",
  "Discovery +": "discovery+",
  "MGM Plus": "MGM+",
};
const equivalentServices: Record<string, string> = {
  "Amazon Prime Video with Ads": "Amazon Prime Video",
  "Peacock Premium Plus": "Peacock Premium",
};

function serviceName(name: string) {
  return equivalentServices[name] ?? name;
}

function searchKey(value: string) {
  return value.toLowerCase().replaceAll("+", "plus").replace(/[^\p{L}\p{N}]/gu, "");
}

type Selections = { selected: string[]; onChange: (names: string[]) => void };

function ServiceOptions({ items, selected, onChange }: Selections & { items: string[] }) {
  return <div className="service-picker-options">
    {[...new Set(items.map(serviceName))].map(name => {
      return <label className="service-picker-option" key={name}>
        <input type="checkbox" checked={selected.some(item => serviceName(item) === name)}
          onChange={event => onChange(event.target.checked
            ? [...selected, name] : selected.filter(item => serviceName(item) !== name))} />
        <span>{serviceLabels[name] ?? name}</span>
      </label>;
    })}
  </div>;
}

function SearchField({ query, onChange, inputRef }: {
  query: string; onChange: (value: string) => void; inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  function preventSubmit(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
  }
  return <div className="setup-field service-picker-search">
    <label htmlFor={id}>Search streaming services</label>
    <input ref={inputRef} id={id} type="search" value={query} onChange={event => onChange(event.target.value)}
      onKeyDown={preventSubmit} autoComplete="off" maxLength={100} placeholder="Enter a service name" />
  </div>;
}

function ServiceCatalog({ onClose, ...choices }: Selections & { onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState(directoryCache.peekFresh);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    directoryCache.load().then(
      data => { if (active) setItems(data); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [attempt]);

  const keyword = searchKey(query);
  const visible = [...new Set([...(items ?? []), ...choices.selected].map(serviceName))]
    .filter(name => searchKey(name).includes(keyword) || searchKey(serviceLabels[name] ?? name).includes(keyword))
    .sort((a, b) => (serviceLabels[a] ?? a).localeCompare(serviceLabels[b] ?? b, "en"));

  return createPortal(
    <Modal label="Streaming service catalog" onClose={onClose} className="service-catalog-screen" initialFocus={heading}>
      <div className="service-catalog-content">
        <header className="page-heading">
          <button type="button" className="secondary service-catalog-back" onClick={onClose}>
            <span aria-hidden="true">← </span>Back to services
          </button>
          <h1 ref={heading} tabIndex={-1}>Streaming service catalog</h1>
          <p>Choose the U.S. services you use.</p>
        </header>
        <SearchField inputRef={searchField} query={query} onChange={setQuery} />
        {failed ? <div className="service-picker-status">
          <p role="alert">The streaming service catalog couldn’t load.</p>
          <button type="button" className="secondary" onClick={() => {
            searchField.current?.focus();
            setFailed(false);
            setAttempt(value => value + 1);
          }}>Retry catalog</button>
        </div> : !items && <p className="service-picker-status muted" role="status">Loading streaming services…</p>}
        {items && !visible.length && <p className="service-picker-status muted" role="status">No matching services.</p>}
        <ServiceOptions items={visible} {...choices} />
      </div>
    </Modal>,
    document.body,
  );
}

export default function StreamingServicePicker(choices: Selections) {
  const searchField = useRef<HTMLInputElement>(null);
  const [popular, setPopular] = useState(() => popularCache.peek() ?? preferenceOptions.streaming_services);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; items?: string[] }>();
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const search = query.trim();
  const searching = searchKey(search).length >= 2;
  const currentResult = result?.query === search ? result : undefined;

  useEffect(() => {
    let active = true;
    popularCache.load().then(data => { if (active && data.length) setPopular(data); }).catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!searching || catalogOpen) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: search });
      api<{ items: string[] }>(`${servicesPath}/search?${params}`, undefined, { signal: controller.signal })
        .then(({ items }) => { if (!controller.signal.aborted) setResult({ query: search, items }); })
        .catch(() => { if (!controller.signal.aborted) setResult({ query: search }); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [catalogOpen, search, searching, searchAttempt]);

  const extraSelected = choices.selected.filter(name => !popular.includes(serviceName(name)));
  return <div className="service-picker">
    <SearchField inputRef={searchField} query={query} onChange={value => {
      if (value.trim() !== search) setResult(undefined);
      setQuery(value);
    }} />
    {search ? <div className="service-picker-results">
      {!searching ? <p className="muted" role="status">Enter at least two characters to search.</p>
        : !currentResult ? <p className="muted" role="status">Searching streaming services…</p>
          : !currentResult.items ? <>
            <p role="alert">Streaming service search couldn’t load.</p>
            <button type="button" className="secondary" onClick={() => {
              searchField.current?.focus();
              setResult(undefined);
              setSearchAttempt(value => value + 1);
            }}>Retry search</button>
          </> : currentResult.items.length
            ? <ServiceOptions items={currentResult.items} {...choices} />
            : <p className="muted" role="status">No matching services.</p>}
    </div> : <>
      <div role="group" aria-label="Popular services">
        <p className="service-picker-label">Popular services</p>
        <ServiceOptions items={popular} {...choices} />
      </div>
      {extraSelected.length > 0 && <div role="group" aria-label="Other selected services">
        <p className="service-picker-label">Other selected services</p>
        <ServiceOptions items={extraSelected} {...choices} />
      </div>}
    </>}
    <button type="button" className="secondary service-picker-open" aria-haspopup="dialog"
      onClick={() => setCatalogOpen(true)}>View full catalog</button>
    {catalogOpen && <ServiceCatalog {...choices} onClose={() => setCatalogOpen(false)} />}
  </div>;
}
