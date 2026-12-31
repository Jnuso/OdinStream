import { useId, useState } from "react";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
};

/** Each half star is one point. Keep the text value intact for decimal edits. */
export default function RatingField({ label, value, onChange, required = false, disabled }: Props) {
  const group = useId();
  const [hover, setHover] = useState<number>();
  const points = hover ?? Math.min(10, Math.max(0, Number(value) || 0));
  return <div className="private-rating">
    <div className="rating-field-label">
      <label htmlFor={group}>{label}</label>
      {value && <button type="button" disabled={disabled} className="link-action"
        onClick={() => { setHover(undefined); onChange(""); }}>Clear</button>}
    </div>
    <div className="rating-controls">
      <div className="private-stars" role="radiogroup" aria-label={`${label} in stars`}
        onPointerLeave={() => setHover(undefined)} onKeyDown={() => setHover(undefined)}>
        {[0, 1, 2, 3, 4].map(i => {
          const partFilled = Math.min(1, Math.max(0, (points - i * 2) / 2));
          // Allow for the transparent inset and the thin tips of the star at both ends.
          const percent = partFilled === 0 || partFilled === 1 ? partFilled * 100 : 50 + (partFilled - .5) * 64;
          return <div className="private-star" key={i}>
            <span aria-hidden="true" className="star-shape">
              <span style={{ width: `${percent}%` }} />
            </span>
            {[1, 2].map(part => {
              const score = i * 2 + part;
              return <input key={score} type="radio" name={group} value={score}
                aria-label={`${score / 2} ${score === 2 ? "star" : "stars"} · ${score} out of 10`}
                disabled={disabled} checked={Number(value) === score}
                onPointerEnter={event => { if (event.pointerType === "mouse" && !disabled) setHover(score); }}
                onChange={() => { setHover(undefined); onChange(String(score)); }} />;
            })}
          </div>;
        })}
      </div>
      <div className="precise-score">
        <input id={group} type="number" min={1} max={10} step="0.1" inputMode="decimal"
          aria-describedby={`${group}-hint`} disabled={disabled} required={required} placeholder="—"
          value={value} onChange={event => onChange(event.target.value)} />
        <span aria-hidden="true">/ 10</span>
      </div>
    </div>
    <span className="sr-only" id={`${group}-hint`}>Enter a rating from 1 to 10 with up to one decimal place.</span>
  </div>;
}
