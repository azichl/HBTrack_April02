import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  AI_PROVIDERS,
  analyzeBirdTrackMetrics,
  analyzeGarminTrackMetrics,
  buildFleetSummary,
  enhanceWithAiProvider,
  formatBirdAnalysisMarkdown,
  formatGpxAnalysisMarkdown,
  parseAiIntent,
} from '../src/services/aiAssistantEngine';
import { Alert, Bird, Position, Transmitter } from '../types';
import { GarminTrack } from '../utils/gpxParser';

const mockTransmitters: Transmitter[] = [
  {
    id: 't1',
    platform_id: '284108',
    model: 'SolarPTT',
    status: 'active',
    derived_status: 'Active',
    bird_id: 'b1',
    battery_voltage: 3.92,
    last_fix: '2026-11-30T10:00:00Z',
    duty_cycle: '12h',
  },
  {
    id: 't2',
    platform_id: '242091',
    model: 'SolarPTT',
    status: 'dead',
    derived_status: 'Dead',
    bird_id: 'b2',
    battery_voltage: 3.51,
    last_fix: '2026-11-29T10:00:00Z',
    duty_cycle: '12h',
  },
  {
    id: 't3',
    platform_id: '283698',
    bird_id: '',
    model: 'GeoTrack',
    status: 'active',
    derived_status: 'Potential Mortality',
    battery_voltage: 3.54,
    last_fix: '2026-11-30T08:00:00Z',
    duty_cycle: '12h',
  },
];

const mockBirds: Bird[] = [
  {
    id: 'b1',
    ring_id: 'HB-2025-108',
    species: 'Asian Houbara',
    sex: 'F',
    hatch_date: '2024-04-01',
    release_location: 'Uzbekistan',
    release_lat: '40.8',
    release_lon: '66.4',
  },
];

const mockGpxTrack: GarminTrack = {
  id: 'gpx-m36-road',
  name: 'M36 Desert Patrol',
  fileName: 'm36_patrol.gpx',
  uploadedAt: '2026-11-28T09:00:00Z',
  color: '#f97316',
  pointCount: 4,
  waypointCount: 1,
  distanceKm: 42.5,
  startTime: '2026-11-28T08:00:00Z',
  endTime: '2026-11-28T10:00:00Z',
  points: [
    { lat: 44.4, lon: 75.29, ele: 510, time: '2026-11-28T08:00:00Z' },
    { lat: 44.5, lon: 75.39, ele: 540, time: '2026-11-28T09:00:00Z' },
    { lat: 44.6, lon: 75.49, ele: 530, time: '2026-11-28T10:00:00Z' },
  ],
  segments: [
    [
      { lat: 44.4, lon: 75.29, ele: 510, time: '2026-11-28T08:00:00Z' },
      { lat: 44.5, lon: 75.39, ele: 540, time: '2026-11-28T09:00:00Z' },
      { lat: 44.6, lon: 75.49, ele: 530, time: '2026-11-28T10:00:00Z' },
    ],
  ],
  waypoints: [{ lat: 44.4, lon: 75.29, name: 'Patrol Base', ele: 510 }],
};

describe('aiAssistantEngine', () => {
  it('parses bird track intent with explicit date range and PTT ID', () => {
    const intent = parseAiIntent(
      'Analyze bird track 284108 from 2026-11-01 to 2026-11-25',
      { transmitters: mockTransmitters, birds: mockBirds, garminTracks: [mockGpxTrack] }
    );
    expect(intent.type).toBe('analyze_bird');
    expect(intent.platformId).toBe('284108');
    expect(intent.startDate.toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(intent.endDate.toISOString().slice(0, 10)).toBe('2026-11-25');
  });

  it('parses Garmin GPX track analysis and report generation intents', () => {
    const gpxIntent = parseAiIntent(
      'Analyze Garmin GPX M36 Desert Patrol',
      { transmitters: mockTransmitters, birds: mockBirds, garminTracks: [mockGpxTrack] }
    );
    expect(gpxIntent.type).toBe('analyze_gpx');
    expect(gpxIntent.gpxTrackNameOrId).toBe('gpx-m36-road');

    const reportIntent = parseAiIntent(
      'Make Excel report for HB-2025-108 last 14 days',
      { transmitters: mockTransmitters, birds: mockBirds, garminTracks: [mockGpxTrack] }
    );
    expect(reportIntent.type).toBe('generate_report');
    expect(reportIntent.platformId).toBe('284108');
    expect(reportIntent.format).toBe('excel');
    expect(reportIntent.dateLabel).toBe('Last 14 days');
  });

  it('analyzes bird track fixes, outlier filtering, stopovers, and camp distance', () => {
    const rawFixes = [
      { lat: 40.84, lon: 66.44, timestamp: '2026-11-10T06:00:00Z', lc: 'GPS' },
      { lat: 40.841, lon: 66.441, timestamp: '2026-11-11T08:00:00Z', lc: 'GPS' },
      { lat: 40.842, lon: 66.442, timestamp: '2026-11-12T10:00:00Z', lc: '3' },
      // Implausible >120 km/h telemetry spike over 1 hour (should be flagged & excluded from pathKm)
      { lat: 55.0, lon: 90.0, timestamp: '2026-11-12T11:00:00Z', lc: 'B' },
      // Real flight step onward
      { lat: 41.4, lon: 66.9, timestamp: '2026-11-13T10:00:00Z', lc: 'GPS' },
    ];
    const alerts: Alert[] = [
      {
        id: 'a1',
        transmitter_id: '284108',
        type: 'no_fix',
        severity: 'warning',
        message: 'Stationary bird',
        timestamp: '2026-11-12T10:00:00Z',
        status: 'active',
      },
    ];

    const res = analyzeBirdTrackMetrics({
      platformId: '284108',
      rawFixes,
      transmitter: mockTransmitters[0],
      bird: mockBirds[0],
      alerts,
      startDate: new Date('2026-11-01T00:00:00Z'),
      endDate: new Date('2026-11-30T23:59:59Z'),
    });

    expect(res.totalFixes).toBe(5);
    expect(res.gpsCount).toBe(3);
    expect(res.dopplerCount).toBe(2);
    expect(res.implausibleJumpCount).toBeGreaterThanOrEqual(1);
    expect(res.stopovers.length).toBe(1);
    expect(res.nearestCampStart?.camp.id).toBe('uzbekistan_camp');
    expect(res.activeAlertsCount).toBe(1);

    const md = formatBirdAnalysisMarkdown(res);
    expect(md).toContain('284108');
    expect(md).toContain('HB-2025-108');
  });

  it('analyzes Garmin GPX segments, elevation gain, and duration', () => {
    const res = analyzeGarminTrackMetrics(mockGpxTrack);
    expect(res.segmentCount).toBe(1);
    expect(res.totalGroundDistanceKm).toBeGreaterThan(20);
    expect(res.durationHours).toBe(2);
    expect(res.minElevationM).toBe(510);
    expect(res.maxElevationM).toBe(540);
    expect(res.elevationGainM).toBe(30);
    expect(res.nearestCamp?.camp.id).toBe('almaty_camp');

    const md = formatGpxAnalysisMarkdown(res);
    expect(md).toContain('M36 Desert Patrol');
    expect(md).toContain('Almaty Camp');
  });

  it('summarizes fleet status, critical battery, and mortality flags', () => {
    const recentPositions: Position[] = [
      {
        id: 'p1',
        transmitter_id: '284108',
        lat: 40.84,
        lon: 66.44,
        lc: '3',
        is_kalman: false,
        speed_kmh: 12,
        course: 90,
        satellite: 'A',
        locationType: 'GPS',
        timestamp: new Date().toISOString(),
      },
    ];
    const summary = buildFleetSummary({
      transmitters: mockTransmitters,
      birds: mockBirds,
      alerts: [],
      positions: recentPositions,
    });

    expect(summary.totalTransmitters).toBe(3);
    expect(summary.activeCount).toBe(1);
    expect(summary.deadCount).toBe(1);
    expect(summary.mortalityCount).toBe(1);
    expect(summary.criticalBatteryTransmitters.map((t) => t.platformId)).toContain('283698');
    expect(summary.criticalBatteryTransmitters.map((t) => t.platformId)).not.toContain('242091');
    expect(summary.fixesLast24h).toBe(1);
  });

  it('routes AI enhancement across Gemini, OpenAI, Anthropic, and Custom providers', async () => {
    expect(AI_PROVIDERS.map((p) => p.id)).toEqual([
      'gemini',
      'openai',
      'anthropic',
      'deepseek',
      'openrouter',
      'custom',
    ]);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // OpenAI
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'OpenAI insight' } }] }),
    } as any);
    const oaRes = await enhanceWithAiProvider({
      provider: 'openai',
      apiKey: 'sk-test',
      model: 'gpt-4o',
      userQuestion: 'Analyze bird',
      factualSummary: 'Facts',
    });
    expect(oaRes).toBe('OpenAI insight');
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');

    // Anthropic
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ content: [{ text: 'Claude insight' }] }),
    } as any);
    const claudeRes = await enhanceWithAiProvider({
      provider: 'anthropic',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-20250514',
      userQuestion: 'Analyze bird',
      factualSummary: 'Facts',
    });
    expect(claudeRes).toBe('Claude insight');
    expect(fetchSpy.mock.calls[1][0]).toBe('https://api.anthropic.com/v1/messages');

    // Custom baseUrl
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Custom Groq insight' } }] }),
    } as any);
    const customRes = await enhanceWithAiProvider({
      provider: 'custom',
      apiKey: 'gsk-test',
      model: 'llama-3.3-70b-versatile',
      baseUrl: 'https://api.groq.com/openai/v1',
      userQuestion: 'Analyze bird',
      factualSummary: 'Facts',
    });
    expect(customRes).toBe('Custom Groq insight');
    expect(fetchSpy.mock.calls[2][0]).toBe('https://api.groq.com/openai/v1/chat/completions');

    fetchSpy.mockRestore();
  });

  it('parses QGIS Connect PDF map report and CRUD app actions cleanly', () => {
    const ctx = { transmitters: mockTransmitters, birds: mockBirds, garminTracks: [mockGpxTrack] };

    const qgisByPtt = parseAiIntent('Produce QGIS Connect report for 284108', ctx);
    expect(qgisByPtt.type).toBe('generate_qgis_pdf');
    expect(qgisByPtt.platformId).toBe('284108');

    const qgisByRing = parseAiIntent('Send me PDF map report HB-2025-108', ctx);
    expect(qgisByRing.type).toBe('generate_qgis_pdf');
    expect(qgisByRing.platformId).toBe('284108');

    const addTx = parseAiIntent('Add transmitter 299100 model SolarPTT battery 3.98 region Uzbekistan', ctx);
    expect(addTx.type).toBe('app_action');
    expect(addTx.appAction?.actionType).toBe('add_transmitter');
    expect(addTx.appAction?.destructive).toBe(false);
    expect(addTx.appAction?.payload.platform_id).toBe('299100');
    expect(addTx.appAction?.payload.battery_voltage).toBe(3.98);

    const updateTx = parseAiIntent('Update PTT 284108 status Static test', ctx);
    expect(updateTx.type).toBe('app_action');
    expect(updateTx.appAction?.actionType).toBe('update_transmitter');
    expect(updateTx.appAction?.payload.targetStatus).toBe('Static test');

    const delTx = parseAiIntent('Delete transmitter 242091', ctx);
    expect(delTx.type).toBe('app_action');
    expect(delTx.appAction?.actionType).toBe('delete_transmitter');
    expect(delTx.appAction?.destructive).toBe(true);
    expect(delTx.appAction?.transmitterDocId).toBe('t2');

    const addBird = parseAiIntent('Add bird HB-2026-09 species Asian Houbara sex F at 40.84, 66.44', ctx);
    expect(addBird.type).toBe('app_action');
    expect(addBird.appAction?.actionType).toBe('add_bird');
    expect(addBird.appAction?.payload.ring_id).toBe('HB-2026-09');
    expect(addBird.appAction?.payload.sex).toBe('F');

    const assign = parseAiIntent('Assign PTT 284108 to bird HB-2025-108', ctx);
    expect(assign.type).toBe('app_action');
    expect(assign.appAction?.actionType).toBe('assign_bird');
    expect(assign.appAction?.transmitterDocId).toBe('t1');
    expect(assign.appAction?.birdDocId).toBe('b1');

    const delGpx = parseAiIntent('Delete Garmin track M36 Desert Patrol', ctx);
    expect(delGpx.type).toBe('app_action');
    expect(delGpx.appAction?.actionType).toBe('delete_gpx');
    expect(delGpx.appAction?.gpxTrackId).toBe('gpx-m36-road');

    const multiQgis = parseAiIntent('Produce QGIS map reports for 43574, 284108 in Almaty', ctx);
    expect(multiQgis.type).toBe('generate_qgis_pdf');
    expect(multiQgis.platformIds).toEqual(['43574', '284108']);
    expect(multiQgis.qgisZone?.id).toBe('almaty');
    expect(multiQgis.includeCover).toBeUndefined();

    const zhezNoCover = parseAiIntent('Send map report 284108 Zhezqazgan without cover', ctx);
    expect(zhezNoCover.type).toBe('generate_qgis_pdf');
    expect(zhezNoCover.qgisZone?.id).toBe('zhezqazgan');
    expect(zhezNoCover.includeCover).toBe(false);

    const promptNoId = parseAiIntent('Produce QGIS map reports', ctx);
    expect(promptNoId.type).toBe('generate_qgis_pdf');
    expect(promptNoId.platformIds).toEqual([]);
  });
});
