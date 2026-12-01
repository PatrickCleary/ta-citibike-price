import type { ReactNode } from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";

// First-load splash over a dimmed map: the pitch, plus two ways in — the
// search bar (passed in, so it's the same one the intro card uses) or picking
// straight from the map, which just dismisses this.
export default function IntroOverlay({
  search,
  onDismiss,
}: {
  search: ReactNode;
  onDismiss: () => void;
}) {
  return (
    <motion.div
      // Above the story's panels and overlays (z-10, portalled later in body,
      // so they'd win a tie) when it's reopened mid-story from the corner dot.
      // A column: the card centres itself in the free space (my-auto, which
      // unlike justify-center never clips the top when the card overflows) and
      // the links follow it in the flow.
      className="fixed inset-0 z-30 flex flex-col items-center overflow-y-auto bg-white/75 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
    >
      {/* Same spot as the orange dot that reopens this, so it toggles in place. */}
      <button
        aria-label="Close"
        className="fixed left-4 top-4 flex size-[42px] cursor-pointer items-center justify-center rounded-full bg-white text-gray-700 shadow-lg hover:bg-gray-50 hover:text-gray-900"
        onClick={onDismiss}
      >
        <X size={20} />
      </button>
      <div className="my-auto flex w-full max-w-xl flex-col gap-5 text-gray-800">
        <img
          src="/ta_logo_RGB_REFRESH_transparent.webp"
          alt="Transportation Alternatives"
          className="h-10 w-auto self-start md:h-12"
        />
        <h1 className="text-3xl font-semibold text-gray-900 md:text-4xl">
          What does the $3.65 Citi Bike cap mean for you?
        </h1>
        <p className="text-base leading-relaxed md:text-lg">
          Today, $3.65 buys a Citi Bike member just{" "}
          <strong>13 minutes</strong> on an e-bike. Starting January 19, 2027,
          member e-bike fares are capped at $3.65 for rides of up to{" "}
          <strong>45 minutes</strong>.
        </p>
        <p className="text-base leading-relaxed md:text-lg">
          Choose a Citi Bike station to see how far $3.65 gets you today, and
          how far it will get you once the cap starts.
        </p>
        <div className="flex flex-col gap-3">
          {search}
          <button
            className="cursor-pointer self-center text-sm text-ta-orange underline underline-offset-2 hover:opacity-80"
            onClick={onDismiss}
          >
            Or find one on the map
          </button>
        </div>
      </div>
      {/* Bottom of the column, in the flow rather than position: fixed — iOS
          shoves fixed-bottom elements up over the card when the keyboard
          opens for the search bar. */}
      <nav className="flex shrink-0 gap-5 whitespace-nowrap pt-6 text-sm text-gray-600 [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:text-gray-900">
        <a href="/info">Info</a>
        <a
          href="https://github.com/TransportationAlternatives/projects.transalt.org/tree/main/citibike-price"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub
        </a>
      </nav>
    </motion.div>
  );
}
