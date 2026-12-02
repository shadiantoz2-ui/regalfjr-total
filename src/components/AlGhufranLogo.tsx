import { cn } from "@/lib/utils";

export const MOSQUE_LOGO_SRC = "/assets/aistudio/5801172255122330517_119_d912811f.jpg";

export function AlGhufranLogo({
  compact = false,
  size,
  className,
}: {
  compact?: boolean;
  size?: "lg" | "md" | "sm";
  className?: string;
}) {
  const resolvedSize = size ?? (compact ? "md" : "lg");

  const frameRadius =
    resolvedSize === "sm"
      ? "rounded-xl"
      : resolvedSize === "md"
        ? "rounded-[1.25rem]"
        : "rounded-[1.75rem]";

  const innerRadius =
    resolvedSize === "sm"
      ? "rounded-[10.5px]"
      : resolvedSize === "md"
        ? "rounded-[18.5px]"
        : "rounded-[26.5px]";

  const dimensions =
    resolvedSize === "sm"
      ? "w-9 aspect-[4/5]"
      : resolvedSize === "md"
        ? "w-[4.75rem] aspect-[4/5]"
        : "w-28 md:w-36 aspect-[4/5]";

  return (
    <div
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none",
        dimensions,
        className,
      )}
    >
      {resolvedSize !== "sm" && (
        <div
          aria-hidden
          className="pointer-events-none absolute -inset-3 rounded-[2.25rem] bg-[radial-gradient(circle,color-mix(in_oklab,var(--primary)_26%,transparent)_0%,transparent_72%)] blur-md"
        />
      )}
      <div
        className={cn(
          "relative size-full bg-gradient-to-b from-primary/70 via-primary/25 to-primary/55 p-[1.5px] shadow-[0_14px_34px_-10px_rgba(0,0,0,0.82),0_0_26px_-8px_color-mix(in_oklab,var(--primary)_32%,transparent)]",
          frameRadius,
        )}
      >
        <div className={cn("relative size-full overflow-hidden bg-[#000a64] p-[6%]", innerRadius)}>
          <img
            src={MOSQUE_LOGO_SRC}
            alt="شعار جامع سعد بن الربيع"
            referrerPolicy="no-referrer"
            draggable={false}
            className="relative size-full object-contain drop-shadow-[0_2px_10px_rgba(0,0,0,0.35)]"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 shadow-[inset_0_0_18px_rgba(2,7,32,0.55)] ring-1 ring-inset ring-white/10"
          />
        </div>
      </div>
    </div>
  );
}
