"use client";

import { HoverCard, HoverCardContent, HoverCardTrigger } from "kui/hover-card";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type PointerEvent, type ReactNode, type SyntheticEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** What the row or cell around the name does with a press is not meant for the card. */
const keepInside = (event: SyntheticEvent) => event.stopPropagation();

export interface IdentityHoverProps {
  card: ReactNode;
  children: ReactNode;
  className?: string;
  /** The page of whoever it is. */
  href: string;
  /**
   * Inside something that is pressed for a reason of its own: a cell, a card, a
   * row. Pressing the name does that, and the card leads to the page.
   */
  within?: boolean;
  /** The name is a link right beside it already. */
  isRepeated?: boolean;
}

/**
 * The one way a name or a face opens a card. With a mouse or the keyboard the
 * card comes by itself and a press leads to the page. A finger cannot hover, so
 * there the first tap opens the card.
 */
export function IdentityHover({
  card,
  children,
  className,
  href,
  isRepeated = false,
  within = false,
}: IdentityHoverProps) {
  const [open, setOpen] = useState(false);
  // What pressed it. After that the card stays away until the pointer comes back:
  // the press led somewhere, or something is being dragged.
  const pressedBy = useRef<string | null>(null);
  const press = {
    onPointerDown: (event: PointerEvent) => {
      pressedBy.current = event.pointerType;
      setOpen(false);
    },
    onPointerEnter: () => {
      pressedBy.current = null;
    },
  };
  return (
    <HoverCard
      closeDelay={150}
      onOpenChange={(next) => {
        if (!next || pressedBy.current === null) setOpen(next);
      }}
      open={open}
      openDelay={350}
    >
      <HoverCardTrigger asChild>
        {within ? (
          <span className={className} {...press}>
            {children}
          </span>
        ) : (
          <Link
            className={className}
            // A tap stays here, so a loading bar that starts with it would never end.
            data-nprogress="ignore"
            href={href}
            onClick={(event) => {
              const isTap = pressedBy.current === "touch";
              if (isTap) event.preventDefault();
              setOpen(isTap);
            }}
            tabIndex={isRepeated ? -1 : undefined}
            {...press}
          >
            {children}
          </Link>
        )}
      </HoverCardTrigger>
      {open
        ? createPortal(
            <HoverCardContent
              align="start"
              className="z-[80] w-72 p-4"
              collisionPadding={8}
              data-identity-card=""
              onClick={(event) => {
                keepInside(event);
                if (event.target instanceof Element && event.target.closest("a, button")) {
                  setOpen(false);
                }
              }}
              onDoubleClick={keepInside}
              onKeyDown={keepInside}
              onMouseDown={keepInside}
              onPointerDown={keepInside}
            >
              {card}
            </HoverCardContent>,
            document.body,
          )
        : null}
    </HoverCard>
  );
}

/** What the card of a person and that of an agent have in common. */
export function IdentityCard({
  actions,
  children,
  face,
  name,
}: {
  actions: ReactNode;
  /** One short line for each thing worth knowing. */
  children: ReactNode;
  face: ReactNode;
  name: string;
}) {
  return (
    <div className="grid gap-3 text-left font-normal text-sm">
      <div className="flex min-w-0 items-start gap-3">
        {face}
        <div className="grid min-w-0 flex-1 gap-0.5 text-muted-foreground text-xs leading-5">
          <p className="break-words font-medium text-foreground text-sm leading-5">{name}</p>
          {children}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 *:flex-1">{actions}</div>
    </div>
  );
}
