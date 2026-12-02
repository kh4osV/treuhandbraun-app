// Gemeinsame Anzeige von Zeitpunkt und Kontovorgaben eines Belegs
// (Startbildschirm „Zuletzt hochgeladen" und Verlauf, EN-0025).

import type { QueueItem } from './queue';

const pad = (n: number) => String(n).padStart(2, '0');

/** 18.11.2026 */
export function fmtDate(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** 14:30:05 — mit Sekunden, damit sich Belege einer Serie unterscheiden lassen. */
export function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const BANK_LABEL = 'Bank / Karte (automatisch)';

/**
 * Zahlungskonto des Belegs, wie es bei der Erfassung gewählt war (EN-0024).
 * Ohne Angabe ordnet Fluke den Beleg einer Bankbuchung zu. Einträge aus
 * älteren App-Versionen kennen nur den Haken „privat bezahlt".
 */
export function paymentLabel(it: Pick<QueueItem, 'privatePaid' | 'paymentLabel'>): string {
  if (it.paymentLabel) return it.paymentLabel;
  return it.privatePaid ? 'privat bezahlt' : BANK_LABEL;
}

/** „3 Seiten" für mehrseitige Belege (EN-0023), sonst leer. */
export function pagesLabel(it: Pick<QueueItem, 'pageUris'>): string {
  const n = it.pageUris?.length ?? 0;
  return n > 1 ? `${n} Seiten` : '';
}
