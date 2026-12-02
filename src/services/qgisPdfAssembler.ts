import { getFontEmbedCSS, toCanvas } from 'html-to-image';
import { PDFDocument } from 'pdf-lib';

// Matches ReportBook cover & CustomMapProductionReport landscape ratio (1122x885 px -> pt)
const PAGE_WIDTH_PT = 841.5;
const PAGE_HEIGHT_PT = 663.75;

export interface QgisZonePreset {
  id: 'almaty' | 'zhezqazgan' | 'uzbekistan' | 'el_bnoud' | 'auto' | 'custom';
  label: string;
  labelAr: string;
  category: 'almaty' | 'zhezqazgan' | 'custom';
  coverTitle: string;
  regionHint?: string;
}

export const QGIS_ZONE_PRESETS: QgisZonePreset[] = [
  {
    id: 'almaty',
    label: 'Almaty Zone',
    labelAr: 'محمية ألماتي',
    category: 'almaty',
    coverTitle: 'Almaty Reserve Report',
    regionHint: 'Almaty Region – Kazakhstan',
  },
  {
    id: 'zhezqazgan',
    label: 'Zhezqazgan Zone',
    labelAr: 'منطقة جيزكازغان',
    category: 'zhezqazgan',
    coverTitle: 'Zhezqazgan Reserve Report',
    regionHint: 'Zhezqazgan Region – Kazakhstan',
  },
  {
    id: 'uzbekistan',
    label: 'Uzbekistan Zone',
    labelAr: 'منطقة أوزبكستان',
    category: 'custom',
    coverTitle: 'Uzbekistan Tracking Report',
    regionHint: 'Navoiy / Kyzylkum – Uzbekistan',
  },
  {
    id: 'el_bnoud',
    label: 'El Bnoud Zone',
    labelAr: 'محمية البنود',
    category: 'custom',
    coverTitle: 'El Bnoud Reserve Report',
    regionHint: 'El Bayadh / El Bnoud – Algeria',
  },
  {
    id: 'auto',
    label: 'Auto (Bird Region)',
    labelAr: 'تلقائي حسب موقع الطائر',
    category: 'custom',
    coverTitle: 'Houbara Tracking Report',
  },
];

export async function renderCoverNodeToJpegBytes(coverNode: HTMLElement): Promise<Uint8Array> {
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }
  await new Promise((resolve) => setTimeout(resolve, 250));

  let fontEmbedCSS: string | undefined;
  try {
    fontEmbedCSS = await getFontEmbedCSS(coverNode);
  } catch {
    fontEmbedCSS = undefined;
  }

  const canvas = await toCanvas(coverNode, {
    pixelRatio: 2,
    width: 1122,
    height: 885,
    backgroundColor: '#ffffff',
    cacheBust: false,
    ...(fontEmbedCSS ? { fontEmbedCSS } : {}),
  });

  const dataUrl = canvas.toDataURL('image/jpeg', 0.94);
  const res = await fetch(dataUrl);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Merges an optional rendered CoverPage DOM node with 1 or more generated QGIS PDF blobs
 * into a single landscape PDF document matching HBTrack ReportBook dimensions.
 */
export async function buildQgisPdfWithCover(options: {
  coverNode?: HTMLElement | null;
  reportBlobs: Blob[];
}): Promise<Blob> {
  const { coverNode, reportBlobs } = options;
  if (reportBlobs.length === 0) {
    throw new Error('No map report PDFs were provided.');
  }

  // Fast path if cover is disabled and only 1 report exists
  if (!coverNode && reportBlobs.length === 1) {
    return reportBlobs[0];
  }

  const finalPdf = await PDFDocument.create();

  if (coverNode) {
    const coverBytes = await renderCoverNodeToJpegBytes(coverNode);
    const coverImg = await finalPdf.embedJpg(coverBytes);
    const coverPage = finalPdf.addPage([PAGE_WIDTH_PT, PAGE_HEIGHT_PT]);
    coverPage.drawImage(coverImg, {
      x: 0,
      y: 0,
      width: PAGE_WIDTH_PT,
      height: PAGE_HEIGHT_PT,
    });
  }

  for (const blob of reportBlobs) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const srcDoc = await PDFDocument.load(bytes);
    const indices = srcDoc.getPageIndices();
    const copiedPages = await finalPdf.copyPages(srcDoc, indices);
    copiedPages.forEach((page) => finalPdf.addPage(page));
  }

  const pdfBytes = await finalPdf.save();
  return new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
}
