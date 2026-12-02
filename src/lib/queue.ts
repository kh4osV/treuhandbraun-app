// Offline-Queue + Retry. Belege werden oft ohne Netz fotografiert —
// jeder Upload geht zuerst in eine persistente Queue (AsyncStorage),
// ein Prozessor arbeitet sie ab, sobald Netz da ist.
//
// Die Bilddatei wird vorher ins documentDirectory kopiert, damit sie
// einen App-Neustart / Cache-Clear überlebt.

import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
// SDK 55: documentDirectory/copyAsync/… leben in /legacy.
import * as FileSystem from 'expo-file-system/legacy';
import { uploadReceipt } from './api';

const STORE_KEY = 'intake.queue.v1';
const QUEUE_DIR = `${FileSystem.documentDirectory}intake-queue/`;

export type QueueStatus = 'pending' | 'uploading' | 'done' | 'failed';

export type QueueItem = {
  id: string;
  fileUri: string; // stabile Kopie in QUEUE_DIR
  fileName: string;
  mime: string;
  clientId: string;
  clientName: string;
  createdAt: number;
  attempts: number;
  status: QueueStatus;
  lastError?: string;
  remotePath?: string;
  // Kontovorgaben aus der Erfassung (FR 06.08.2026 #19/#20). Optional —
  // Einträge aus älteren App-Versionen haben sie nicht.
  accountNumber?: number | null;
  accountLabel?: string | null;
  privatePaid?: boolean;
  // EN-0024: Zahlungskonto und seine Beschriftung für den Verlauf.
  counterAccount?: number | null;
  paymentLabel?: string | null;
  // EN-0029: Kommentar der Kundin.
  comment?: string | null;
  // EN-0023: Seiten eines mehrseitigen Belegs (JPEG-Kopien für die Vorschau;
  // hochgeladen wird das PDF in fileUri). Fehlt bei einseitigen Belegen.
  pageUris?: string[];
  // Datei ist angekommen, eine Vorgabe aber nicht (z. B. unbekanntes Konto).
  hintError?: string | null;
};

type Listener = (items: QueueItem[]) => void;
const listeners = new Set<Listener>();
let items: QueueItem[] = [];
let loaded = false;
let draining = false;

function emit() {
  for (const l of listeners) l([...items]);
}

export function subscribe(l: Listener): () => void {
  listeners.add(l);
  l([...items]);
  return () => listeners.delete(l);
}

async function persist() {
  await AsyncStorage.setItem(STORE_KEY, JSON.stringify(items));
}

export async function loadQueue(): Promise<void> {
  if (loaded) return;
  await FileSystem.makeDirectoryAsync(QUEUE_DIR, { intermediates: true }).catch(() => {});
  const raw = await AsyncStorage.getItem(STORE_KEY);
  items = raw ? (JSON.parse(raw) as QueueItem[]) : [];
  // Hängengebliebene "uploading" beim Start zurücksetzen.
  for (const it of items) if (it.status === 'uploading') it.status = 'pending';
  loaded = true;
  emit();
}

export async function enqueue(src: {
  fileUri: string;
  fileName: string;
  mime: string;
  clientId: string;
  clientName: string;
  accountNumber?: number | null;
  accountLabel?: string | null;
  privatePaid?: boolean;
  counterAccount?: number | null;
  paymentLabel?: string | null;
  comment?: string | null;
  pageUris?: string[];
}): Promise<void> {
  await loadQueue();
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dest = `${QUEUE_DIR}${id}_${src.fileName}`;
  await FileSystem.copyAsync({ from: src.fileUri, to: dest });
  // Seiten eines PDFs als Bilder behalten — der Verlauf kann kein PDF zeigen.
  let pageUris: string[] | undefined;
  if (src.pageUris && src.pageUris.length > 1) {
    pageUris = [];
    for (let i = 0; i < src.pageUris.length; i++) {
      const pageDest = `${QUEUE_DIR}${id}_seite${i + 1}.jpg`;
      await FileSystem.copyAsync({ from: src.pageUris[i], to: pageDest });
      pageUris.push(pageDest);
    }
  }

  items.unshift({
    id,
    fileUri: dest,
    fileName: src.fileName,
    mime: src.mime,
    clientId: src.clientId,
    clientName: src.clientName,
    createdAt: Date.now(),
    attempts: 0,
    status: 'pending',
    accountNumber: src.accountNumber ?? null,
    accountLabel: src.accountLabel ?? null,
    privatePaid: src.privatePaid === true,
    counterAccount: src.counterAccount ?? null,
    paymentLabel: src.paymentLabel ?? null,
    comment: src.comment?.trim() || null,
    ...(pageUris ? { pageUris } : {})
  });
  await persist();
  emit();
  void drain();
}

// Belege, die seit über `maxAgeMs` (Default 24 h) erfasst, aber noch
// nicht hochgeladen sind (alles ausser "done"). Wird beim App-Start
// genutzt, um den Nutzer auf hängende Uploads hinzuweisen.
const STALE_MS = 24 * 60 * 60 * 1000;

export function staleItems(maxAgeMs: number = STALE_MS): QueueItem[] {
  const cutoff = Date.now() - maxAgeMs;
  return items.filter((it) => it.status !== 'done' && it.createdAt < cutoff);
}

export async function retryItem(id: string): Promise<void> {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  it.status = 'pending';
  it.lastError = undefined;
  await persist();
  emit();
  void drain();
}

/** Alle Dateien eines Eintrags: hochgeladene Datei plus Seitenbilder. */
function filesOf(it: QueueItem): string[] {
  return [it.fileUri, ...(it.pageUris ?? [])];
}

async function deleteFiles(it: QueueItem): Promise<void> {
  for (const uri of filesOf(it))
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
}

/** Bild für Vorschau und Thumbnail: erste Seite, sonst die Datei selbst. */
export function previewUri(it: QueueItem): string {
  return it.pageUris?.[0] ?? it.fileUri;
}

export async function removeItem(id: string): Promise<void> {
  const it = items.find((x) => x.id === id);
  if (it) await deleteFiles(it);
  items = items.filter((x) => x.id !== id);
  await persist();
  emit();
}

export async function clearDone(): Promise<void> {
  const done = items.filter((x) => x.status === 'done');
  for (const it of done) await deleteFiles(it);
  items = items.filter((x) => x.status !== 'done');
  await persist();
  emit();
}

// Sequentiell abarbeiten — eine Datei nach der anderen, kein Hammer
// gegen den Endpoint, klar nachvollziehbare Reihenfolge.
export async function drain(): Promise<void> {
  if (draining) return;
  await loadQueue();

  const net = await NetInfo.fetch();
  if (!net.isConnected) return;

  draining = true;
  try {
    for (const it of items) {
      if (it.status !== 'pending') continue;
      it.status = 'uploading';
      it.attempts += 1;
      emit();

      const res = await uploadReceipt({
        fileUri: it.fileUri,
        fileName: it.fileName,
        mime: it.mime,
        clientId: it.clientId,
        accountNumber: it.accountNumber ?? null,
        privatePaid: it.privatePaid === true,
        counterAccount: it.counterAccount ?? null,
        comment: it.comment ?? null
      });

      if (res.ok) {
        it.status = 'done';
        it.remotePath = res.path;
        it.lastError = undefined;
        it.hintError = res.hintError;
      } else if (res.retryable) {
        it.status = 'pending'; // beim nächsten drain erneut
        it.lastError = res.error;
        await persist();
        emit();
        break; // Netz/Server-Problem → Rest später
      } else {
        it.status = 'failed'; // 400/401/403/409 — manueller Eingriff
        it.lastError = `${res.status}: ${res.error}`;
      }
      await persist();
      emit();
    }
  } finally {
    draining = false;
  }
}

// Wieder online → automatisch weitermachen.
NetInfo.addEventListener((s) => {
  if (s.isConnected) void drain();
});
