import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { BUILT_IN_THEMES, OM_CALM, THEME_COLOR_ROLES, validateTheme, type Theme } from "@om/design";
import "@om/design/css/tokens.css";
import "@om/design/css/theme-om-calm.css";
import "@om/design/css/reserved.css";
import "@om/design/css/base.css";
import { useMediaQuery } from "./useMediaQuery";

export type Appearance = "auto" | "light" | "dark";
export type MotionPreference = "system" | "reduced" | "full";
/** Text size on top of the browser's own setting: "default" leaves it alone; the others scale every rem-based size. */
export type TextSize = "default" | "large" | "larger" | "largest";
/** How lively OM is (ADR-0159's experience profile). Presentation only: it never touches Protection, and less motion wins over it. */
export type Feel = "focus" | "balanced" | "playful";
/** Comfortable is the default; Compact tightens spacing only (text and touch targets keep their size). */
export type Density = "comfortable" | "compact";
/** What sits behind a chat (ADR-0394): built-in, drawn in CSS from colour tokens, this device only. */
export type Wallpaper = "none" | "blue" | "grey" | "dots" | "stripes" | "rings" | "waves" | "grid";

interface ThemeState {
  readonly theme: Theme;
  readonly appearance: Appearance;
  readonly resolvedAppearance: "light" | "dark";
  readonly motion: MotionPreference;
  readonly textSize: TextSize;
  readonly density: Density;
  readonly feel: Feel;
}

const DEFAULT_STATE: ThemeState = { theme: OM_CALM, appearance: "auto", resolvedAppearance: "light", motion: "system", textSize: "default", density: "comfortable", feel: "balanced" };
export const ThemeContext = createContext<ThemeState>(DEFAULT_STATE);
export const useTheme = (): ThemeState => useContext(ThemeContext);

export interface ThemeProviderProps {
  readonly theme?: Theme;
  readonly appearance?: Appearance;
  readonly motion?: MotionPreference;
  readonly textSize?: TextSize;
  readonly density?: Density;
  readonly wallpaper?: Wallpaper;
  readonly feel?: Feel;
  readonly children: ReactNode;
}

const isBuiltIn = (t: Theme): boolean => BUILT_IN_THEMES.some((b) => b === t);

// Applies a theme by toggling root attributes (built-in themes ship static CSS) and, for validated custom themes,
// CSSOM custom properties on the root. Never injects style elements. Reserved security tokens are never written here.
export const ThemeProvider = ({ theme = OM_CALM, appearance = "auto", motion = "system", textSize = "default", density = "comfortable", wallpaper = "none", feel = "balanced", children }: ThemeProviderProps) => {
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const resolvedAppearance = appearance === "auto" ? (systemDark ? "dark" : "light") : appearance;
  const active = useMemo<Theme>(() => {
    if (isBuiltIn(theme)) return theme;
    const v = validateTheme(theme);
    return v.ok ? v.theme : OM_CALM; // fail closed to the built-in theme
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", active.id);
    root.setAttribute("data-appearance", appearance);
    root.setAttribute("data-loader", active.loader ?? "calm");
    if (motion === "system") root.removeAttribute("data-motion");
    else root.setAttribute("data-motion", motion);
    if (textSize === "default") root.removeAttribute("data-text");
    else root.setAttribute("data-text", textSize);
    if (density === "comfortable") root.removeAttribute("data-density");
    else root.setAttribute("data-density", density);
    if (wallpaper === "none") root.removeAttribute("data-wallpaper");
    else root.setAttribute("data-wallpaper", wallpaper);
    if (feel === "balanced") root.removeAttribute("data-feel");
    else root.setAttribute("data-feel", feel);
    const custom = !isBuiltIn(active);
    if (custom) {
      const palette = active[resolvedAppearance];
      for (const role of THEME_COLOR_ROLES) root.style.setProperty(`--om-color-${role}`, palette[role]);
    }
    return () => {
      if (custom) for (const role of THEME_COLOR_ROLES) root.style.removeProperty(`--om-color-${role}`);
    };
  }, [active, appearance, resolvedAppearance, motion, textSize, density, wallpaper, feel]);

  const value = useMemo<ThemeState>(
    () => ({ theme: active, appearance, resolvedAppearance, motion, textSize, density, feel }),
    [active, appearance, resolvedAppearance, motion, textSize, density, feel],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};
