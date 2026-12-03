import largeSymbol from "../assets/wordmark-large-symbol.svg";
import smallSymbol from "../assets/wordmark-small-symbol.svg";
import "./BrandWordmark.css";

export default function BrandWordmark({ large = false }: { large?: boolean }) {
  const size = large ? 52 : 20;
  return (
    <span className={large ? "brand-wordmark brand-wordmark-large" : "brand-wordmark"} role="img" aria-label="OdinStream">
      <img src={large ? largeSymbol : smallSymbol} alt="" width={size} height={size} />
      <span aria-hidden="true">dinStream</span>
    </span>
  );
}
