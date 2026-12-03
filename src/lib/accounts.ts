// Konten je Mandant: Server-Stand mit Offline-Cache, dazu die Konten, die
// die Kundin selbst gesucht oder eingetippt hat (EN-0024, EN-0027).
//
// Belege werden oft ohne Netz fotografiert. Damit Sachkonto und Zahlungskonto
// trotzdem wählbar sind, liegt der letzte Server-Stand in AsyncStorage.
//
// „Das neue … Konto soll dann in der Kurzauswahl ergänzt werden" (EN-0027):
// Gesuchte oder eingetippte Konten merkt sich die App pro Mandant und zeigt
// sie oben in der Kurzauswahl. Nur auf diesem Gerät — der Server kennt die
// Kurzliste aus den gebuchten Belegen und lernt das Konto dort von selbst,
// sobald der Beleg gebucht ist.

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  EMPTY_BOOK,
  fetchAccountBook,
  type AccountBook,
  type IntakeAccount,
  type PaymentAccount
} from './api';

const BOOK_KEY = (clientKey: string) => `intake.accountbook.v1.${clientKey}`;
const QUICK_KEY = (clientKey: string, kind: QuickKind) => `intake.quick.${kind}.v1.${clientKey}`;
const QUICK_MAX = 8;

export type QuickKind = 'account' | 'payment';

/** Im Mandanten-Code-Modus ist client_id leer; der Code steht für genau einen Mandanten. */
export function clientKey(clientId: string): string {
  return clientId || 'token';
}

/**
 * Beim Abmelden im Code-Modus: Der nächste Code kann zu einem anderen
 * Mandanten gehören, dessen Konten nicht unter „token" stehen dürfen.
 */
export async function clearTokenAccountCache(): Promise<void> {
  await AsyncStorage.multiRemove([
    BOOK_KEY('token'),
    QUICK_KEY('token', 'account'),
    QUICK_KEY('token', 'payment')
  ]).catch(() => {});
}

export async function cachedAccountBook(clientId: string): Promise<AccountBook | null> {
  try {
    const raw = await AsyncStorage.getItem(BOOK_KEY(clientKey(clientId)));
    return raw ? ({ ...EMPTY_BOOK, ...JSON.parse(raw) } as AccountBook) : null;
  } catch {
    return null;
  }
}

/** Server-Stand holen und speichern; ohne Netz der gespeicherte Stand. */
export async function refreshAccountBook(clientId: string): Promise<AccountBook | null> {
  const fresh = await fetchAccountBook(clientId);
  if (!fresh) return cachedAccountBook(clientId);
  await AsyncStorage.setItem(BOOK_KEY(clientKey(clientId)), JSON.stringify(fresh)).catch(
    () => {}
  );
  return fresh;
}

export async function loadQuick(clientId: string, kind: QuickKind): Promise<PaymentAccount[]> {
  try {
    const raw = await AsyncStorage.getItem(QUICK_KEY(clientKey(clientId), kind));
    const list = raw ? (JSON.parse(raw) as PaymentAccount[]) : [];
    return Array.isArray(list) ? list.filter((a) => Number.isInteger(a?.account_number)) : [];
  } catch {
    return [];
  }
}

/** Konto vorne in die Kurzauswahl dieses Geräts (ohne Doppel, höchstens 8). */
export async function rememberQuick(
  clientId: string,
  kind: QuickKind,
  account: PaymentAccount
): Promise<PaymentAccount[]> {
  const current = await loadQuick(clientId, kind);
  const next = [account, ...current.filter((a) => a.account_number !== account.account_number)].slice(
    0,
    QUICK_MAX
  );
  await AsyncStorage.setItem(QUICK_KEY(clientKey(clientId), kind), JSON.stringify(next)).catch(
    () => {}
  );
  return next;
}

/** Liste ohne doppelte Kontonummern; die erste Nennung gewinnt. */
export function uniqueAccounts<T extends IntakeAccount>(...lists: T[][]): T[] {
  const seen = new Set<number>();
  const out: T[] = [];
  for (const list of lists)
    for (const a of list) {
      if (seen.has(a.account_number)) continue;
      seen.add(a.account_number);
      out.push(a);
    }
  return out;
}

export function accountText(a: Pick<IntakeAccount, 'account_number' | 'account_name'>): string {
  return `${a.account_number} ${a.account_name ?? ''}`.trim();
}

/** Suche nach Nummer oder Name, ohne Gross-/Kleinschreibung. */
export function matchesQuery(a: IntakeAccount, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    String(a.account_number).startsWith(q) || (a.account_name ?? '').toLowerCase().includes(q)
  );
}
