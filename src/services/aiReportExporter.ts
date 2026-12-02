import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { Transmitter } from '../../types';
import {
  BirdTrackAnalysis,
  FleetSummaryMetrics,
  GarminTrackAnalysis,
} from './aiAssistantEngine';

const HEADER_NAVY: [number, number, number] = [31, 43, 66];
const ACCENT_GOLD: [number, number, number] = [183, 147, 85];

function addBrandPdfHeader(doc: jsPDF, title: string, subtitle: string) {
  doc.setFillColor(...HEADER_NAVY);
  doc.rect(0, 0, 210, 26, 'F');
  doc.setFillColor(...ACCENT_GOLD);
  doc.rect(0, 26, 210, 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(15);
  doc.text('RAF TRACKING — AI ANALYTICAL REPORT', 14, 12);
  doc.setFontSize(10);
  doc.setTextColor(228, 236, 247);
  doc.text(title, 14, 19);

  doc.setTextColor(80, 90, 105);
  doc.setFontSize(8.5);
  doc.text(subtitle, 14, 34);
}

function stripMarkdown(md: string): string {
  return md
    .replace(/#{1,6}\s*/g, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .trim();
}

export function exportBirdTrackPdf(analysis: BirdTrackAnalysis, aiCommentary?: string) {
  const doc = new jsPDF();
  addBrandPdfHeader(
    doc,
    `PTT ${analysis.platformId}${analysis.birdRingId ? ` · Ring ${analysis.birdRingId}` : ''}`,
    `Period: ${analysis.startDateIso.slice(0, 10)} to ${analysis.endDateIso.slice(0, 10)} · Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`
  );

  autoTable(doc, {
    startY: 39,
    head: [['Metric', 'Value', 'Metric', 'Value']],
    body: [
      ['Transmitter Status', analysis.status, 'Total Fixes', String(analysis.totalFixes)],
      ['GPS / Doppler', `${analysis.gpsCount} (${analysis.gpsPercent}%) / ${analysis.dopplerCount}`, 'Active Days', String(analysis.activeDays)],
      ['Cumulative Path', `${analysis.totalPathKm} km`, 'Net Displacement', `${analysis.netDisplacementKm} km`],
      [
        'Net Bearing',
        analysis.netBearingDeg !== null ? `${analysis.netBearingDeg}° (${analysis.compassDirection})` : 'Stationary',
        'Max Step Speed',
        `${analysis.maxStepSpeedKmh} km/h`,
      ],
      [
        'Battery Voltage',
        analysis.batteryVoltage ? `${analysis.batteryVoltage.toFixed(2)} V` : '—',
        'Stopover Clusters',
        String(analysis.stopovers.length),
      ],
      [
        'Nearest Camp (End)',
        analysis.nearestCampEnd ? `${analysis.nearestCampEnd.camp.nameEn} (${analysis.nearestCampEnd.distanceKm} km)` : '—',
        'Active Alerts',
        String(analysis.activeAlertsCount),
      ],
    ],
    headStyles: { fillColor: HEADER_NAVY, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5 },
  });

  let cursorY = (doc as any).lastAutoTable.finalY + 8;

  if (aiCommentary) {
    doc.setFontSize(10.5);
    doc.setTextColor(...HEADER_NAVY);
    doc.text('AI Summary & Ecological Notes', 14, cursorY);
    cursorY += 5;
    doc.setFontSize(8.5);
    doc.setTextColor(45, 55, 72);
    const wrapped = doc.splitTextToSize(stripMarkdown(aiCommentary), 182);
    doc.text(wrapped.slice(0, 22), 14, cursorY);
    cursorY += Math.min(22, wrapped.length) * 4 + 6;
  }

  if (analysis.sortedFixes.length > 0) {
    autoTable(doc, {
      startY: Math.min(cursorY, 240),
      head: [['Timestamp (UTC)', 'Lat', 'Lon', 'Type', 'LC', 'Step km/h']],
      body: analysis.sortedFixes
        .slice(-45)
        .reverse()
        .map((f) => [
          f.timestamp.slice(0, 19).replace('T', ' '),
          f.lat.toFixed(5),
          f.lon.toFixed(5),
          f.locType,
          f.lc,
          String(f.speedKmh),
        ]),
      headStyles: { fillColor: ACCENT_GOLD, textColor: [255, 255, 255], fontSize: 8 },
      bodyStyles: { fontSize: 7.5 },
    });
  }

  doc.save(`RAF_Bird_Analysis_${analysis.platformId}_${analysis.startDateIso.slice(0, 10)}.pdf`);
}

export function exportBirdTrackExcel(analysis: BirdTrackAnalysis) {
  const wb = XLSX.utils.book_new();
  const summaryRows = [
    { Metric: 'PTT ID', Value: analysis.platformId },
    { Metric: 'Bird Ring', Value: analysis.birdRingId || 'Unassigned' },
    { Metric: 'Period', Value: `${analysis.startDateIso.slice(0, 10)} to ${analysis.endDateIso.slice(0, 10)}` },
    { Metric: 'Status', Value: analysis.status },
    { Metric: 'Total Fixes', Value: analysis.totalFixes },
    { Metric: 'GPS Fixes', Value: analysis.gpsCount },
    { Metric: 'Doppler Fixes', Value: analysis.dopplerCount },
    { Metric: 'Cumulative Path (km)', Value: analysis.totalPathKm },
    { Metric: 'Net Displacement (km)', Value: analysis.netDisplacementKm },
    { Metric: 'Net Bearing', Value: analysis.netBearingDeg !== null ? `${analysis.netBearingDeg}° (${analysis.compassDirection})` : 'Stationary' },
    { Metric: 'Max Step Speed (km/h)', Value: analysis.maxStepSpeedKmh },
    { Metric: 'Stopovers (>=24h)', Value: analysis.stopovers.length },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Summary');

  const fixRows = analysis.sortedFixes.map((f) => ({
    Timestamp_UTC: f.timestamp,
    Latitude: f.lat,
    Longitude: f.lon,
    Fix_Type: f.locType,
    Location_Class: f.lc,
    Speed_kmh: f.speedKmh,
    Battery_V: f.battery ?? '',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(fixRows), 'Fixes');
  XLSX.writeFile(wb, `RAF_Bird_Analysis_${analysis.platformId}_${analysis.startDateIso.slice(0, 10)}.xlsx`);
}

export function exportGpxAnalysisPdf(analysis: GarminTrackAnalysis, aiCommentary?: string) {
  const doc = new jsPDF();
  addBrandPdfHeader(
    doc,
    `Garmin GPX Track: ${analysis.name}`,
    `File: ${analysis.fileName} · Ground Distance: ${analysis.totalGroundDistanceKm} km · Segments: ${analysis.segmentCount}`
  );

  autoTable(doc, {
    startY: 39,
    head: [['Metric', 'Value', 'Metric', 'Value']],
    body: [
      ['Total Ground Distance', `${analysis.totalGroundDistanceKm} km`, 'Ground Segments', String(analysis.segmentCount)],
      ['Track Points', String(analysis.pointCount), 'Waypoints', String(analysis.waypointCount)],
      ['Flight Gaps Excluded', String(analysis.interSegmentGapCount), 'Duration', analysis.durationHours !== null ? `${analysis.durationHours} h` : '—'],
      ['Avg Ground Speed', analysis.avgSpeedKmh !== null ? `${analysis.avgSpeedKmh} km/h` : '—', 'Road Enhanced', analysis.roadEnhancedAt ? 'Yes (OSRM)' : 'Raw GPX'],
      ['Elevation Min/Max', analysis.minElevationM !== null ? `${analysis.minElevationM}m / ${analysis.maxElevationM}m` : '—', 'Nearest Camp', analysis.nearestCamp ? `${analysis.nearestCamp.camp.nameEn} (${analysis.nearestCamp.distanceKm} km)` : '—'],
    ],
    headStyles: { fillColor: HEADER_NAVY, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5 },
  });

  let nextY = (doc as any).lastAutoTable.finalY + 8;

  if (aiCommentary) {
    doc.setFontSize(10.5);
    doc.setTextColor(...HEADER_NAVY);
    doc.text('AI Field Track Summary', 14, nextY);
    nextY += 5;
    doc.setFontSize(8.5);
    doc.setTextColor(45, 55, 72);
    const wrapped = doc.splitTextToSize(stripMarkdown(aiCommentary), 182);
    doc.text(wrapped.slice(0, 18), 14, nextY);
    nextY += Math.min(18, wrapped.length) * 4 + 6;
  }

  if (analysis.segments.length > 0) {
    autoTable(doc, {
      startY: Math.min(nextY, 240),
      head: [['Segment', 'Points', 'Distance (km)', 'Start Coord', 'End Coord']],
      body: analysis.segments.map((s) => [
        `#${s.index}`,
        String(s.pointCount),
        `${s.distanceKm} km`,
        `${s.startCoord[0].toFixed(4)}, ${s.startCoord[1].toFixed(4)}`,
        `${s.endCoord[0].toFixed(4)}, ${s.endCoord[1].toFixed(4)}`,
      ]),
      headStyles: { fillColor: ACCENT_GOLD, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
    });
  }

  const safeName = analysis.name.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 32);
  doc.save(`RAF_Garmin_GPX_${safeName}.pdf`);
}

export function exportGpxAnalysisExcel(analysis: GarminTrackAnalysis) {
  const wb = XLSX.utils.book_new();
  const segRows = analysis.segments.map((s) => ({
    Segment: s.index,
    Points: s.pointCount,
    Distance_km: s.distanceKm,
    Start_Lat: s.startCoord[0],
    Start_Lon: s.startCoord[1],
    End_Lat: s.endCoord[0],
    End_Lon: s.endCoord[1],
    Start_Time: s.startTime || '',
    End_Time: s.endTime || '',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(segRows), 'Ground_Segments');

  if (analysis.waypoints.length > 0) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(analysis.waypoints), 'Waypoints');
  }
  const safeName = analysis.name.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 32);
  XLSX.writeFile(wb, `RAF_Garmin_GPX_${safeName}.xlsx`);
}

export function exportFleetReportPdf(summary: FleetSummaryMetrics, aiCommentary?: string) {
  const doc = new jsPDF();
  addBrandPdfHeader(
    doc,
    'Fleet Command & Operational Status Report',
    `Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`
  );

  autoTable(doc, {
    startY: 39,
    head: [['Category', 'Count / Value', 'Notes']],
    body: [
      ['Total Deployed PTTs', String(summary.totalTransmitters), `${summary.trackedBirdsCount} tracked birds`],
      ['Active', String(summary.activeCount), 'Nominal satellite telemetry'],
      ['Static Test', String(summary.staticTestCount), 'Calibration units'],
      ['Potential Mortality', String(summary.mortalityCount), 'Requires field verification'],
      ['Dead / Inactive', `${summary.deadCount} / ${summary.inactiveCount}`, 'Offline or terminated'],
      ['24h Fixes Ingested', String(summary.fixesLast24h), `${summary.activeAlertsCount} active alerts (${summary.criticalAlertsCount} critical)`],
      ['Low / Critical Battery', `${summary.lowBatteryTransmitters.length} / ${summary.criticalBatteryTransmitters.length}`, 'Threshold <3.8V / <3.6V'],
    ],
    headStyles: { fillColor: HEADER_NAVY, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5 },
  });

  if (aiCommentary) {
    let nextY = (doc as any).lastAutoTable.finalY + 8;
    doc.setFontSize(10.5);
    doc.setTextColor(...HEADER_NAVY);
    doc.text('AI Fleet Brief', 14, nextY);
    nextY += 5;
    doc.setFontSize(8.5);
    doc.setTextColor(45, 55, 72);
    const wrapped = doc.splitTextToSize(stripMarkdown(aiCommentary), 182);
    doc.text(wrapped.slice(0, 26), 14, nextY);
  }

  doc.save(`RAF_Fleet_Report_${new Date().toISOString().slice(0, 10)}.pdf`);
}

export function exportFleetReportExcel(summary: FleetSummaryMetrics, transmitters: Transmitter[]) {
  const wb = XLSX.utils.book_new();
  const rows = transmitters.map((t) => ({
    Platform_ID: t.platform_id,
    Status: t.derived_status || t.status,
    Model: t.model || '',
    Battery_V: t.battery_voltage ?? '',
    Last_Fix: t.last_fix || '',
    Region: t.program_region || '',
    Site: t.site_location || '',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Fleet_Transmitters');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      {
        Total: summary.totalTransmitters,
        Active: summary.activeCount,
        Static_Test: summary.staticTestCount,
        Potential_Mortality: summary.mortalityCount,
        Dead: summary.deadCount,
        Inactive: summary.inactiveCount,
        Fixes_24h: summary.fixesLast24h,
        Active_Alerts: summary.activeAlertsCount,
      },
    ]),
    'Summary'
  );
  XLSX.writeFile(wb, `RAF_Fleet_Report_${new Date().toISOString().slice(0, 10)}.xlsx`);
}
