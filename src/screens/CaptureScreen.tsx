// Foto/PDF erfassen → JPEG (HEIC wird dabei konvertiert) + Kompression
// (kleiner = besser/billiger für die Gemini-Extraktion serverseitig) →
// Prüf-Schritt (ReceiptSheet) → in die Offline-Queue. Der Upload selbst
// passiert in queue.ts.
//
// Seit 1.0.4 (Board „Entwickler"):
//   EN-0023  mehrere Seiten pro Beleg → ein PDF (lib/pdf.ts)
//   EN-0024  Zahlungskonto statt nur „privat bezahlt"
//   EN-0027  Sachkonto aus dem ganzen Kontenplan, gilt nur für diesen Beleg
//   EN-0029  Kommentar zum Beleg
// Was davon angeboten wird, hängt an `features` vom Server (api.ts): Gegen
// einen Server ohne 0165 bleibt es bei Kurzliste und „privat bezahlt".

import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import type { ClientRow } from '../lib/supabase';
import { enqueue, subscribe, type QueueItem } from '../lib/queue';
import { EMPTY_BOOK, type AccountBook, type IntakeAccount, type PaymentAccount } from '../lib/api';
import {
  accountText,
  cachedAccountBook,
  loadQuick,
  refreshAccountBook,
  rememberQuick,
  uniqueAccounts
} from '../lib/accounts';
import { pagesToPdf } from '../lib/pdf';
import { BANK_LABEL, fmtDate, fmtTime, pagesLabel, paymentLabel } from '../lib/format';
import { colors, radius } from '../lib/theme';
import ReceiptSheet from '../components/ReceiptSheet';
import AccountPicker from '../components/AccountPicker';

// „Bank" = kein Gegenkonto, Fluke ordnet zu. „private_flag" nur für Server
// ohne counter_account (alter Haken „privat bezahlt").
type PaymentChoice =
  | { kind: 'bank' }
  | { kind: 'private_flag' }
  | { kind: 'account'; account: PaymentAccount };

type Draft = {
  mode: 'camera' | 'gallery';
  pages: string[];
  account: IntakeAccount | null;
  payment: PaymentChoice;
  comment: string;
  // Galerie: alle Bilder als Seiten EINES Belegs (EN-0023).
  asOne: boolean;
};

const BANK: PaymentChoice = { kind: 'bank' };

function newDraft(mode: Draft['mode'], payment: PaymentChoice = BANK): Draft {
  return { mode, pages: [], account: null, payment, comment: '', asOne: false };
}

function paymentText(p: PaymentChoice): string {
  if (p.kind === 'account') return accountText(p.account);
  if (p.kind === 'private_flag') return 'privat bezahlt';
  return BANK_LABEL;
}

export default function CaptureScreen({
  client,
  onChangeClient,
  onOpenQueue,
  tokenMode = false
}: {
  client: ClientRow;
  onChangeClient: () => void;
  onOpenQueue: () => void;
  tokenMode?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  // FR 21.08.2026: Mehrfachauswahl aus der Galerie — beim Stapel zeigt der
  // Spinner, der wievielte Beleg gerade verarbeitet wird.
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  // Konten des Mandanten (Server-Stand mit Offline-Cache) und die Konten,
  // die die Kundin auf diesem Gerät selbst gesucht hat.
  const [book, setBook] = useState<AccountBook>(EMPTY_BOOK);
  const [quickAcc, setQuickAcc] = useState<PaymentAccount[]>([]);
  const [quickPay, setQuickPay] = useState<PaymentAccount[]>([]);

  // Der Beleg, der gerade geprüft wird. Spiegel im Ref, weil die Kamera-
  // Schleife über mehrere await hinweg den aktuellen Stand braucht.
  const [draft, setDraftState] = useState<Draft | null>(null);
  const draftRef = useRef<Draft | null>(null);
  function setDraft(d: Draft | null) {
    draftRef.current = d;
    setDraftState(d);
  }
  const [sheetVisible, setSheetVisible] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [picker, setPicker] = useState<'account' | 'payment' | null>(null);

  // FR 11.08.2026 #23: Der Kunde sah nicht, was er hochgeladen hat — der
  // Verlauf lag hinter einer unscheinbaren Leiste. Die letzten Belege stehen
  // jetzt direkt auf dem Startbildschirm.
  const [queue, setQueue] = useState<QueueItem[]>([]);
  useEffect(() => subscribe(setQueue), []);
  const recent = queue.slice(0, 3);

  const has = (f: AccountBook['features'][number]) => book.features.includes(f);
  const counterSupported = has('counter_account');
  const commentSupported = has('comment');
  const chartSupported = has('all_accounts');

  useEffect(() => {
    let alive = true;
    setBook(EMPTY_BOOK);
    void cachedAccountBook(client.client_id).then((b) => {
      if (alive && b) setBook(b);
    });
    void refreshAccountBook(client.client_id).then((b) => {
      if (alive && b) setBook(b);
    });
    void loadQuick(client.client_id, 'account').then((l) => alive && setQuickAcc(l));
    void loadQuick(client.client_id, 'payment').then((l) => alive && setQuickPay(l));
    // Mandantenwechsel: ein offener Beleg gehört zum alten Mandanten.
    setDraft(null);
    setSheetVisible(false);
    return () => {
      alive = false;
    };
  }, [client.client_id]);

  // Ein Bild aufbereiten: lange Kante auf 2000px, JPEG q70 — reicht für
  // OCR/Gemini, konvertiert HEIC mit.
  async function prepare(asset: ImagePicker.ImagePickerAsset): Promise<string> {
    const out = await ImageManipulator.manipulateAsync(
      asset.uri,
      [{ resize: { width: 2000 } }],
      { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG }
    );
    return out.uri;
  }

  // Einen Beleg in die Queue legen: eine Seite als JPEG, mehrere als PDF.
  async function enqueueReceipt(pages: string[], d: Draft) {
    // Millisekunden, nicht nur Sekunden: bei einem Galerie-Stapel entstehen
    // mehrere Belege pro Sekunde — gleiche Dateinamen könnte der Endpoint
    // mit 409 quittieren (nicht retrybar).
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
    const multi = pages.length > 1;
    const fileUri = multi ? await pagesToPdf(pages) : pages[0];
    const p = d.payment;
    await enqueue({
      fileUri,
      fileName: `beleg_${ts}.${multi ? 'pdf' : 'jpg'}`,
      mime: multi ? 'application/pdf' : 'image/jpeg',
      clientId: client.client_id,
      clientName: client.company_name ?? client.client_id,
      accountNumber: d.account?.account_number ?? null,
      accountLabel: d.account ? accountText(d.account) : null,
      privatePaid: p.kind === 'private_flag',
      counterAccount: p.kind === 'account' ? p.account.account_number : null,
      paymentLabel: p.kind === 'bank' ? null : paymentText(p),
      comment: commentSupported ? d.comment : null,
      pageUris: multi ? pages : undefined
    });
  }

  // Beleg abschicken. Kein Bestätigungs-Dialog — der Beleg geht still in die
  // Queue; Status und Fehler stehen im Verlauf.
  async function submit(d: Draft): Promise<boolean> {
    setSheetBusy(true);
    try {
      if (d.mode === 'gallery' && !(d.asOne && d.pages.length > 1)) {
        let failed = 0;
        for (const page of d.pages) {
          try {
            await enqueueReceipt([page], d);
          } catch {
            failed += 1;
          }
        }
        if (failed > 0) {
          Alert.alert(
            'Nicht alle Bilder übernommen',
            `${d.pages.length - failed} von ${d.pages.length} Bildern sind in der Queue, ` +
              `${failed} konnten nicht verarbeitet werden.`
          );
        }
      } else {
        await enqueueReceipt(d.pages, d);
      }
      return true;
    } catch (e: any) {
      Alert.alert('Fehler', e?.message ?? 'Konnte Beleg nicht verarbeiten.');
      return false;
    } finally {
      setSheetBusy(false);
    }
  }

  // Kamera für eine (weitere) Seite öffnen. Abbrechen in der Kamera führt
  // zurück zum Prüf-Schritt, oder schliesst ihn, wenn noch keine Seite da ist.
  async function shootInto(base: Draft) {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Kamera', 'Kamerazugriff wurde verweigert.');
      return;
    }
    setSheetVisible(false);
    let next: Draft | null = base.pages.length > 0 ? base : null;
    try {
      const r = await ImagePicker.launchCameraAsync({ quality: 1, exif: false });
      if (!r.canceled && r.assets[0]) {
        setBusy(true);
        const uri = await prepare(r.assets[0]);
        next = { ...base, pages: [...base.pages, uri] };
      }
    } catch (e: any) {
      Alert.alert('Fehler', e?.message ?? 'Konnte Foto nicht verarbeiten.');
    } finally {
      setBusy(false);
    }
    setDraft(next);
    setSheetVisible(next !== null);
  }

  const shoot = () => shootInto(newDraft('camera'));

  async function onDone() {
    const d = draftRef.current;
    if (!d) return;
    if (await submit(d)) {
      setDraft(null);
      setSheetVisible(false);
    }
  }

  // „Bild ok, nächster Beleg": Sachkonto und Kommentar starten neu (EN-0027),
  // das Zahlungskonto bleibt für die Serie — wer zehn Kassenbelege
  // fotografiert, wählt „Kasse" nur einmal. Mit „fertig" ist es wieder Bank.
  async function onNextReceipt() {
    const d = draftRef.current;
    if (!d) return;
    if (await submit(d)) await shootInto(newDraft('camera', d.payment));
  }

  function onNextPage() {
    const d = draftRef.current;
    if (d) void shootInto(d);
  }

  function onRetake() {
    const d = draftRef.current;
    if (d) void shootInto({ ...d, pages: d.pages.slice(0, -1) });
  }

  function onCancel() {
    const d = draftRef.current;
    if (!d) return;
    const n = d.pages.length;
    Alert.alert(
      d.mode === 'camera' ? 'Beleg verwerfen?' : 'Auswahl verwerfen?',
      d.mode === 'camera'
        ? `${n === 1 ? 'Das Foto wird' : `Die ${n} Seiten werden`} nicht hochgeladen.`
        : 'Die ausgewählten Bilder werden nicht hochgeladen.',
      [
        { text: 'Zurück', style: 'cancel' },
        {
          text: 'Verwerfen',
          style: 'destructive',
          onPress: () => {
            setDraft(null);
            setSheetVisible(false);
          }
        }
      ]
    );
  }

  async function pick() {
    // FR 21.08.2026: mehrere Bilder auf einmal — ein Kunde hat die Belege
    // eines Monats im Album und will sie nicht einzeln antippen.
    // selectionLimit: 0 = Systemmaximum.
    const r = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: 0,
      orderedSelection: true,
      quality: 1,
      exif: false
    });
    if (r.canceled || r.assets.length === 0) return;
    // Nacheinander aufbereiten (schont den Speicher), Fehler sammeln und am
    // Ende EINMAL melden statt pro Bild.
    setBusy(true);
    setProgress({ done: 0, total: r.assets.length });
    const pages: string[] = [];
    let failed = 0;
    try {
      for (let i = 0; i < r.assets.length; i++) {
        try {
          pages.push(await prepare(r.assets[i]));
        } catch {
          failed += 1;
        }
        setProgress({ done: i + 1, total: r.assets.length });
      }
    } finally {
      setProgress(null);
      setBusy(false);
    }
    if (failed > 0) {
      Alert.alert(
        'Nicht alle Bilder übernommen',
        `${failed} von ${r.assets.length} Bildern konnten nicht verarbeitet werden.`
      );
    }
    if (pages.length === 0) return;
    setDraft({ ...newDraft('gallery'), pages });
    setSheetVisible(true);
  }

  function patchDraft(patch: Partial<Draft>) {
    const d = draftRef.current;
    if (d) setDraft({ ...d, ...patch });
  }

  // ── Auswahl-Fenster ────────────────────────────────────────────────────
  const accountQuick = uniqueAccounts(quickAcc, book.accounts);
  const paymentQuick = counterSupported ? uniqueAccounts(book.paymentAccounts, quickPay) : [];
  const payKey = (p: PaymentChoice) =>
    p.kind === 'account' ? `acc:${p.account.account_number}` : p.kind === 'private_flag' ? 'private' : 'bank';

  const pickers = draft && (
    <>
      <AccountPicker
        visible={picker === 'account'}
        title="Sachkonto wählen"
        topOptions={[{ key: 'auto', label: 'Automatisch (Fluke entscheidet)' }]}
        selectedKey={draft.account ? `acc:${draft.account.account_number}` : 'auto'}
        quick={accountQuick}
        searchable={chartSupported ? book.allAccounts : []}
        chart={chartSupported ? book.allAccounts : []}
        searchLabel="Weitere Konten suchen"
        allowManual={chartSupported}
        onPickTop={() => {
          patchDraft({ account: null });
          setPicker(null);
        }}
        onPick={(a, source) => {
          patchDraft({ account: a });
          setPicker(null);
          // EN-0027: gesuchtes oder eingetipptes Konto kommt in die Kurzauswahl.
          if (source !== 'quick')
            void rememberQuick(client.client_id, 'account', a).then(setQuickAcc);
        }}
        onClose={() => setPicker(null)}
      />
      <AccountPicker
        visible={picker === 'payment'}
        title="Bezahlt mit"
        topOptions={[
          {
            key: 'bank',
            label: BANK_LABEL,
            sub: 'Fluke ordnet den Beleg der Bank- oder Kartenzahlung zu.'
          },
          ...(counterSupported
            ? []
            : [
                {
                  key: 'private',
                  label: 'Privat bezahlt',
                  sub: 'Das Gegenkonto legt dein Treuhänder fest.'
                }
              ])
        ]}
        selectedKey={payKey(draft.payment)}
        quick={paymentQuick}
        quickTitle="Zahlungskonten"
        searchable={counterSupported ? book.paymentCandidates : []}
        chart={counterSupported ? uniqueAccounts(book.paymentCandidates, book.allAccounts) : []}
        searchLabel="Weitere Zahlungskonten suchen"
        allowManual={counterSupported}
        onPickTop={(key) => {
          patchDraft({ payment: key === 'private' ? { kind: 'private_flag' } : BANK });
          setPicker(null);
        }}
        onPick={(a, source) => {
          patchDraft({ payment: { kind: 'account', account: a } });
          setPicker(null);
          if (source !== 'quick')
            void rememberQuick(client.client_id, 'payment', a).then(setQuickPay);
        }}
        onClose={() => setPicker(null)}
      />
    </>
  );

  const sheetCommon = draft && {
    visible: sheetVisible,
    pages: draft.pages,
    busy: sheetBusy,
    accountText: draft.account ? accountText(draft.account) : 'automatisch',
    paymentText: paymentText(draft.payment),
    onOpenAccount: () => setPicker('account'),
    onOpenPayment: () => setPicker('payment'),
    commentEnabled: commentSupported,
    comment: draft.comment,
    onChangeComment: (t: string) => patchDraft({ comment: t }),
    onCancel,
    children: pickers
  };

  return (
    <View style={styles.wrap}>
      <Pressable style={styles.clientBar} onPress={onChangeClient}>
        <Text style={styles.clientLabel}>{tokenMode ? 'Angemeldet' : 'Mandant'}</Text>
        <Text style={styles.clientName}>{client.company_name ?? client.client_id}</Text>
        <Text style={styles.change}>{tokenMode ? 'abmelden ›' : 'ändern ›'}</Text>
      </Pressable>

      <ScrollView contentContainerStyle={styles.center}>
        {busy ? (
          <>
            <ActivityIndicator size="large" color={colors.accent} />
            {progress && (
              <Text style={styles.progressText}>
                Bild {progress.done + (progress.done < progress.total ? 1 : 0)} von{' '}
                {progress.total} wird verarbeitet …
              </Text>
            )}
          </>
        ) : (
          <>
            {/* FR 11.08.2026 #21 */}
            <Text style={styles.hint}>
              Bitte nur EINEN Beleg pro Foto — mehrere Belege auf einem Bild können nicht
              getrennt verarbeitet werden. Hat ein Beleg mehrere Seiten, nach dem Foto
              „nächste Seite" wählen.
            </Text>
            {/* EN-0026: Fluke erkennt doppelte Belege serverseitig. */}
            <Text style={styles.hint}>
              Es macht nichts, wenn du denselben Beleg mehrfach hochlädst.
            </Text>

            <Pressable style={styles.primary} onPress={shoot}>
              <Text style={styles.primaryText}>📷  Beleg fotografieren</Text>
            </Pressable>

            <Pressable style={styles.secondary} onPress={pick}>
              <Text style={styles.secondaryText}>Aus Galerie wählen (auch mehrere)</Text>
            </Pressable>

            {/* FR 11.08.2026 #23; EN-0025: Sekunden und Zahlungskonto je
                Beleg, alle Belege über „Alle anzeigen" im Verlauf. */}
            {recent.length > 0 && (
              <View style={styles.recentBox}>
                <View style={styles.recentHead}>
                  <Text style={styles.recentTitle}>Zuletzt hochgeladen</Text>
                  {queue.length > recent.length && (
                    <Pressable onPress={onOpenQueue} hitSlop={8}>
                      <Text style={styles.recentAll}>Alle {queue.length} anzeigen ›</Text>
                    </Pressable>
                  )}
                </View>
                {recent.map((it) => (
                  <View key={it.id} style={styles.recentRow}>
                    <Text style={styles.recentDot}>
                      {it.status === 'done' ? '✓' : it.status === 'failed' ? '✗' : '…'}
                    </Text>
                    <View style={styles.recentBody}>
                      <Text style={styles.recentText} numberOfLines={1}>
                        {fmtDate(it.createdAt)} · {fmtTime(it.createdAt)}
                        {pagesLabel(it) ? ` · ${pagesLabel(it)}` : ''}
                      </Text>
                      <Text style={styles.recentSub} numberOfLines={1}>
                        {paymentLabel(it)}
                        {it.accountLabel ? ` · ${it.accountLabel}` : ''}
                      </Text>
                      {it.comment ? (
                        <Text style={styles.recentSub} numberOfLines={1}>
                          „{it.comment}"
                        </Text>
                      ) : null}
                    </View>
                  </View>
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>

      <Pressable style={styles.queueBtn} onPress={onOpenQueue}>
        <Text style={styles.queueText}>
          Verlauf ansehen
          {(() => {
            const open = queue.filter((q) => q.status !== 'done').length;
            return open > 0 ? ` · ${open} offen` : '';
          })()}
        </Text>
      </Pressable>

      {draft && sheetCommon && (
        draft.mode === 'camera' ? (
          <ReceiptSheet
            {...sheetCommon}
            mode="camera"
            onDone={onDone}
            onNextReceipt={onNextReceipt}
            onNextPage={onNextPage}
            onRetake={onRetake}
          />
        ) : (
          <ReceiptSheet
            {...sheetCommon}
            mode="gallery"
            asOne={draft.asOne}
            onToggleAsOne={(v) => patchDraft({ asOne: v })}
            onUpload={onDone}
          />
        )
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.bg },
  clientBar: {
    backgroundColor: colors.bgSidebar,
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.border
  },
  clientLabel: { fontSize: 12, color: colors.textDim },
  clientName: { fontSize: 16, fontWeight: '700', color: colors.text },
  change: { position: 'absolute', right: 16, top: 22, color: colors.accent },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 16, padding: 24 },
  hint: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19
  },
  primary: {
    backgroundColor: colors.accent,
    paddingVertical: 20,
    paddingHorizontal: 28,
    borderRadius: radius.lg,
    width: '100%',
    alignItems: 'center'
  },
  primaryText: { color: colors.bg, fontSize: 18, fontWeight: '700' },
  progressText: { color: colors.textMuted, fontSize: 13, textAlign: 'center' },
  secondary: { paddingVertical: 12 },
  secondaryText: { color: colors.accent, fontSize: 16 },
  recentBox: {
    width: '100%',
    backgroundColor: colors.bgPanel,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 6
  },
  recentHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12
  },
  recentTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
  recentAll: { color: colors.accent, fontSize: 13 },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recentDot: { color: colors.textMuted, fontSize: 14, width: 16 },
  recentBody: { flex: 1 },
  recentText: { color: colors.textMuted, fontSize: 13 },
  recentSub: { color: colors.textDim, fontSize: 12 },
  queueBtn: {
    padding: 18,
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.bgSidebar
  },
  queueText: { color: colors.accent, fontSize: 15, fontWeight: '600' }
});
