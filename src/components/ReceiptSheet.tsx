// Prüf-Schritt nach dem Fotografieren bzw. nach der Galerie-Auswahl.
//
// EN-0023: Nach jedem Foto fragt die App, wie es weitergeht — „Bild ok,
// fertig", „Bild ok, nächster Beleg", „Bild ok, nächste Seite vom gleichen
// Beleg", „Bild nicht ok, wiederholen". Das ersetzt die stille Serie aus
// FR 11.08.2026 #22 (Kamera ging nach jedem Bild sofort wieder auf): Ohne
// Zwischenschritt gibt es keinen Ort, eine zweite Seite anzuhängen. „Nächster
// Beleg" ist die Serie mit einem Tippen.
//
// Hier wählt die Kundin auch Sachkonto, Zahlungskonto und Kommentar — für
// genau diesen Beleg (EN-0027: „gilt immer nur für den aktuellen Beleg").

import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native';
import { bottomInset, colors, radius } from '../lib/theme';

export const COMMENT_MAX = 500;

type Common = {
  visible: boolean;
  pages: string[];
  busy: boolean;
  accountText: string;
  paymentText: string;
  onOpenAccount: () => void;
  onOpenPayment: () => void;
  commentEnabled: boolean;
  comment: string;
  onChangeComment: (t: string) => void;
  onCancel: () => void;
  /** Auswahl-Fenster (Konten), damit sie über diesem Modal liegen. */
  children?: ReactNode;
};

type CameraProps = Common & {
  mode: 'camera';
  onDone: () => void;
  onNextReceipt: () => void;
  onNextPage: () => void;
  onRetake: () => void;
};

type GalleryProps = Common & {
  mode: 'gallery';
  asOne: boolean;
  onToggleAsOne: (v: boolean) => void;
  onUpload: () => void;
};

export default function ReceiptSheet(props: CameraProps | GalleryProps) {
  const { pages, busy } = props;
  const last = pages[pages.length - 1];
  const many = pages.length > 1;
  const gallery = props.mode === 'gallery';

  const title = gallery
    ? many
      ? `${pages.length} Bilder ausgewählt`
      : '1 Bild ausgewählt'
    : many
      ? `Beleg prüfen · Seite ${pages.length}`
      : 'Beleg prüfen';

  const scope = gallery
    ? many && !props.asOne
      ? `Gilt für alle ${pages.length} Belege dieser Auswahl.`
      : 'Gilt nur für diesen Beleg.'
    : 'Gilt nur für diesen Beleg. Der nächste startet wieder automatisch.';

  return (
    <Modal visible={props.visible} animationType="slide" onRequestClose={props.onCancel}>
      <View style={styles.wrap}>
        <Text style={styles.title}>{title}</Text>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {last ? <Image source={{ uri: last }} style={styles.photo} resizeMode="contain" /> : null}
          {many && (
            <ScrollView horizontal contentContainerStyle={styles.strip}>
              {pages.map((p, i) => (
                <View key={p} style={styles.stripItem}>
                  <Image source={{ uri: p }} style={styles.thumb} resizeMode="cover" />
                  <Text style={styles.thumbLabel}>{gallery ? i + 1 : `S. ${i + 1}`}</Text>
                </View>
              ))}
            </ScrollView>
          )}

          {gallery && many && (
            <View style={styles.toggleRow}>
              <Text style={styles.toggleText}>Alle Bilder sind Seiten EINES Belegs</Text>
              <Switch
                value={props.asOne}
                onValueChange={props.onToggleAsOne}
                trackColor={{ true: colors.accent, false: colors.borderStrong }}
              />
            </View>
          )}

          <View style={styles.box}>
            <Pressable style={styles.optRow} onPress={props.onOpenAccount}>
              <Text style={styles.optLabel}>Sachkonto</Text>
              <Text style={styles.optValue} numberOfLines={1}>
                {props.accountText} ›
              </Text>
            </Pressable>
            <Pressable style={styles.optRow} onPress={props.onOpenPayment}>
              <Text style={styles.optLabel}>Bezahlt mit</Text>
              <Text style={styles.optValue} numberOfLines={1}>
                {props.paymentText} ›
              </Text>
            </Pressable>
            {props.commentEnabled && (
              <>
                <Text style={[styles.optLabel, styles.commentLabel]}>Kommentar (optional)</Text>
                <TextInput
                  style={styles.comment}
                  value={props.comment}
                  onChangeText={props.onChangeComment}
                  placeholder="z. B. Mitarbeiteressen, neues Firmenfahrzeug"
                  placeholderTextColor={colors.textDim}
                  multiline
                  maxLength={COMMENT_MAX}
                />
                {/* EN-0029: Diktieren übernimmt die Tastatur (Gboard, iOS) —
                    ohne eigenes Spracherkennungs-Modul. */}
                <Text style={styles.hint}>
                  🎤 Diktieren: auf der Tastatur das Mikrofon antippen.
                </Text>
              </>
            )}
            <Text style={styles.hint}>{scope}</Text>
          </View>

          {busy ? (
            <ActivityIndicator size="large" color={colors.accent} style={styles.busy} />
          ) : props.mode === 'camera' ? (
            <View style={styles.actions}>
              <Pressable style={styles.primary} onPress={props.onDone}>
                <Text style={styles.primaryText}>✓  Bild ok, fertig</Text>
              </Pressable>
              <Pressable style={styles.secondary} onPress={props.onNextReceipt}>
                <Text style={styles.secondaryText}>Bild ok, nächster Beleg  ›</Text>
              </Pressable>
              <Pressable style={styles.secondary} onPress={props.onNextPage}>
                <Text style={styles.secondaryText}>+  Bild ok, nächste Seite vom gleichen Beleg</Text>
              </Pressable>
              <Pressable style={styles.secondary} onPress={props.onRetake}>
                <Text style={styles.secondaryText}>↺  Bild nicht ok, wiederholen</Text>
              </Pressable>
              <Pressable style={styles.cancel} onPress={props.onCancel}>
                <Text style={styles.cancelText}>Beleg verwerfen</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.actions}>
              <Pressable style={styles.primary} onPress={props.onUpload}>
                <Text style={styles.primaryText}>
                  {many && !props.asOne ? `${pages.length} Belege hochladen` : 'Beleg hochladen'}
                </Text>
              </Pressable>
              <Pressable style={styles.cancel} onPress={props.onCancel}>
                <Text style={styles.cancelText}>Abbrechen</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
        {props.children}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: colors.bg, paddingBottom: bottomInset },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
    padding: 16,
    backgroundColor: colors.bgSidebar,
    borderBottomWidth: 1,
    borderBottomColor: colors.border
  },
  content: { padding: 16, gap: 14 },
  photo: {
    width: '100%',
    height: 280,
    borderRadius: radius.md,
    backgroundColor: colors.bgInput
  },
  strip: { gap: 8 },
  stripItem: { alignItems: 'center', gap: 2 },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border
  },
  thumbLabel: { color: colors.textDim, fontSize: 11 },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: colors.bgPanel,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12
  },
  toggleText: { color: colors.text, fontSize: 14, flex: 1 },
  box: {
    backgroundColor: colors.bgPanel,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 6
  },
  optRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    gap: 12
  },
  optLabel: { color: colors.textMuted, fontSize: 14 },
  optValue: { color: colors.accent, fontSize: 14, flexShrink: 1, textAlign: 'right' },
  commentLabel: { marginTop: 6 },
  comment: {
    minHeight: 60,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgInput,
    color: colors.text,
    fontSize: 15,
    textAlignVertical: 'top'
  },
  hint: { color: colors.textDim, fontSize: 12, lineHeight: 17 },
  busy: { marginVertical: 24 },
  actions: { gap: 10 },
  primary: {
    backgroundColor: colors.accent,
    paddingVertical: 16,
    borderRadius: radius.lg,
    alignItems: 'center'
  },
  primaryText: { color: colors.bg, fontSize: 17, fontWeight: '700' },
  secondary: {
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bgPanel,
    alignItems: 'center'
  },
  secondaryText: { color: colors.accent, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  cancel: { paddingVertical: 14, alignItems: 'center' },
  cancelText: { color: colors.textMuted, fontSize: 14 }
});
