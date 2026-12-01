import { useState, useEffect } from "react";

const query = (breakpoint: number) => `(max-width: ${breakpoint - 1}px)`;

export function useIsMobile(breakpoint = 768) {
  // Read the media query on the first render, not in an effect: the app is
  // client-only (no SSR to mismatch), and a component mounted mid-session
  // (the story panels) would otherwise render its desktop layout for a frame.
  const [isMobile, setIsMobile] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia(query(breakpoint)).matches,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia(query(breakpoint));
    setIsMobile(mediaQuery.matches);

    const handler = (event: MediaQueryListEvent) => setIsMobile(event.matches);
    mediaQuery.addEventListener("change", handler);

    return () => mediaQuery.removeEventListener("change", handler);
  }, [breakpoint]);

  return isMobile;
}
