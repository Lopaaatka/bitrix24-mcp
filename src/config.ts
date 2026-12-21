import { createHash } from "node:crypto";

function requiredInProd(name: string, value: string, demo: boolean): string {
  if (!demo && !value) {
    throw new Error(`Не задана переменная окружения ${name}`);
  }
  return value;
}

const demoMode = process.env.DEMO_MODE === "true";

export const config = {
  publicUrl: (process.env.PUBLIC_URL || "http://127.0.0.1:3080").replace(/\/$/, ""),
  port: Number(process.env.PORT || 3080),
  host: process.env.HOST || "0.0.0.0",
  clientId: process.env.BITRIX_CLIENT_ID || "",
  clientSecret: process.env.BITRIX_CLIENT_SECRET || "",
  encryptionKey: process.env.TOKEN_ENCRYPTION_KEY || (demoMode ? "0".repeat(64) : ""),
  dataDir: process.env.DATA_DIR || "./data",
  demoMode,
  onpremHosts: (process.env.ONPREM_HOSTS || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean),
  proTrialDays: Number(process.env.PRO_TRIAL_DAYS || 14),
  proPriceRub: Number(process.env.PRO_PRICE_RUB || 590),
  yookassaShopId: process.env.YOOKASSA_SHOP_ID || "",
  yookassaSecret: process.env.YOOKASSA_SECRET_KEY || "",
  billingSecret: process.env.BILLING_SECRET || "",
  appName: process.env.APP_NAME || "NSL MCP: ChatGPT в CRM",
  brandName: process.env.BRAND_NAME || "NSL-Marketing",
  brandSite: process.env.BRAND_SITE || "https://nsl-marketing.ru",
  supportEmail: process.env.SUPPORT_EMAIL || "nikita@nsl-marketing.ru",
  supportPhone: process.env.SUPPORT_PHONE || "+7 995 120 8747",
  legalName: process.env.LEGAL_NAME || "ИП Лутовинов Никита Сергеевич",
  legalInn: process.env.LEGAL_INN || "773434311760",
};

export function assertConfig(): void {
  requiredInProd("TOKEN_ENCRYPTION_KEY", config.encryptionKey, config.demoMode);
  if (config.encryptionKey && !/^[0-9a-fA-F]{64}$/.test(config.encryptionKey)) {
    throw new Error("TOKEN_ENCRYPTION_KEY должен быть 32 байта в hex (64 символа)");
  }
  if (!config.demoMode) {
    requiredInProd("BITRIX_CLIENT_ID", config.clientId, false);
    requiredInProd("BITRIX_CLIENT_SECRET", config.clientSecret, false);
    requiredInProd("PUBLIC_URL", process.env.PUBLIC_URL || "", false);
  }
}

export function keyBytes(): Buffer {
  return Buffer.from(config.encryptionKey, "hex");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export const APP_SCOPES = [
  "crm",
  "task",
  "user_brief",
  "calendar",
  "catalog",
  "disk",
  "im",
  "bizproc",
  "telephony",
  "mail",
  "imopenlines",
  "log",
  "timeman",
  "documentgenerator",
  "booking",
  "lists",
  "sale",
  "landing",
  "note",
  "department",
  "humanresources",
  "sonet_group",
  "salescenter",
] as const;
