/**
 * ASCII Art Banner for Nerva
 *
 * Monochrome by design: a bright white half-block wordmark with gray details.
 */

import { colorize, fg, style } from "./ansi.js";

/**
 * Wordmark shown on startup and exit
 */
export const NERVA_ASCII_ART_RAW = [
  "  █▄ █  █▀▀  █▀█  █ █  ▄▀█",
  "  █ ▀█  ██▄  █▀▄  ▀▄▀  █▀█",
];

const RULE = "  ────────────────────────";
const TAGLINE = "  llm-native agent harness";

function getWordmarkLines(): string[] {
  return NERVA_ASCII_ART_RAW.map((line) =>
    colorize(line, fg.brightWhite, undefined, [style.bold])
  );
}

/**
 * Get colorized banner lines for startup
 */
export function getBannerLines(): string[] {
  return [
    ...getWordmarkLines(),
    colorize(RULE, fg.brightBlack),
    colorize(TAGLINE, fg.white),
  ];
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
 * Get colorized exit banner lines
 */
export function getExitBannerLines(): string[] {
  return [...getWordmarkLines(), colorize(RULE, fg.brightBlack)];
}

/**
 * Get colorized exit banner string
 */
export function getExitBannerString(): string {
  return getExitBannerLines().join("\n");
}
