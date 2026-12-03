// Upload-Client gegen /api/intake/upload.
//
// Der Endpoint erwartet die Datei als ROHEN Body (CSRF-Grund, siehe
// docs/mobile-intake.md im Web-Repo) — NICHT multipart. Expos
// FileSystem.uploadAsync mit BINARY_CONTENT macht genau das: der
// Datei-Inhalt IST der Request-Body, Metadaten gehen als Query-Param,
// Auth als Bearer-Header.

// SDK 55: uploadAsync/FileSystemUploadType leben in /legacy.
import * as FileSystem from 'expo-file-system/legacy';
import { ACCOUNTS_ENDPOINT, UPLOAD_ENDPOINT } from './config';
import { currentAccessToken } from './supabase';
import { getTokenAsync } from './token';

export type UploadInput = {
  fileUri: string;
  fileName: string;
  mime: string;
  clientId: string;
  // FR 06.08.2026 #20: selbst gewähltes Sachkonto — überschreibt Regel und KI.
  accountNumber?: number | null;
  // FR 06.08.2026 #19: privat/bar bezahlt → Gegenkonto statt Bank. Welches
  // Konto das ist, entscheidet der Treuhänder pro Mandant in Fluke; die App
  // schickt nur den Haken. Nur noch für Server ohne `counter_account`.
  privatePaid?: boolean;
  // EN-0024: Zahlungskonto (Kasse, Darlehen, Privat …). Nie ein Bankkonto —
  // „Bank" heisst: weglassen, Fluke ordnet den Beleg einer Bankbuchung zu.
  counterAccount?: number | null;
  // EN-0029: Kommentar der Kundin, hilft Regeln und KI beim Sachkonto.
  comment?: string | null;
};

export type IntakeAccount = { account_number: number; account_name: string | null };
export type PaymentKind = 'kasse' | 'darlehen' | 'privat';
export type PaymentAccount = IntakeAccount & { kind?: PaymentKind };

/** Was der Server über Sachkonto + „privat bezahlt" hinaus annimmt (0165). */
export type IntakeFeature = 'counter_account' | 'comment' | 'all_accounts';

export type AccountBook = {
  /** Kurzliste: die Konten, die der Mandant am häufigsten benutzt. */
  accounts: IntakeAccount[];
  /** Ganzer Kontenplan ohne Bankkonten (EN-0027). Leer bei älteren Servern. */
  allAccounts: IntakeAccount[];
  /** Zahlungskonten aus dem Einrichtungsassistenten (EN-0024). */
  paymentAccounts: PaymentAccount[];
  /** Mögliche Zahlungskonten aus dem Kontenplan, für die Suche. */
  paymentCandidates: IntakeAccount[];
  privateCounterAccount: number | null;
  features: IntakeFeature[];
};

export const EMPTY_BOOK: AccountBook = {
  accounts: [],
  allAccounts: [],
  paymentAccounts: [],
  paymentCandidates: [],
  privateCounterAccount: null,
  features: []
};

function accountList(raw: unknown): IntakeAccount[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a) => a && Number.isInteger(a.account_number))
    .map((a) => ({
      account_number: a.account_number as number,
      account_name: typeof a.account_name === 'string' ? a.account_name : null,
      ...(a.kind === 'kasse' || a.kind === 'darlehen' || a.kind === 'privat'
        ? { kind: a.kind as PaymentKind }
        : {})
    }));
}

/**
 * Konten für Sachkonto- und Zahlungskonto-Auswahl. `full=1` liefert ab
 * Server 0165 den ganzen Kontenplan und die Zahlungskonten; ein älterer
 * Server ignoriert den Parameter und schickt nur die Kurzliste. Was der
 * Server kann, steht in `features` — die App bietet nur das an.
 *
 * null = nicht erreichbar (kein Netz, Fehler). Der Aufrufer nimmt dann den
 * zuletzt gespeicherten Stand (accounts.ts).
 */
export async function fetchAccountBook(clientId: string): Promise<AccountBook | null> {
  const token = (await getTokenAsync()) ?? (await currentAccessToken());
  if (!token) return null;
  try {
    const res = await fetch(
      `${ACCOUNTS_ENDPOINT}?${new URLSearchParams({ client_id: clientId, full: '1' }).toString()}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) return null;
    const body = await res.json();
    const features = Array.isArray(body?.features)
      ? (body.features.filter((f: unknown) => typeof f === 'string') as IntakeFeature[])
      : [];
    return {
      accounts: accountList(body?.accounts),
      allAccounts: accountList(body?.all_accounts),
      paymentAccounts: accountList(body?.payment_accounts),
      paymentCandidates: accountList(body?.payment_candidates),
      privateCounterAccount: Number.isInteger(body?.private_counter_account)
        ? (body.private_counter_account as number)
        : null,
      features
    };
  } catch {
    return null;
  }
}

export type TokenCheck =
  | { ok: true; clientId: string }
  | { ok: false; reason: 'invalid' | 'unreachable'; error: string };

/**
 * Prüft einen Mandanten-Code am Server. Der Login prüfte früher nur das
 * Prefix — ein unbekannter oder widerrufener Code (oder ein Prod-Code in einem
 * Dev-Build) fiel erst beim Upload auf, als 401 im Verlauf, und kein Beleg kam
 * an. /api/intake/accounts nimmt dieselbe Auth wie der Upload und liefert den
 * client_id aus dem Token, ohne etwas zu schreiben.
 *
 * "invalid" nur bei 401/403 — das ist eine klare Absage. Alles andere
 * (kein Netz, 5xx, unerwartete Antwort) ist "unreachable": der Code ist dann
 * weder bestätigt noch abgelehnt.
 */
export async function verifyMandantToken(token: string): Promise<TokenCheck> {
  try {
    const res = await fetch(`${ACCOUNTS_ENDPOINT}?limit=1`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: 'invalid', error: `HTTP ${res.status}` };
    }
    if (!res.ok) return { ok: false, reason: 'unreachable', error: `HTTP ${res.status}` };
    const body = await res.json();
    if (typeof body?.client_id !== 'string' || !body.client_id) {
      return { ok: false, reason: 'unreachable', error: 'unerwartete Antwort' };
    }
    return { ok: true, clientId: body.client_id };
  } catch (e: any) {
    return { ok: false, reason: 'unreachable', error: e?.message ?? 'Netzwerkfehler' };
  }
}

export type UploadResult =
  // hintError: Datei ist angekommen, aber eine Vorgabe (Konto, Kommentar)
  // nicht — z. B. ein Konto, das es im Kontenplan nicht gibt (EN-0027).
  | { ok: true; path: string; hintError: string | null }
  | { ok: false; status: number; error: string; retryable: boolean };

// 401/403/400/409 sind dauerhaft (kein Retry); Netzfehler/5xx schon.
function isRetryable(status: number): boolean {
  return status === 0 || status === 429 || (status >= 500 && status <= 599);
}

export async function uploadReceipt(input: UploadInput): Promise<UploadResult> {
  // Mandanten-Token hat Vorrang (Phase 2): der Endpoint leitet den
  // client_id daraus ab. Sonst das Supabase-Access-Token des Team-Users.
  const mandantToken = await getTokenAsync();
  const token = mandantToken ?? (await currentAccessToken());
  if (!token) {
    return { ok: false, status: 401, error: 'Nicht angemeldet', retryable: false };
  }

  const params: Record<string, string> = {
    client_id: input.clientId,
    filename: input.fileName
  };
  // Kontovorgaben nur mitschicken, wenn wirklich gewählt — ein leerer
  // Parameter würde serverseitig nur zu einem stillen null werden.
  if (input.accountNumber != null) params.account_number = String(input.accountNumber);
  if (input.counterAccount != null) params.counter_account = String(input.counterAccount);
  else if (input.privatePaid) params.private_paid = '1';
  const comment = (input.comment ?? '').trim();
  if (comment) params.comment = comment.slice(0, 1000);
  const qs = new URLSearchParams(params).toString();

  try {
    const res = await FileSystem.uploadAsync(`${UPLOAD_ENDPOINT}?${qs}`, input.fileUri, {
      httpMethod: 'POST',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': input.mime
      }
    });

    let parsed: any = {};
    try {
      parsed = res.body ? JSON.parse(res.body) : {};
    } catch {
      parsed = { error: res.body?.slice(0, 200) || 'unbekannte Antwort' };
    }

    if (res.status === 200 && parsed.ok) {
      return {
        ok: true,
        path: parsed.path as string,
        hintError: typeof parsed.hint_error === 'string' ? parsed.hint_error : null
      };
    }
    // Ein nacktes "unauthorized" im Verlauf sagt der Kundin nicht, was zu tun ist.
    if (res.status === 401 && mandantToken) {
      return {
        ok: false,
        status: 401,
        error: 'Code ungültig oder widerrufen. Bitte abmelden und mit einem neuen Code anmelden.',
        retryable: false
      };
    }
    return {
      ok: false,
      status: res.status,
      error: parsed.error ?? `HTTP ${res.status}`,
      retryable: isRetryable(res.status)
    };
  } catch (e: any) {
    // Netzwerk weg / Timeout → retrybar (Offline-Queue greift).
    return {
      ok: false,
      status: 0,
      error: e?.message ?? 'Netzwerkfehler',
      retryable: true
    };
  }
}
