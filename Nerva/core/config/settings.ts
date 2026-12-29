/**
 * User settings remembered between sessions (~/.nerva/settings.json)
 */

import { promises as fs, readFileSync } from "fs";
import * as os from "os";
import * as path from "path";

export interface NervaSettings {
  /** Ollama model chosen in the app */
  model?: string;
  /** Ollama server chosen in the app */
  ollamaUrl?: string;
}

/** Folder for user-level data. NERVA_HOME overrides it */
export function nervaHome(): string {
  return process.env.NERVA_HOME || path.join(os.homedir(), ".nerva");
}

function settingsPath(): string {
  return path.join(nervaHome(), "settings.json");
}

export function loadSettings(): NervaSettings {
  try {
    const data: unknown = JSON.parse(readFileSync(settingsPath(), "utf-8"));
    if (!data || typeof data !== "object") return {};
    const { model, ollamaUrl } = data as Record<string, unknown>;
    return {
      model: typeof model === "string" ? model : undefined,
      ollamaUrl: typeof ollamaUrl === "string" ? ollamaUrl : undefined,
    };
  } catch {
    return {}; // Missing or unreadable: start fresh
  }
}

export async function saveSettings(changes: NervaSettings): Promise<void> {
  await fs.mkdir(nervaHome(), { recursive: true });
  const next = { ...loadSettings(), ...changes };
  await fs.writeFile(settingsPath(), `${JSON.stringify(next, null, 2)}\n`, "utf-8");
}

/**
 * Environment variables override saved settings. If the .env Nerva started with already
 * sets the variable, update it there too, or the new choice would be ignored
 * next time. Never creates a .env or adds to one.
 */
export async function updateEnvFile(folder: string, name: string, value: string): Promise<void> {
  const file = path.join(folder, ".env");
  const content = await fs.readFile(file, "utf-8").catch(() => null);
  const line = new RegExp(`^${name}=.*$`, "m");
  if (content === null || !line.test(content)) return;
  await fs.writeFile(file, content.replace(line, () => `${name}=${value}`), "utf-8");
}
