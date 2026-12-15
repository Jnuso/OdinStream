import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export default function PosterRow({ count, label, children }: { count: number; label: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const rowId = useId();
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const track = row.current;
    if (!track) return;

    const updateControls = () => {
      setCanScrollLeft(track.scrollLeft > 1);
      setCanScrollRight(track.scrollWidth - track.clientWidth - track.scrollLeft > 1);
    };

    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(updateControls);
    observer?.observe(track);
    track.addEventListener("scroll", updateControls, { passive: true });
    updateControls();

    return () => {
      observer?.disconnect();
      track.removeEventListener("scroll", updateControls);
    };
  }, [count]);

  function scroll(direction: -1 | 1) {
    const track = row.current;
    if (!track || !(direction === -1 ? canScrollLeft : canScrollRight)) return;
    track.scrollBy({ left: direction * track.clientWidth * 0.85 });
  }

  return <div className="poster-row">
    {(canScrollLeft || canScrollRight) && <>
      <button type="button" className="poster-scroll poster-scroll-left" aria-label={`Scroll ${label} left`}
        aria-controls={rowId} aria-disabled={!canScrollLeft} tabIndex={canScrollLeft ? 0 : -1} onClick={() => scroll(-1)} />
      <button type="button" className="poster-scroll poster-scroll-right" aria-label={`Scroll ${label} right`}
        aria-controls={rowId} aria-disabled={!canScrollRight} tabIndex={canScrollRight ? 0 : -1} onClick={() => scroll(1)} />
    </>}
    <div ref={row} id={rowId} className="catalog-results recommendation-grid">
      {children}
    </div>
  </div>;
}
