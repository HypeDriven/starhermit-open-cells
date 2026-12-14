// Localization: the engine's string tables (assets/strings.json: the nine
// StarHermit locales, US-English text as the key) in the interface language the
// runtime reports (the player's choice in Options › Language, else the account's
// preferred language or the device's). The runtime's Options replaced the game's
// Language setting (sh-language.js) and the DOM re-labelling: every string is
// drawn through T() each frame, so a change shows on the next frame. The account
// lines are the engine's `starhermit.*` keys.
import {files, preferences, strings} from "starhermit:engine";

// Locale tables are split per language. Only the player's fallback chain is
// parsed and kept (en-US first, so it remains the default). Other locales stay
// in the package until the language changes.
const __stringLocales = new Set<string>();
let __stringsBusy = false;
let __stringsWatching = false;
function loadGameStrings(dir: string): void {
  if (__stringsBusy) return;
  __stringsBusy = true;
  try {
    let tag = "en";
    try {
      const language = preferences().language;
      if (language) tag = language;
    } catch { /* preferences are not ready while the module is still loading */ }
    const want = stringLocalesFor(tag);
    const ordered = [...want.filter((locale) => locale === "en-US"), ...want.filter((locale) => locale !== "en-US")];
    const batch: { [locale: string]: unknown } = {};
    for (const locale of ordered) {
      if (__stringLocales.has(locale)) continue;
      const path = `${dir}/${locale}.json`;
      if (!files.exists(path)) continue;
      const table = files.readJson(path);
      if (!table || typeof table !== "object" || Array.isArray(table)) continue;
      batch[locale] = table;
    }
    const added = Object.keys(batch);
    if (added.length) {
      strings.load(batch);
      for (const locale of added) __stringLocales.add(locale);
    }
  } finally {
    __stringsBusy = false;
  }
  if (!__stringsWatching) {
    __stringsWatching = true;
    strings.onChange(() => loadGameStrings(dir));
  }
}
function stringLocalesFor(tag: string): string[] {
  const out: string[] = [];
  const add = (locale: string): void => { if (locale && !out.includes(locale)) out.push(locale); };
  const bits = tag.replace(/_/g, "-").split("-").filter(Boolean);
  const language = (bits[0] || "en").toLowerCase();
  const regionBit = bits.slice(1).find((part) => /^[A-Za-z]{2}$/.test(part) || /^\d{3}$/.test(part));
  const region = regionBit ? (/^\d{3}$/.test(regionBit) ? regionBit : regionBit.toUpperCase()) : "";
  add(region ? `${language}-${region}` : language);
  if (bits.length > 2) {
    add(bits.map((part, index) => index === 0 ? language : (/^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : part)).join("-"));
  }
  if (language === "en" && region && region !== "US" && region !== "CA") add("en-001");
  if (language === "en" && region && region !== "US") add("en-GB");
  if (language === "es" && region !== "ES") add("es-419");
  if (language === "es") add("es-ES");
  if (language === "fr") add("fr-FR");
  if (language === "fr" && region === "CA") add("fr-CA");
  if (language === "de") add("de-DE");
  if (language === "pt" && region !== "BR") add("pt-PT");
  if (language === "pt") add("pt-BR");
  if (language === "it") add("it-IT");
  if (language === "nl") add("nl-NL");
  if (language === "ja") add("ja-JP");
  if (language === "zh") {
    const traditional = region === "HK" || region === "TW" || region === "MO";
    add(traditional ? "zh-HK" : "zh-CN");
    if (!traditional) add("zh-SG");
  }
  if (language === "yue") add("yue-HK");
  if (language === "ru") add("ru-FI");
  add(language);
  add("en-US");
  return out;
}
import * as ui from "starhermit:ui";
import { Rules, type DailyTask } from "./classic.ts";

loadGameStrings("assets/l10n/strings");
strings.defaultLocale = "en-US";
ui.setLanguage(strings.locale);
strings.onChange((locale) => ui.setLanguage(locale));

export type Vars = Record<string, string | number>;
/** A game string by its English key in the player's language; `{name}` placeholders from vars. */
export function T(key: string, vars?: Vars | null): string {
  const k = String(key ?? "");
  if (strings.has(k)) return strings.t(k, vars ?? undefined);
  return vars ? k.replace(/\{(\w+)\}/g, (m, n: string) => (vars[n] != null ? String(vars[n]) : m)) : k;
}
/** Marks an English key; translated with T() where it is shown. */
export const N = (key: string): string => key;
/** An account line: the engine's `starhermit.*` strings (signIn, invite, inviteCopied, inviteFailed, signedOut, leaderboardPosting, leaderboardRank, leaderboardPosted, leaderboardNotPosted). */
export function S(key: string, vars?: Vars): string { return strings.t(`starhermit.${key}`, vars); }

const SUIT_WORDS = [N("spades"), N("hearts"), N("diamonds"), N("clubs")];
const RANK_WORDS = [N("ace"), N("two"), N("three"), N("four"), N("five"), N("six"), N("seven"), N("eight"), N("nine"), N("ten"), N("jack"), N("queen"), N("king")];
export const FOUNDATION_WORDS = [N("spades foundation"), N("hearts foundation"), N("diamonds foundation"), N("clubs foundation")];
/** Spoken card name in the game language ("six of spades"; board-dom.js cardWords). */
export function cardWords(id: number): string {
  return T("{rank} of {suit}", { rank: T(RANK_WORDS[Rules.rankOf(id) - 1]!), suit: T(SUIT_WORDS[Rules.suitOf(id)]!) });
}
/** m:ss (ui.js fmtTime). */
export function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000), m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}
export function dailyTaskLabel(task: DailyTask): string {
  switch (task.kind) {
    case "move-par": return T("Win within {n} moves.", { n: task.par.moves }).replace(/[.。]$/, "");
    case "clock": return T("Win within {time}.", { time: fmtTime(task.par.timeMs) }).replace(/[.。]$/, "");
    case "two-cells": return T("{n} cells", { n: 2 });
    case "no-collect": return T("No Collect");
    case "no-undo": return T("No Undo");
  }
}
/** ui.js fmtDuration. */
export function fmtDuration(ms: number): string {
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? T("{h}h {m}m", { h, m }) : T("{m}m", { m });
}
