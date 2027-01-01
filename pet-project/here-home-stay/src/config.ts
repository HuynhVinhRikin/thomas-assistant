export interface Config {
  port: number;
  appOrigin: string;
  databasePath: string;
  llmMode: 'mock' | 'live';
  llmProvider: string;
  llmModel: string;
  llmApiKey: string;
  llmBaseUrl: string;
  llmTimeoutMs: number;
  llmTemperature: number;
  llmTurnDeadlineMs: number;
  llmFallbackProvider: string;
  llmFallbackModel: string;
  llmFallbackApiKey: string;
  llmFallbackBaseUrl: string;
  adminPasswordHash: string;
  sessionSecret: string;
  maxMessageChars: number;
  maxHistory: number;
  maxOutputTokens: number;
  dailyChatLimit: number;
  maxMessagesPerConversation: number;
  ipRatePerMin: number;
  retentionDays: number;
  allowedOrigins: string[];
  integrationApiKey: string;
  webhookUrl: string;
  webhookSecret: string;
  trustProxy: boolean;
  secureCookies: boolean;
  timezone: string;
  googleSheetId: string;
  googleServiceAccountFile: string;
  googleServiceAccountJson: string;
  sheetSyncSeconds: number;
  /** Phân loại ý định qua Platform: shadow = chỉ ghi log để so với bộ định tuyến, off = tắt */
  intentMode: 'shadow' | 'off';
  /** Cách B: câu luật không bắt được thì nhờ AI HIỂU (trả JSON ý định + chi tiết), code trả lời từ dữ liệu. off = như cũ (AI tự viết). */
  nluMode: 'on' | 'off';
  /** Tên model cho bước hiểu (model thường, không phải domain thomas-*). Trống = LLM_MODEL. */
  nluModel: string;
  nluTimeoutMs: number;
  /** Platform chuyển tiếp tới AI bên ngoài (vd "Anthropic (Claude), máy chủ tại Mỹ"): trang chính sách ghi rõ chuyển dữ liệu ra nước ngoài */
  aiUpstream: string;
  /** Tên model theo domain khi gọi Thomas Platform (LLM_BASE_URL). Gói sẵn bộ ý định + câu đệm homestay. Để trống thì gửi LLM_MODEL như cũ. */
  thomasModel: string;
  /** Gửi tóm tắt từng lượt chat sang Platform (trang Khách hàng): on (mặc định) | off */
  turnLog: 'on' | 'off';
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const mode = (env.LLM_MODE || 'mock').toLowerCase();
  if (mode !== 'mock' && mode !== 'live') throw new Error('LLM_MODE phải là mock hoặc live');
  const cfg: Config = {
    port: num(env.PORT, 3000),
    appOrigin: (env.APP_ORIGIN || 'http://localhost:3000').replace(/\/+$/, ''),
    databasePath: env.DATABASE_PATH || './data/homestay.sqlite',
    llmMode: mode,
    llmProvider: (env.LLM_PROVIDER || '').toLowerCase(),
    llmModel: env.LLM_MODEL || '',
    llmApiKey: env.LLM_API_KEY || '',
    llmBaseUrl: (env.LLM_BASE_URL || '').replace(/\/+$/, ''),
    llmTimeoutMs: num(env.LLM_TIMEOUT_MS, 20000),
    llmTemperature: env.LLM_TEMPERATURE !== undefined && env.LLM_TEMPERATURE !== '' && Number.isFinite(Number(env.LLM_TEMPERATURE)) ? Math.min(Math.max(Number(env.LLM_TEMPERATURE), 0), 1) : 0.2,
    llmTurnDeadlineMs: num(env.LLM_TURN_DEADLINE_MS, 30000),
    llmFallbackProvider: (env.LLM_FALLBACK_PROVIDER || '').toLowerCase(),
    llmFallbackModel: env.LLM_FALLBACK_MODEL || '',
    llmFallbackApiKey: env.LLM_FALLBACK_API_KEY || env.LLM_API_KEY || '',
    llmFallbackBaseUrl: (env.LLM_FALLBACK_BASE_URL || '').replace(/\/+$/, ''),
    adminPasswordHash: env.ADMIN_PASSWORD_HASH || '',
    sessionSecret: env.SESSION_SECRET || '',
    maxMessageChars: num(env.MAX_MESSAGE_CHARS, 1200),
    maxHistory: num(env.MAX_CHAT_HISTORY_MESSAGES, 12),
    maxOutputTokens: num(env.MAX_OUTPUT_TOKENS, 160), // 2–3 câu tiếng Việt; câu bị cắt thì lùi về câu trọn (cutToSentence)
    dailyChatLimit: num(env.DAILY_CHAT_LIMIT, 100),
    maxMessagesPerConversation: num(env.MAX_MESSAGES_PER_CONVERSATION, 60),
    ipRatePerMin: num(env.IP_RATE_LIMIT_PER_MIN, 20),
    retentionDays: num(env.CONVERSATION_RETENTION_DAYS, 30),
    allowedOrigins: (env.WIDGET_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter((s) => s && s !== '*'),
    integrationApiKey: env.INTEGRATION_API_KEY || '',
    webhookUrl: env.BOOKING_WEBHOOK_URL || '',
    webhookSecret: env.BOOKING_WEBHOOK_SECRET || '',
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    secureCookies: env.SECURE_COOKIES === 'true',
    timezone: env.TZ_NAME || 'Asia/Ho_Chi_Minh',
    googleSheetId: env.GOOGLE_SHEET_ID || '',
    googleServiceAccountFile: env.GOOGLE_SERVICE_ACCOUNT_FILE || '',
    googleServiceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
    sheetSyncSeconds: num(env.SHEET_SYNC_SECONDS, 60),
    intentMode: (env.INTENT_MODE || 'shadow').toLowerCase() === 'off' ? 'off' : 'shadow',
    nluMode: (env.NLU_MODE || 'off').toLowerCase() === 'on' ? 'on' : 'off',
    nluModel: (env.NLU_MODEL || '').trim(),
    nluTimeoutMs: num(env.NLU_TIMEOUT_MS, 10000),
    aiUpstream: (env.AI_UPSTREAM || '').trim().slice(0, 120),
    thomasModel: (env.THOMAS_MODEL ?? 'thomas-homestay').trim(),
    turnLog: (env.PLATFORM_TURN_LOG || 'on').toLowerCase() === 'off' ? 'off' : 'on',
  };
  if (cfg.llmMode === 'live') {
    const missing = [!cfg.llmProvider && 'LLM_PROVIDER', !cfg.llmModel && 'LLM_MODEL', !cfg.llmApiKey && 'LLM_API_KEY'].filter(Boolean);
    if (missing.length) throw new Error(`LLM_MODE=live nhưng thiếu: ${missing.join(', ')}`);
    if (!['anthropic', 'openai'].includes(cfg.llmProvider)) throw new Error('LLM_PROVIDER phải là anthropic hoặc openai');
  }
  if (cfg.llmFallbackProvider || cfg.llmFallbackModel) {
    if (!['anthropic', 'openai'].includes(cfg.llmFallbackProvider) || !cfg.llmFallbackModel) {
      throw new Error('Model dự phòng cần cả LLM_FALLBACK_PROVIDER (anthropic|openai) và LLM_FALLBACK_MODEL');
    }
  }
  if (cfg.googleSheetId && !cfg.googleServiceAccountFile && !cfg.googleServiceAccountJson) {
    throw new Error('Có GOOGLE_SHEET_ID nhưng thiếu GOOGLE_SERVICE_ACCOUNT_FILE (đường dẫn file key JSON)');
  }
  if (cfg.integrationApiKey && cfg.integrationApiKey.length < 24) throw new Error('INTEGRATION_API_KEY phải dài ít nhất 24 ký tự');
  return cfg;
}
