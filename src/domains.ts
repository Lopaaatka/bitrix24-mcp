import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { config } from "./config.js";

const CLOUD_SUFFIXES = [
  "bitrix24.ru",
  "bitrix24.com",
  "bitrix24.by",
  "bitrix24.kz",
  "bitrix24.eu",
  "bitrix24.de",
  "bitrix24.fr",
  "bitrix24.pl",
  "bitrix24.in",
  "bitrix24.cn",
  "bitrix24.com.br",
  "bitrix24.com.tr",
  "bitrix24.ua",
  "bitrix24.vn",
  "bitrix24.id",
  "bitrix24.mx",
  "bitrix24.ae",
  "bitrix24.uk",
  "bitrix24.it",
  "bitrix24.es",
  "bitrix24.tech",
];

export function normalizeDomain(input: string): string {
  const trimmed = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!trimmed || trimmed.includes(":") || trimmed.includes("/") || trimmed.includes(" ")) {
    throw new Error("Некорректный адрес Битрикс24");
  }
  return trimmed;
}

export function isCloudDomain(domain: string): boolean {
  return CLOUD_SUFFIXES.some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`));
}

function isPrivateIp(ip: string): boolean {
  if (ip === "127.0.0.1" || ip === "::1" || ip === "0.0.0.0") return true;
  if (ip.startsWith("10.") || ip.startsWith("192.168.") || ip.startsWith("169.254.")) return true;
  const parts = ip.split(".").map(Number);
  if (parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80")) return true;
  return false;
}

export async function assertPortalDomain(domain: string): Promise<string> {
  const normalized = normalizeDomain(domain);
  if (isCloudDomain(normalized)) return normalized;
  if (!config.onpremHosts.includes(normalized)) {
    throw new Error("Адрес Битрикс24 не входит в список разрешённых порталов");
  }
  if (isIP(normalized)) {
    throw new Error("Адрес портала должен быть доменным именем");
  }
  const records = await lookup(normalized, { all: true });
  if (!records.length || records.some((record) => isPrivateIp(record.address))) {
    throw new Error("Адрес коробочного портала указывает на недопустимый IP");
  }
  return normalized;
}

export function restBase(domain: string, api: "classic" | "v3" = "classic"): string {
  return api === "v3" ? `https://${domain}/rest/api/` : `https://${domain}/rest/`;
}
