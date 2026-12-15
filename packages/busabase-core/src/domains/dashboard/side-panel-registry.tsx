import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ReactNode } from "react";

/**
 * Per-platform (web) side-panel tab renderer registry. Each domain registers
 * its side-panel content via `registerSidePanelTab(type, Component)`, and
 * `SidePanel` (components/side-panel.tsx) looks the component up by tab type
 * instead of hardcoding a branch — mirrors `node-detail-registry.tsx`.
 */

export interface SidePanelTabProps {
  orpc: BusabaseQueryUtils;
  payload: unknown;
}

export type SidePanelTabRenderer = (props: SidePanelTabProps) => ReactNode;

// Next dev can reload this module without re-evaluating the modules that
// registered renderers. Retain the registry across those reloads so open tabs
// do not lose their content after a route compiles or hot reloads.
const registryGlobal = globalThis as typeof globalThis & {
  __busabaseSidePanelRenderers?: Map<string, SidePanelTabRenderer>;
};
const renderers = registryGlobal.__busabaseSidePanelRenderers ?? new Map();
registryGlobal.__busabaseSidePanelRenderers = renderers;

export const registerSidePanelTab = (type: string, renderer: SidePanelTabRenderer): void => {
  renderers.set(type, renderer);
};

export const getSidePanelTab = (type: string): SidePanelTabRenderer | undefined =>
  renderers.get(type);
