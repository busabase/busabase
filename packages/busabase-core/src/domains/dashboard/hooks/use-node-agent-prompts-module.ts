"use client";

import { useEffect, useState } from "react";

/**
 * The Agent prompt catalogue (`helpers/node-agent-prompts.ts`) is every scenario in every
 * locale, ~200 KB of source. Imported statically it rode in the chunk every workspace page
 * downloads, though it is only read when a prompts dialog, the Skill prompts tab or the
 * New-item modal's agent tab is open. Loaded once on first use and shared after that.
 */
type NodeAgentPromptsModule = typeof import("../helpers/node-agent-prompts");

let modulePromise: Promise<NodeAgentPromptsModule> | null = null;
let loadedModule: NodeAgentPromptsModule | null = null;

export const loadNodeAgentPromptsModule = (): Promise<NodeAgentPromptsModule> => {
  if (!modulePromise) {
    modulePromise = import("../helpers/node-agent-prompts").then((mod) => {
      loadedModule = mod;
      return mod;
    });
    // A failed download must not stick: the next open tries again.
    modulePromise.catch(() => {
      modulePromise = null;
    });
  }
  return modulePromise;
};

/** The catalogue once loaded, `null` until then. Does nothing while `active` is false. */
export const useNodeAgentPromptsModule = (active = true): NodeAgentPromptsModule | null => {
  const [mod, setMod] = useState<NodeAgentPromptsModule | null>(loadedModule);
  useEffect(() => {
    if (!active || mod) return;
    let cancelled = false;
    loadNodeAgentPromptsModule().then(
      (loaded) => {
        if (!cancelled) setMod(loaded);
      },
      () => {
        // Leave the prompts empty; reopening retries the download.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [active, mod]);
  return mod;
};
