import { createContext, useContext } from "react";

type ServicesFilter = { enabled: boolean; setEnabled: (enabled: boolean) => void; ready: boolean };
export const ServicesFilterContext = createContext<ServicesFilter | null>(null);

export function useServicesFilter() {
  return useContext(ServicesFilterContext);
}
