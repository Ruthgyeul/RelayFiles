import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_WINDOW } from "@/config/app-window";
import { FIXED_COLOR, KIND_COLOR, THEME_COLOR, TONE } from "./palette";

const tokensCss = readFileSync("src/shared/styles/tokens.css", "utf8");
const globalsCss = readFileSync("src/shared/styles/globals.css", "utf8");

/** Parses `selector { --a: x; ... }` blocks into a map of selector → declarations. */
function parseBlocks(css: string): Map<string, Record<string, string>> {
  const blocks = new Map<string, Record<string, string>>();
  for (const [, selector, body] of css.matchAll(/([^{}/]+?)\s*\{([^}]*)\}/g)) {
    const decls: Record<string, string> = {};
    for (const [, name, value] of body!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) decls[name!] = value!.trim();
    blocks.set(selector!.trim(), decls);
  }
  return blocks;
}

describe("tokens.css", () => {
  const ours = parseBlocks(tokensCss);

  it("has one palette, on :root", () => {
    expect([...ours.keys()]).toEqual([":root"]);
  });

  it("defines the design's 22 variables", () => {
    expect(Object.keys(ours.get(":root")!).sort()).toEqual(
      ["accent", "accentHi", "accentIcon", "accentSoft", "accentSoftLine", "accentText", "bg", "btn", "btnH", "card", "cardLine", "ctrl", "elev", "header", "line", "onAccent", "sunk", "t1", "t2", "t3", "t4", "t5"].map((name) => `--${name}`).sort(),
    );
  });
});

describe("palette.ts", () => {
  const defined = new Set([
    ...Object.keys(parseBlocks(tokensCss).get(":root")!),
    ...[...globalsCss.matchAll(/(--color-[\w-]+)\s*:/g)].map((m) => m[1]!),
  ]);
  const referenced = [THEME_COLOR, FIXED_COLOR, KIND_COLOR, ...Object.values(TONE)]
    .flatMap((group) => Object.values(group))
    .map((value) => /^var\((--[\w-]+)\)$/.exec(value)?.[1]);

  it("only references CSS variables that exist", () => {
    for (const name of referenced) {
      expect(name, "palette values must be var(--…) references").toBeTruthy();
      expect(defined.has(name!), name).toBe(true);
    }
  });

  it("never contains raw color values", () => {
    const source = readFileSync("src/shared/styles/palette.ts", "utf8");
    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});

describe("installed app colors", () => {
  it("are the theme's background and header", () => {
    const root = parseBlocks(tokensCss).get(":root")!;
    expect(APP_WINDOW).toEqual({ background: root["--bg"], theme: root["--header"] });
  });
});
