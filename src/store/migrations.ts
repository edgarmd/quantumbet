/**
 * Schema migrations, applied in order and tracked with PRAGMA user_version.
 * Never edit a released migration: add a new one.
 */
export const MIGRATIONS: string[] = [
  // 1 — initial unified schema (betbot + QuantumBet)
  `
  CREATE TABLE processed_messages (
    channel_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    group_id TEXT,
    processed_at TEXT NOT NULL,
    bet_id TEXT,
    PRIMARY KEY (channel_id, message_id)
  );

  CREATE TABLE bets (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    day TEXT NOT NULL,
    status TEXT NOT NULL,
    type TEXT NOT NULL,
    legs_count INTEGER NOT NULL,
    source_channel TEXT,
    source_message_ids TEXT,
    raw_text TEXT,
    image_paths TEXT,
    confidence REAL,
    stake REAL,
    tip_odds REAL,
    combined_odds REAL,
    error_code TEXT,
    error_message TEXT,
    error_leg INTEGER,
    prepare_ms REAL,
    e2e_ms REAL,
    ready_at TEXT,
    closed_at TEXT,
    summary TEXT,
    data_json TEXT NOT NULL
  );
  CREATE INDEX bets_day ON bets(day, created_at);
  CREATE INDEX bets_status ON bets(status);

  CREATE TABLE bet_legs (
    bet_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    sport TEXT NOT NULL,
    league TEXT,
    event_text TEXT,
    market_kind TEXT,
    period TEXT,
    side TEXT,
    line REAL,
    team TEXT,
    player TEXT,
    value TEXT,
    raw_market TEXT,
    raw_selection TEXT,
    tip_odds REAL,
    status TEXT,
    event_id INTEGER,
    event_name TEXT,
    market_type_id INTEGER,
    market_name TEXT,
    odd_id INTEGER,
    odd_name TEXT,
    price REAL,
    error_code TEXT,
    error_message TEXT,
    availability_json TEXT,
    normalization_source TEXT,
    PRIMARY KEY (bet_id, idx)
  );
  CREATE INDEX bet_legs_event ON bet_legs(event_id);

  CREATE TABLE actions_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bet_id TEXT,
    ts TEXT NOT NULL,
    stage TEXT NOT NULL,
    detail_json TEXT
  );
  CREATE INDEX actions_bet ON actions_log(bet_id);

  CREATE TABLE events (
    event_id INTEGER PRIMARY KEY,
    sport TEXT,
    sport_id INTEGER NOT NULL,
    champ_id INTEGER,
    league TEXT,
    category TEXT,
    name TEXT NOT NULL,
    home TEXT,
    away TEXT,
    home_id INTEGER,
    away_id INTEGER,
    start_time TEXT NOT NULL,
    status INTEGER,
    is_live INTEGER NOT NULL DEFAULT 0,
    market_count INTEGER,
    flags_json TEXT,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );
  CREATE INDEX events_sport_start ON events(sport_id, start_time);

  CREATE TABLE teams (
    competitor_id INTEGER PRIMARY KEY,
    sport_id INTEGER,
    name TEXT NOT NULL,
    norm TEXT,
    abbreviation TEXT,
    events_seen INTEGER NOT NULL DEFAULT 0,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE odds_latest (
    odd_id INTEGER PRIMARY KEY,
    event_id INTEGER NOT NULL,
    market_id INTEGER,
    market_type_id INTEGER NOT NULL,
    market_name TEXT,
    odd_type_id INTEGER,
    name TEXT,
    line REAL,
    sv TEXT,
    price REAL NOT NULL,
    status INTEGER NOT NULL,
    observed_at TEXT NOT NULL,
    source TEXT
  );
  CREATE INDEX odds_latest_event ON odds_latest(event_id, market_type_id);

  CREATE TABLE odds_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    odd_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    market_type_id INTEGER NOT NULL,
    odd_type_id INTEGER,
    name TEXT,
    line REAL,
    price REAL NOT NULL,
    status INTEGER NOT NULL,
    observed_at TEXT NOT NULL,
    source TEXT
  );
  CREATE INDEX odds_history_event ON odds_history(event_id, market_type_id, observed_at);
  CREATE INDEX odds_history_odd ON odds_history(odd_id, observed_at);

  CREATE TABLE aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    sport TEXT NOT NULL DEFAULT '*',
    phrase TEXT NOT NULL,
    phrase_norm TEXT NOT NULL,
    target_json TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    hits INTEGER NOT NULL DEFAULT 0,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    example_bet_id TEXT,
    note TEXT,
    UNIQUE (scope, sport, phrase_norm, target_json)
  );
  CREATE INDEX aliases_lookup ON aliases(scope, phrase_norm, status);

  CREATE TABLE bankroll_ledger (
    bookmaker TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    week_start_date TEXT NOT NULL,
    day_start_balance REAL NOT NULL,
    week_start_balance REAL NOT NULL,
    current_balance REAL NOT NULL,
    consecutive_losses INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    paused_reason TEXT
  );
  `,
  // 2 — Telegram as a read-only data source: chats, local message cache/state, tipster patterns
  `
  CREATE TABLE tg_chats (
    chat_id TEXT PRIMARY KEY,
    title TEXT,
    username TEXT,
    type TEXT,
    enabled INTEGER NOT NULL DEFAULT 0,
    last_message_id INTEGER,
    last_message_at TEXT,
    messages_seen INTEGER NOT NULL DEFAULT 0,
    bets_seen INTEGER NOT NULL DEFAULT 0,
    profile_json TEXT,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL
  );

  CREATE TABLE tg_messages (
    chat_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    edit_date TEXT,
    sender_id TEXT,
    text TEXT,
    grouped_id TEXT,
    reply_to_id INTEGER,
    forwarded INTEGER NOT NULL DEFAULT 0,
    media_json TEXT,
    classification TEXT,
    class_score REAL,
    class_reasons TEXT,
    context_id TEXT,
    bet_id TEXT,
    image_hash TEXT,
    ocr_text TEXT,
    source TEXT,
    stored_at TEXT NOT NULL,
    PRIMARY KEY (chat_id, message_id)
  );
  CREATE INDEX tg_messages_date ON tg_messages(chat_id, date);
  CREATE INDEX tg_messages_context ON tg_messages(context_id);

  CREATE TABLE tg_patterns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    signature TEXT NOT NULL,
    kind TEXT NOT NULL,
    example_json TEXT,
    count INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'detected',
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    UNIQUE (chat_id, signature)
  );
  `,
  // 2 — remote confirmation tickets (Telegram bot: compare books, choose stake, click for real once
  // approved). See docs/casas-de-apuestas.md and docs/archivo/PROGRESO-hasta-2026-10-02.md 2026-10-01.
  `
  CREATE TABLE kv_flags (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE tickets (
    id TEXT PRIMARY KEY,
    bet_id TEXT NOT NULL,
    combined_bet_id TEXT,
    regenerated_from TEXT,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    message_id TEXT,
    chosen_book TEXT,
    chosen_stake REAL,
    chosen_price REAL,
    quotes_json TEXT NOT NULL,
    combine_json TEXT,
    result_detail_json TEXT,
    executed_at TEXT
  );
  CREATE INDEX tickets_bet ON tickets(bet_id);
  CREATE INDEX tickets_state ON tickets(state);

  CREATE TABLE ticket_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    stage TEXT NOT NULL,
    detail_json TEXT
  );
  CREATE INDEX ticket_log_ticket ON ticket_log(ticket_id);
  `,
  // 3 — bet settlement and placement bookkeeping (for the `apuestas` menu / listados). `placed_book`
  // is the house the bot actually placed in (null = not placed by the bot). `result` is won/lost/void
  // once settled; `starts_at` is the event kickoff (first leg) to split "se puede apostar" vs "ya no".
  `
  ALTER TABLE bets ADD COLUMN placed_book TEXT;
  ALTER TABLE bets ADD COLUMN result TEXT;
  ALTER TABLE bets ADD COLUMN result_source TEXT;
  ALTER TABLE bets ADD COLUMN settled_at TEXT;
  ALTER TABLE bets ADD COLUMN starts_at TEXT;
  `,
  // 4 — LLM usage ledger: one row per model call (tokens + estimated cost) so the monthly spend can be
  // capped in pesos. `month` is the operator-local month (YYYY-MM).
  `
  CREATE TABLE llm_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    month TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    kind TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    thought_tokens INTEGER NOT NULL DEFAULT 0,
    searches INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    cost_mxn REAL NOT NULL DEFAULT 0
  );
  CREATE INDEX llm_usage_month ON llm_usage(month);
  `,
];
