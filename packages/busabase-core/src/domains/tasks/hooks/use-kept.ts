"use client";

import { useState } from "react";

/** What was there last, for as long as something that shows it is still closing. */
export function useKept<T>(value: T | null | undefined): T | null {
  const [kept, setKept] = useState<T | null>(value ?? null);
  if (value === null || value === undefined) return kept;
  if (value !== kept) setKept(value);
  return value;
}
