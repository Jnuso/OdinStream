import type { ComponentProps } from "react";
import { navigateRoute } from "../data/navigation";
import { routeToHash, type Route } from "../data/routes";

export default function RouteLink({ to, onClick, ...props }: Omit<ComponentProps<"a">, "href"> & { to: Route }) {
  return <a {...props} href={routeToHash(to)} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey ||
      event.shiftKey || props.download || (props.target && props.target !== "_self")) return;
    event.preventDefault();
    navigateRoute(to);
  }} />;
}
