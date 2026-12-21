import { createContext, useContext, type HTMLAttributes } from "react";
import "./primitives.css";

type TextTag = "p" | "span" | "div" | "h1" | "h2" | "h3" | "h4";

export interface TextProps extends HTMLAttributes<HTMLElement> {
  readonly as?: TextTag;
  readonly size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
  readonly tone?: "primary" | "secondary" | "muted";
  readonly weight?: "regular" | "medium" | "bold";
}

/**
 * How many levels a screen's headings sit below the page's own. A screen written as a page (its title an h1) that is shown as one
 * section of a titled Settings page is wrapped in `HeadingShift value={1}`: its h1 renders as an h2 (one size smaller), its h2 as an
 * h3, so a page never has two h1s and no level is skipped (ACCESSIBILITY_AND_INPUT: headings are real headings).
 */
const HeadingShiftContext = createContext(0);
export const HeadingShift = HeadingShiftContext.Provider;

const LEVELS: readonly TextTag[] = ["h1", "h2", "h3", "h4"];
const shifted = (tag: TextTag, by: number): TextTag => {
  const i = LEVELS.indexOf(tag);
  return i < 0 || by === 0 ? tag : (LEVELS[Math.min(i + by, LEVELS.length - 1)] ?? tag);
};

export const Text = ({ as: Tag = "p", size = "md", tone = "primary", weight = "regular", className, ...rest }: TextProps) => {
  const by = useContext(HeadingShiftContext);
  const As = shifted(Tag, by);
  const shown = As !== Tag && Tag === "h1" && size === "xl" ? "lg" : size;
  return <As {...rest} data-size={shown} data-tone={tone} data-weight={weight} className={className ? `om-text ${className}` : "om-text"} />;
};
