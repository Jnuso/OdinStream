import { useEffect, useRef, type ComponentProps } from "react";
import { prefetchPerson, prefetchTitle } from "../data/catalogCache";
import { navigateRoute } from "../data/navigation";
import { prefetchScreen } from "../data/routeModules";
import { routeToHash, type Route } from "../data/routes";

export default function RouteLink({ to, onClick, onFocus, onBlur, onPointerEnter, onPointerLeave, ...props }:
  Omit<ComponentProps<"a">, "href"> & { to: Route }) {
  const hash = routeToHash(to);
  const pending = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => {
    pending.current?.();
    pending.current = undefined;
  }, [hash]);
  function cancelPrefetch() {
    pending.current?.();
    pending.current = undefined;
  }
  function prefetch() {
    if (pending.current || hash === window.location.hash || props.download ||
      (props.target && props.target !== "_self") || props["aria-disabled"] === true || props["aria-disabled"] === "true") return;
    const cancelData = to.name === "title" ? prefetchTitle(to.mediaType, to.id, 100)
      : to.name === "cast-crew" ? prefetchPerson(to.id, to.role, 100) : undefined;
    const cancelScreen = props["aria-haspopup"] === "dialog" ? undefined : prefetchScreen(to);
    if (cancelData || cancelScreen) pending.current = () => { cancelData?.(); cancelScreen?.(); };
  }
  return <a {...props} href={hash} onFocus={event => {
    onFocus?.(event);
    if (!event.defaultPrevented) prefetch();
  }} onBlur={event => {
    onBlur?.(event);
    if (!event.currentTarget.matches(":hover")) cancelPrefetch();
  }} onPointerEnter={event => {
    onPointerEnter?.(event);
    if (!event.defaultPrevented && event.pointerType !== "touch") prefetch();
  }} onPointerLeave={event => {
    onPointerLeave?.(event);
    if (document.activeElement !== event.currentTarget) cancelPrefetch();
  }} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey ||
      event.shiftKey || props.download || (props.target && props.target !== "_self")) return;
    event.preventDefault();
    navigateRoute(to);
  }} />;
}
