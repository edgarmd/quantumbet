/** Independent of src/config/config.ts (Playdoit-only) on purpose — see docs/casas-de-apuestas.md §1.2. */
export interface IvibetConfig {
  baseUrl: string;
  braveProfileDir: string;
  braveExecutable: string;
  headless: boolean;
  navTimeoutMs: number;
}

export function loadIvibetConfig(env: NodeJS.ProcessEnv = process.env): IvibetConfig {
  return {
    baseUrl: env.IVIBET_BASE_URL || 'https://ivibettnow.com/mx/',
    braveProfileDir: env.IVIBET_BRAVE_PROFILE_DIR || `${env.HOME}/Library/Application Support/BraveSoftware/Brave-Browser`,
    braveExecutable: env.IVIBET_BRAVE_EXECUTABLE || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    headless: env.IVIBET_HEADLESS === '1',
    navTimeoutMs: Number(env.IVIBET_NAV_TIMEOUT_MS) || 15_000,
  };
}
