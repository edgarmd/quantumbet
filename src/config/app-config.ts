/**
 * System-level configuration (everything that is not the Playdoit engine): Telegram, interpreter,
 * bankroll/risk, storage, notifications. Variable names from betbot are kept so existing .env files
 * keep working. Engine settings live in config.ts (QB_*).
 */
import path from 'node:path';

const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));
const num = (v: string | undefined, d: number) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const list = (v: string | undefined) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
/** QB_LLM_PROVIDER wins; otherwise Gemini when its key is present (keeps the Anthropic default for existing setups). */
const llmProvider = (env: NodeJS.ProcessEnv): 'gemini' | 'qwen' | 'anthropic' => {
  const v = (env.QB_LLM_PROVIDER ?? '').toLowerCase();
  if (v === 'gemini' || v === 'qwen' || v === 'anthropic') return v;
  // atajos gratis (docs/ia-gratis.md): la capa gratuita de Google AI Studio y NVIDIA Build (endpoint compatible con OpenAI)
  if (v === 'gemini-gratis' || v === 'gemini-free') return 'gemini';
  if (v === 'nvidia') return 'qwen';
  return env.GEMINI_API_KEY ? 'gemini' : env.QWEN_API_KEY ? 'qwen' : 'anthropic';
};
const nvidia = (env: NodeJS.ProcessEnv) => (env.QB_LLM_PROVIDER ?? '').toLowerCase() === 'nvidia';
const json = (v: string | undefined, d: Record<string, unknown>): Record<string, unknown> => {
  if (!v) return d;
  try { const x = JSON.parse(v); return x && typeof x === 'object' && !Array.isArray(x) ? x : d; } catch { return d; }
};

export interface AppConfig {
  dbPath: string;
  dataDir: string;
  imagesDir: string;
  timeZone: string;
  telegram: {
    apiId?: number;
    apiHash?: string;
    phone?: string;
    sessionFile: string;
    channels: string[];
    /** Telegram folder that defines the monitored channels (TG_FOLDER): synced at start-up and every
     *  folderSyncMs while running — channels added to the folder are watched, removed ones dropped. */
    folder?: string;
    folderSyncMs: number;
    /** Period of the read-only poll of every monitored chat (safety net for missed push updates). */
    pollMs: number;
    /** Bot API token (BotFather) for notifications with buttons. */
    botToken?: string;
    /** Chat id the bot writes to (your user id). Discovered with `qb telegram whoami` / first /start. */
    adminChatId?: string;
    /** Fallback admin chat for the user client when there is no bot ("me" = Saved Messages). */
    adminChat: string;
    albumDebounceMs: number;
    albumMaxWaitMs: number;
    supplementWindowMs: number;
  };
  llm: {
    /** Which model API interprets the tips. Default: gemini when GEMINI_API_KEY is set, else anthropic. */
    provider: 'gemini' | 'qwen' | 'anthropic';
    /** Anthropic key (provider anthropic). */
    apiKey?: string;
    /** Anthropic model (provider anthropic). */
    model: string;
    geminiApiKey?: string;
    geminiModel: string;
    /** Capa GRATUITA de Gemini (QB_LLM_PROVIDER=gemini-gratis o GEMINI_TIER=free): costo $0 y ritmo ≤ ~14 peticiones/min. */
    geminiFree: boolean;
    /** Respaldo cuando un modelo agota su cuota diaria (GEMINI_FALLBACK_MODELS; en modo gratis por omisión gemini-3.1-flash-lite). */
    geminiFallbacks?: string[];
    /** Qwen (or any OpenAI-compatible endpoint: OpenRouter, NVIDIA…): key, base URL, model. */
    qwenApiKey?: string;
    qwenBaseUrl: string;
    qwenModel: string;
    /** Extra JSON merged into the request body (e.g. {"enable_thinking":false}); default turns thinking off. */
    qwenExtraBody: Record<string, unknown>;
    /** json_object (schema in the prompt, Zod validates) | json_schema (strict structured output, if the endpoint supports it). */
    qwenJsonMode: 'json_object' | 'json_schema';
    /** Let the result lookup use the provider's built-in web search (billing not verified, so off by default). */
    qwenSearch: boolean;
    /** Peso value of one US dollar, to estimate the Gemini spend in pesos. */
    usdMxn: number;
    /** Monthly cap of the estimated interpreter spend, in pesos (0 = no cap). */
    budgetMxn: number;
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    /** parallel: verify while the engine prepares (READY only after verification) · sequential · off */
    verifyMode: 'parallel' | 'sequential' | 'off';
    timeoutMs: number;
    fallbacks: boolean;
  };
  risk: {
    bankrollFallback: number;
    stakePctPerBet: number;
    maxStakeAbs: number;
    unitValue: number;
    dailyStopLossPct: number;
    weeklyStopLossPct: number;
    consecutiveLossPause: number;
    /** Prepare automatically (no confirmation) when confidence ≥ this and no ambiguity. Placement is always human. */
    minConfidenceAuto: number;
    autoPrepare: boolean;
    bookmaker: string;
  };
  oddsHistorySampleMs: number;
}

export function loadAppConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const dataDir = path.resolve(env.QB_DATA_DIR || 'data');
  return {
    dataDir,
    dbPath: path.resolve(env.DB_PATH || env.QB_DB_PATH || path.join(dataDir, 'quantumbet.sqlite3')),
    imagesDir: path.resolve(env.IMAGES_DIR || path.join(dataDir, 'images')),
    timeZone: env.QB_TIMEZONE || 'America/Mexico_City',
    telegram: {
      apiId: env.TG_API_ID ? Number(env.TG_API_ID) : undefined,
      apiHash: env.TG_API_HASH || undefined,
      phone: env.TG_PHONE || undefined,
      sessionFile: path.resolve(env.TG_SESSION_FILE || path.join(dataDir, 'telegram.session')),
      channels: list(env.TG_CHANNELS),
      folder: env.TG_FOLDER || undefined,
      folderSyncMs: num(env.TG_FOLDER_SYNC_MS, 5 * 60_000),
      pollMs: num(env.TG_POLL_MS, 20_000),
      botToken: env.TG_BOT_TOKEN || undefined,
      adminChatId: env.TG_ADMIN_CHAT_ID || undefined,
      adminChat: env.TG_ADMIN_CHAT || 'me',
      albumDebounceMs: num(env.TG_ALBUM_DEBOUNCE_MS, 500),
      albumMaxWaitMs: num(env.TG_ALBUM_MAX_WAIT_MS, 2500),
      supplementWindowMs: num(env.TG_SUPPLEMENT_WINDOW_MS, 180_000),
    },
    llm: {
      provider: llmProvider(env),
      apiKey: env.ANTHROPIC_API_KEY || undefined,
      model: env.ANTHROPIC_MODEL || 'claude-opus-5',
      geminiApiKey: env.GEMINI_API_KEY || undefined,
      geminiModel: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      geminiFree: ['gemini-gratis', 'gemini-free'].includes((env.QB_LLM_PROVIDER ?? '').toLowerCase()) || (env.GEMINI_TIER ?? '').toLowerCase() === 'free',
      geminiFallbacks: env.GEMINI_FALLBACK_MODELS !== undefined ? list(env.GEMINI_FALLBACK_MODELS) : ['gemini-gratis', 'gemini-free'].includes((env.QB_LLM_PROVIDER ?? '').toLowerCase()) || (env.GEMINI_TIER ?? '').toLowerCase() === 'free' ? ['gemini-3.1-flash-lite'] : [],
      qwenApiKey: env.QWEN_API_KEY || (nvidia(env) ? env.NVIDIA_API_KEY : undefined) || undefined,
      qwenBaseUrl: (env.QWEN_BASE_URL || (nvidia(env) ? 'https://integrate.api.nvidia.com/v1' : 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1')).replace(/\/+$/, ''),
      qwenModel: env.QWEN_MODEL || (nvidia(env) ? 'deepseek-ai/deepseek-v4.1-flash' : 'qwen3.8-flash'),
      qwenExtraBody: json(env.QWEN_EXTRA_BODY, { enable_thinking: false }),
      qwenJsonMode: env.QWEN_JSON_MODE === 'json_schema' ? 'json_schema' : 'json_object',
      qwenSearch: bool(env.QWEN_SEARCH, false),
      usdMxn: num(env.QB_USD_MXN, 19),
      budgetMxn: num(env.QB_LLM_BUDGET_MXN, 150),
      effort: (env.QB_LLM_EFFORT as AppConfig['llm']['effort']) || 'medium',
      verifyMode: (env.QB_VERIFY_MODE as AppConfig['llm']['verifyMode']) || 'parallel',
      timeoutMs: num(env.QB_LLM_TIMEOUT_MS, 60_000),
      fallbacks: bool(env.QB_LLM_FALLBACKS, true),
    },
    risk: {
      bankrollFallback: num(env.BANKROLL_FALLBACK, 1000),
      stakePctPerBet: num(env.STAKE_PCT_PER_BET, 2),
      maxStakeAbs: num(env.MAX_STAKE_ABS, 0),
      unitValue: num(env.UNIT_VALUE, 0),
      dailyStopLossPct: num(env.DAILY_STOP_LOSS_PCT, 8),
      weeklyStopLossPct: num(env.WEEKLY_STOP_LOSS_PCT, 20),
      consecutiveLossPause: num(env.CONSECUTIVE_LOSS_PAUSE, 3),
      minConfidenceAuto: num(env.MIN_CONFIDENCE_AUTO, 0.9),
      autoPrepare: bool(env.AUTO_PREPARE ?? env.AUTO_EXECUTE, true),
      bookmaker: env.DEFAULT_BOOKMAKER || 'playdoit',
    },
    oddsHistorySampleMs: num(env.QB_ODDS_HISTORY_SAMPLE_MS, 15 * 60_000),
  };
}
