// Auswahl eines Kontos als Bottom-Sheet: feste Optionen oben (z. B.
// „Automatisch"), dann die Kurzauswahl, dann „weitere Konten suchen" mit
// Suche über Nummer und Name und manueller Nummer (EN-0024, EN-0027).
//
// Eine eingetippte Nummer wird gegen den Kontenplan geprüft, sobald die App
// ihn kennt: Ein Konto, das es nicht gibt, lehnt sie sofort ab, statt den
// Beleg damit hochzuladen. Ohne Kontenplan (alter Server, nie online gewesen)
// geht die Nummer so durch; der Server meldet sie dann im Verlauf.

import { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import type { IntakeAccount, PaymentAccount } from '../lib/api';
import { matchesQuery } from '../lib/accounts';
import { bottomInset, colors, radius } from '../lib/theme';

export type TopOption = { key: string; label: string; sub?: string };

const MAX_HITS = 60;

export default function AccountPicker({
  visible,
  title,
  topOptions,
  selectedKey,
  quick,
  quickTitle = 'Kurzauswahl',
  searchable,
  chart,
  searchLabel,
  allowManual,
  onPickTop,
  onPick,
  onClose
}: {
  visible: boolean;
  title: string;
  topOptions: TopOption[];
  /** Schlüssel der gewählten festen Option oder `acc:<nummer>`. */
  selectedKey: string | null;
  quick: PaymentAccount[];
  quickTitle?: string;
  /** Liste für die Suche; leer = keine Suche anbieten. */
  searchable: IntakeAccount[];
  /**
   * Kontenplan, gegen den eine eingetippte Nummer geprüft wird. Leer = nicht
   * bekannt; dann geht die Nummer ungeprüft durch (Server prüft).
   */
  chart: IntakeAccount[];
  searchLabel: string;
  allowManual: boolean;
  onPickTop: (key: string) => void;
  onPick: (account: PaymentAccount, source: 'quick' | 'search' | 'manual') => void;
  onClose: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible) {
      setSearching(false);
      setQuery('');
    }
  }, [visible]);

  const hits = useMemo(
    () => searchable.filter((a) => matchesQuery(a, query)).slice(0, MAX_HITS),
    [searchable, query]
  );

  // Manuelle Nummer: nur Ziffern, 3–6 Stellen (KMU-Kontenplan: vierstellig).
  const typed = /^\d{3,6}$/.test(query.trim()) ? parseInt(query.trim(), 10) : null;
  const chartKnown = chart.length > 0;
  const inHits = typed !== null && hits.some((a) => a.account_number === typed);
  // Im Kontenplan, aber nicht in der Suchliste (z. B. ein Zahlungskonto
  // ausserhalb von 10xx/2xxx): als eigene Zeile anbieten.
  const inChart = typed !== null ? chart.find((a) => a.account_number === typed) : undefined;

  const canSearch = searchable.length > 0 || allowManual;

  function close() {
    onClose();
  }

  const isSel = (n: number) => selectedKey === `acc:${n}`;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={close}>
      <View style={styles.wrap}>
        <View style={styles.card}>
          <Text style={styles.title}>{searching ? searchLabel : title}</Text>

          {searching ? (
            <>
              <TextInput
                style={styles.input}
                value={query}
                onChangeText={setQuery}
                placeholder={chartKnown ? 'Nummer oder Name, z. B. 6500 oder Büro' : 'Kontonummer'}
                placeholderTextColor={colors.textDim}
                autoFocus
                autoCorrect={false}
                keyboardType={chartKnown ? 'default' : 'number-pad'}
              />
              {typed !== null && !inHits && allowManual && inChart && (
                <Pressable style={styles.row} onPress={() => onPick(inChart, 'manual')}>
                  <Text style={styles.num}>{inChart.account_number}</Text>
                  <Text style={styles.name} numberOfLines={1}>
                    {inChart.account_name ?? ''}
                  </Text>
                </Pressable>
              )}
              {typed !== null && chartKnown && !inChart && (
                <Text style={styles.error}>
                  Konto {typed} gibt es im Kontenplan nicht. Bitte Nummer prüfen.
                </Text>
              )}
              {typed !== null && !chartKnown && allowManual && (
                <Pressable
                  style={styles.row}
                  onPress={() => onPick({ account_number: typed, account_name: null }, 'manual')}
                >
                  <Text style={styles.num}>{typed}</Text>
                  <Text style={styles.name}>Diese Nummer verwenden</Text>
                </Pressable>
              )}
              <FlatList
                style={styles.list}
                data={hits}
                keyExtractor={(a) => String(a.account_number)}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => (
                  <Pressable style={styles.row} onPress={() => onPick(item, 'search')}>
                    <Text style={styles.num}>{item.account_number}</Text>
                    <Text style={styles.name} numberOfLines={1}>
                      {item.account_name ?? ''}
                    </Text>
                  </Pressable>
                )}
                ListEmptyComponent={
                  chartKnown ? <Text style={styles.empty}>Kein Konto gefunden.</Text> : null
                }
              />
              <Pressable style={styles.close} onPress={() => setSearching(false)}>
                <Text style={styles.closeText}>‹ Zurück</Text>
              </Pressable>
            </>
          ) : (
            <>
              <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
                {topOptions.map((o) => (
                  <Pressable key={o.key} style={styles.row} onPress={() => onPickTop(o.key)}>
                    <View style={styles.body}>
                      <Text style={[styles.name, selectedKey === o.key && styles.sel]}>
                        {selectedKey === o.key ? '✓ ' : ''}
                        {o.label}
                      </Text>
                      {o.sub ? <Text style={styles.sub}>{o.sub}</Text> : null}
                    </View>
                  </Pressable>
                ))}
                {quick.length > 0 && <Text style={styles.section}>{quickTitle}</Text>}
                {quick.map((a) => (
                  <Pressable
                    key={a.account_number}
                    style={styles.row}
                    onPress={() => onPick(a, 'quick')}
                  >
                    <Text style={[styles.num, isSel(a.account_number) && styles.sel]}>
                      {a.account_number}
                    </Text>
                    <Text
                      style={[styles.name, isSel(a.account_number) && styles.sel]}
                      numberOfLines={1}
                    >
                      {isSel(a.account_number) ? '✓ ' : ''}
                      {a.account_name ?? ''}
                    </Text>
                  </Pressable>
                ))}
                {canSearch && (
                  <Pressable style={styles.row} onPress={() => setSearching(true)}>
                    <Text style={styles.search}>🔍  {searchLabel} …</Text>
                  </Pressable>
                )}
              </ScrollView>
              <Pressable style={styles.close} onPress={close}>
                <Text style={styles.closeText}>Abbrechen</Text>
              </Pressable>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

export function selectedKeyFor(account: IntakeAccount | null, fallback: string): string {
  return account ? `acc:${account.account_number}` : fallback;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  card: {
    backgroundColor: colors.bgPanel,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: 16,
    // EN-0022: Das Modal liegt ausserhalb von App.tsx, braucht den Rand selbst.
    paddingBottom: bottomInset,
    maxHeight: '85%'
  },
  title: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
    paddingHorizontal: 18,
    paddingBottom: 10
  },
  input: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgInput,
    color: colors.text,
    fontSize: 15
  },
  error: { color: colors.danger, fontSize: 13, paddingHorizontal: 18, paddingBottom: 8 },
  list: { paddingHorizontal: 8 },
  section: {
    color: colors.textDim,
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 4,
    textTransform: 'uppercase'
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border
  },
  body: { flex: 1 },
  num: { color: colors.accent, fontSize: 15, fontWeight: '700', width: 56 },
  name: { color: colors.text, fontSize: 15, flex: 1 },
  sub: { color: colors.textDim, fontSize: 12, marginTop: 2 },
  sel: { color: colors.success },
  search: { color: colors.accent, fontSize: 15, fontWeight: '600' },
  empty: { color: colors.textMuted, fontSize: 14, padding: 16, textAlign: 'center' },
  close: { padding: 18, alignItems: 'center' },
  closeText: { color: colors.textMuted, fontSize: 15, fontWeight: '600' }
});
