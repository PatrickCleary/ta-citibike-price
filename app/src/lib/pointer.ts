// What kind of pointer the user is driving the page with right now.
//
// A tap on a phone is followed by a synthetic `mousemove` (then mousedown /
// mouseup / click) for pages written against mouse events. MapLibre listens for
// that mousemove, so a tap looks like a hover — and if a hover handler changes
// the page (the dock's name bubble), iOS Safari treats the tap as "reveal the
// hover state" and swallows the click. The user then has to tap twice.
//
// Pointer events fire before those synthetic mouse events and carry the real
// input type, so remembering the last one tells a mouse hover from a tap.

let lastPointerType = "mouse";

if (typeof window !== "undefined") {
  const remember = (e: PointerEvent) => {
    lastPointerType = e.pointerType;
  };
  const opts = { capture: true, passive: true } as const;
  window.addEventListener("pointerdown", remember, opts);
  window.addEventListener("pointermove", remember, opts);
}

/** True when the most recent pointer input was a real mouse (or the default
 *  before any input) — i.e. hover effects make sense. */
export const pointerCanHover = () => lastPointerType === "mouse";
