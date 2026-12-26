/**
 * Unit tests for ASCII art banner
 */

import { describe, it, expect } from "vitest";
import {
  getBannerLines,
  getBannerString,
  getRawBannerString,
  getExitBannerLines,
  getExitBannerString,
} from "../../apps/shell/banner.js";

describe("Banner Utilities", () => {
  it("should generate banner lines containing Nerva ASCII art", () => {
    const lines = getBannerLines();
    expect(lines.length).toBeGreaterThan(0);
  });

  it("should generate a raw banner string containing Nerva characters", () => {
    const rawBanner = getRawBannerString();
    expect(rawBanner).toContain("█▄ █");
    expect(rawBanner).toContain("▄▀█");
  });

  it("should generate formatted banner string", () => {
    const bannerStr = getBannerString();
    expect(bannerStr).toBeDefined();
    expect(bannerStr.length).toBeGreaterThan(0);
  });

  it("should be monochrome (no blue or cyan)", () => {
    // 34/94 = blue, 36/96 = cyan
    // eslint-disable-next-line no-control-regex
    const blueOrCyan = /\x1b\[(34|36|94|96)m/;
    expect(getBannerString()).not.toMatch(blueOrCyan);
    expect(getExitBannerString()).not.toMatch(blueOrCyan);
  });

  it("should generate exit banner lines and string", () => {
    const exitLines = getExitBannerLines();
    expect(exitLines.length).toBeGreaterThan(0);

    const exitStr = getExitBannerString();
    expect(exitStr).toBeDefined();
  });
});
