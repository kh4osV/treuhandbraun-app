// EN-0023: Mehrseitige Belege. Die Seiten (fertig aufbereitete JPEGs) werden
// auf dem Gerät zu EINEM PDF zusammengesetzt. Der Upload-Endpoint nimmt PDFs
// schon immer an. Ob ein PDF ein oder mehrere Belege enthält, entscheidet die
// Extraktion in Fluke (RECEIPTS_PROMPT, page_start/page_end); eine Rechnung
// über mehrere Seiten erkennt sie als einen Beleg. Die Angabe der Kundin
// „das ist ein Beleg" geht bisher nicht mit — das wäre eine Server-Änderung.
//
// expo-print rendert dazu ein HTML mit einer Seite pro Bild (A4 hoch, 72 dpi).
// Die Bilder gehen als data:-URL hinein; bei 2000 px / q70 sind das je
// Seite ein paar hundert KB, auch zehn Seiten bleiben weit unter dem
// 20-MB-Limit des Endpoints.

import * as Print from 'expo-print';
// SDK 55: readAsStringAsync/EncodingType leben in /legacy.
import * as FileSystem from 'expo-file-system/legacy';

const A4_WIDTH = 595;
const A4_HEIGHT = 842;

export async function pagesToPdf(jpegUris: string[]): Promise<string> {
  if (jpegUris.length === 0) throw new Error('Keine Seiten');
  const images = await Promise.all(
    jpegUris.map((uri) =>
      FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 })
    )
  );
  const pages = images
    .map(
      (b64, i) =>
        `<div class="page${i === images.length - 1 ? ' last' : ''}">` +
        `<img src="data:image/jpeg;base64,${b64}" /></div>`
    )
    .join('');
  const html =
    '<!DOCTYPE html><html><head><meta charset="utf-8" /><style>' +
    '@page { size: A4; margin: 0; }' +
    'html, body { margin: 0; padding: 0; }' +
    `.page { width: ${A4_WIDTH}px; height: ${A4_HEIGHT}px; display: flex;` +
    ' align-items: center; justify-content: center; page-break-after: always; }' +
    '.page.last { page-break-after: auto; }' +
    '.page img { max-width: 100%; max-height: 100%; object-fit: contain; }' +
    `</style></head><body>${pages}</body></html>`;

  const { uri } = await Print.printToFileAsync({
    html,
    width: A4_WIDTH,
    height: A4_HEIGHT,
    margins: { left: 0, top: 0, right: 0, bottom: 0 }
  });
  return uri;
}
