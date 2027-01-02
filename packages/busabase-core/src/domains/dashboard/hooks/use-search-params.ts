"use client";

import { useLocation, useSearch } from "wouter";

/**
 * How a list is narrowed stands in the address: it can be sent to somebody, and is
 * there again after a reload. `openlib/ui/dashboard/list-search` names these
 * parameters, so that no link carries them to another page.
 */
export function useSearchParams() {
  const search = useSearch();
  const [location, navigate] = useLocation();
  return {
    params: new URLSearchParams(search),
    /** Null takes one out. */
    setParams: (changes: Record<string, string | null>) => {
      const params = new URLSearchParams(search);
      for (const [key, value] of Object.entries(changes)) {
        if (value) params.set(key, value);
        else params.delete(key);
      }
      navigate(`${location.split("?")[0]}${params.size > 0 ? `?${params}` : ""}`, {
        replace: true,
      });
    },
  };
}
