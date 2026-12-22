import { useEffect, useState } from "react";

/* Prefer the media queries already in ui.css. These hooks are for the few places
   where a small screen needs different markup, not just a different size. */
export const BP = { mobile: 768, tablet: 1024 };

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (e) => setMatches(e.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/** Phones and small tablets in portrait. */
export const useIsMobile = () => useMediaQuery(`(max-width: ${BP.mobile - 1}px)`);
/** Anything narrower than a laptop — where the sidebar becomes a drawer. */
export const useIsTablet = () => useMediaQuery(`(max-width: ${BP.tablet - 1}px)`);
