"use client";

import { useEffect, useState } from "react";

const MOST_MS = 1000;

/**
 * True while something should not appear yet, because what is still being read above
 * it would push it down. For a second at most, and only once: what somebody has in
 * front of them is never taken away again.
 */
export function useStandBack(isReadingAbove: boolean): boolean {
  const [isOver, setIsOver] = useState(!isReadingAbove);
  useEffect(() => {
    if (isOver) return;
    if (!isReadingAbove) {
      setIsOver(true);
      return;
    }
    const timer = setTimeout(() => setIsOver(true), MOST_MS);
    return () => clearTimeout(timer);
  }, [isOver, isReadingAbove]);
  return isReadingAbove && !isOver;
}
