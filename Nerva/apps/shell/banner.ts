/**
 * ASCII Art Banner for Nerva
 */

import { colorize, fg, style } from "./ansi.js";

/**
 * Primary ASCII art logo for Nerva (ANSI Shadow block font)
 */
export const NERVA_ASCII_ART_RAW = [
  "███╗   ██╗███████╗██████╗ ██╗   ██╗ █████╗ ",
  "████╗  ██║██╔════╝██╔══██╗██║   ██║██╔══██╗",
  "██╔██╗ ██║█████╗  ██████╔╝██║   ██║███████║",
  "██║╚██╗██║██╔══╝  ██╔══██╗╚██╗ ██╔╝██╔══██║",
  "██║ ╚████║███████╗██║  ██║ ╚████╔╝ ██║  ██║",
  "╚═╝  ╚═══╝╚══════╝╚═╝  ╚═╝  ╚═══╝  ╚═╝  ╚═╝",
];

/**
 * Compact ASCII art for headers/exit
 */
export const NERVA_COMPACT_ART_RAW = [
  "  _  _ _____ _____  _____ ___  ",
  " | \\| |  ___|  _  \\/  ___/ _ \\ ",
  " | .  | |__ | |_| || /  / /_\\ \\",
  " |_|\\_|____|_| \\_\\|_|  |_| |_| ",
];

/**
 * Get colorized ASCII art banner lines for startup
 */
export function getBannerLines(): string[] {
  const lineColors = [
    fg.cyan,
    fg.brightCyan,
    fg.brightCyan,
    fg.brightBlue,
    fg.blue,
    fg.brightBlack,
  ];

  return NERVA_ASCII_ART_RAW.map((line, index) =>
    colorize(
      line,
      lineColors[index % lineColors.length],
      undefined,
      index === 2 ? [style.bold] : undefined
    )
  );
}

/**
 * Get formatted banner string (joined by newlines)
 */
export function getBannerString(): string {
  return getBannerLines().join("\n");
}

/**
 * Get uncolored raw banner string
 */
export function getRawBannerString(): string {
  return NERVA_ASCII_ART_RAW.join("\n");
}

/**
 * Get colorized exit ASCII art lines
 */
export function getExitBannerLines(): string[] {
  return NERVA_COMPACT_ART_RAW.map((line, index) =>
    colorize(line, index % 2 === 0 ? fg.cyan : fg.brightBlue, undefined, [style.bold])
  );
}

/**
 * Get colorized exit ASCII art string
 */
export function getExitBannerString(): string {
  return getExitBannerLines().join("\n");
}
