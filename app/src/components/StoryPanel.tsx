import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  animate,
  motion,
  useDragControls,
  useMotionValue,
  type PanInfo,
} from "motion/react";
import { ChevronDown } from "lucide-react";
import { useApp, useHighlight } from "../lib/store";
import { useMapStore } from "../lib/mapStore";
import { useWalkshed } from "../lib/queries";
import { walkshedBounds } from "../lib/walksheds";
import { useIsMobile } from "../lib/useIsMobile";
import type { Landmark } from "../data/landmarks";

// The story's narration beside the map rather than over it: a card in the left
// column on desktop, a drawer up from the bottom on a phone. Used after each
// draw-out (ReflectPanel, FinalPanel).
//
// On desktop the camera re-frames the given walkshed tier(s) and every place
// the copy names, padded clear of the card, and the card slides into the room
// that clears. On a phone the camera stays put: the drawer slides up over the
// map, and can be swiped (or its chevron tapped) down to a peek of its first
// block — the map key — to see what's underneath. Either way the named places
// are picked out on the map (useHighlight → Landmarks) so the words and the
// picture land together.
//
// The column's direct children rise in one after another; give each a motion
// element using LINE (StoryOverlay).

// Desktop card: clear of the logo button on the left.
const CARD_LEFT = 64;
const CARD_W = 420;
const FIT_MS = 1200;
// The panel follows the camera in rather than racing it.
const ENTER_DELAY_S = 0.5;
// Must match useIsMobile's default breakpoint.
const MOBILE_QUERY = "(max-width: 767px)";

export default function StoryPanel({
  tier,
  reachable,
  unreachable = [],
  tone,
  children,
}: {
  /** The walkshed tier to frame (with the named places). */
  tier: 13 | 45;
  /** Places the copy names as reachable / out of reach. */
  reachable: Landmark[];
  unreachable?: Landmark[];
  /** Which draw-out's colour the reachable places are ringed in. */
  tone: "near" | "far";
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const selected = useApp((s) => s.selected);
  const shed = useWalkshed(selected?.id ?? null).data;
  // A stable key for the named places, so effects re-run on what's named, not
  // on every new array.
  const key = [...reachable, "|", ...unreachable]
    .map((l) => (typeof l === "string" ? l : l.id))
    .join(",");

  // Pick the named places out on the map while the panel is up.
  useEffect(() => {
    const { setHighlight } = useHighlight.getState();
    setHighlight(
      reachable.map((l) => l.id),
      unreachable.map((l) => l.id),
      tone,
    );
    return () => setHighlight([], []);
  }, [key, tone]);

  // Desktop: frame the shed and every named place, clear of the card. A phone
  // leaves the camera where the draw-out left it — the drawer goes over the
  // map instead of the map making room for it. (Asks the media query itself
  // so a resize mid-panel can't fire a stray fit.)
  useEffect(() => {
    if (window.matchMedia(MOBILE_QUERY).matches) return;
    const map = useMapStore.getState().map;
    if (!map || !shed) return;
    const box = walkshedBounds(shed, [tier]);
    if (!box) return;
    let [[w, s], [e, n]] = box;
    for (const l of [...reachable, ...unreachable]) {
      w = Math.min(w, l.lon);
      e = Math.max(e, l.lon);
      s = Math.min(s, l.lat);
      n = Math.max(n, l.lat);
    }
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        // Labels run right from their point, so leave extra room on the right.
        padding: { top: 48, bottom: 72, left: CARD_LEFT + CARD_W + 48, right: 160 },
        duration: FIT_MS,
        maxZoom: 15,
      },
    );
  }, [shed, tier, key]);

  const content = (
    <motion.div
      className="flex flex-col gap-4"
      initial="hidden"
      animate="shown"
      variants={{
        shown: {
          transition: {
            staggerChildren: 0.12,
            delayChildren: ENTER_DELAY_S + 0.1,
          },
        },
      }}
    >
      {children}
    </motion.div>
  );

  const away = isMobile ? { y: 40, opacity: 0 } : { x: -24, opacity: 0 };
  return (
    <motion.div
      className={
        isMobile
          ? "pointer-events-none fixed inset-x-0 bottom-0 z-10"
          : "pointer-events-auto fixed top-4 z-10 max-h-[calc(100vh-2rem)] overflow-y-auto rounded-2xl bg-white/95 px-7 pt-5 pb-6 shadow-xl backdrop-blur"
      }
      style={isMobile ? undefined : { left: CARD_LEFT, width: CARD_W }}
      initial={away}
      animate={{
        x: 0,
        y: 0,
        opacity: 1,
        transition: {
          type: "spring",
          stiffness: 260,
          damping: 30,
          delay: ENTER_DELAY_S,
        },
      }}
      exit={{ ...away, transition: { duration: 0.2 } }}
    >
      {isMobile ? <Drawer>{content}</Drawer> : content}
    </motion.div>
  );
}

// Breathing room under the peeked block, so it doesn't sit on the screen edge.
const PEEK_PAD = 16;
const SNAP = { type: "spring", stiffness: 400, damping: 40 } as const;

// The phone's bottom sheet: open (its full height, up to a cap) or collapsed to
// the chevron bar plus the content's first block. Drag the chevron bar — or,
// collapsed, anywhere on the sheet — to swipe between the two; tap the chevron
// to toggle. The sheet slides with a translate, so the map underneath never
// moves or resizes.
function Drawer({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const y = useMotionValue(0);
  const drag = useDragControls();
  const sheetRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // How far down the sheet travels to collapse (its height less the peek).
  const [travel, setTravel] = useState(0);
  // A drag that started on the chevron shouldn't also count as a tap on it.
  const dragged = useRef(false);

  // Measure the travel, and again whenever the sheet or its content resizes
  // (the legend's toggles, a rotation). offsetTop/offsetHeight ignore the
  // transforms the stagger-in animates, so this is the settled layout.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    const bar = barRef.current;
    const scroll = scrollRef.current;
    if (!sheet || !bar || !scroll) return;
    const measure = () => {
      const first = scroll.firstElementChild?.firstElementChild as
        | HTMLElement
        | null
        | undefined;
      const peek =
        bar.offsetHeight +
        (first ? first.offsetTop + first.offsetHeight : 0) +
        PEEK_PAD;
      setTravel(Math.max(0, sheet.offsetHeight - peek));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(sheet);
    ro.observe(scroll.firstElementChild ?? scroll);
    return () => ro.disconnect();
  }, []);

  const snapTo = (next: boolean) => {
    setOpen(next);
    if (!next) scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    animate(y, next ? 0 : travel, SNAP);
  };

  // Keep a collapsed sheet's peek right when the travel changes under it.
  useEffect(() => {
    if (!open) animate(y, travel, SNAP);
  }, [travel]);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    // Project the release a little along its velocity so a flick carries.
    const projected = y.get() + info.velocity.y * 0.15;
    snapTo(projected < travel / 2);
    // The click (if any) follows pointerup in the same task; clear after it.
    setTimeout(() => (dragged.current = false));
  };

  return (
    <motion.div
      ref={sheetRef}
      className="pointer-events-auto flex max-h-[65vh] flex-col rounded-t-2xl bg-white/95 shadow-[0_-8px_30px_rgba(0,0,0,0.12)] backdrop-blur"
      style={{ y }}
      drag="y"
      dragControls={drag}
      // Collapsed, the whole sheet is a handle (nothing in it to scroll);
      // open, only the chevron bar is, so the copy scrolls normally.
      dragListener={!open}
      dragConstraints={{ top: 0, bottom: travel }}
      dragElastic={0.08}
      dragMomentum={false}
      onDragStart={() => (dragged.current = true)}
      onDragEnd={onDragEnd}
    >
      <button
        ref={barRef}
        type="button"
        aria-label={open ? "Shrink panel" : "Expand panel"}
        aria-expanded={open}
        className="flex h-9 w-full shrink-0 cursor-pointer touch-none items-center justify-center text-gray-400 hover:text-gray-600"
        // Collapsed, the sheet's own listener already has this.
        onPointerDown={(e) => open && drag.start(e)}
        onClick={() => {
          if (dragged.current) return;
          snapTo(!open);
        }}
      >
        <motion.span
          animate={{ rotate: open ? 0 : 180 }}
          transition={{ duration: 0.2 }}
          className="flex"
        >
          <ChevronDown size={24} strokeWidth={2.25} />
        </motion.span>
      </button>
      <div
        ref={scrollRef}
        className={`relative min-h-0 px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] ${
          open ? "overflow-y-auto" : "overflow-hidden"
        }`}
      >
        {children}
      </div>
    </motion.div>
  );
}

// The panel's primary action, as a button or (with href) a link out.
export const PANEL_PRIMARY =
  "mt-1 inline-flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-blue-600 pr-6 pl-5 text-base font-semibold text-white shadow-lg transition-[background-color,scale] duration-150 hover:scale-[1.03] hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 active:scale-95 md:w-auto md:self-start";
