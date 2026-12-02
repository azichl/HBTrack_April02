
export type Role = 'Manager' | 'Administrator' | 'Researcher' | 'Field Coordinator' | 'Data Entry' | 'Viewer';

export interface User {
  id: string;
  name: string;
  email: string;
  username?: string;
  phone?: string;
  role: Role;
  avatarUrl?: string;
  status: 'active' | 'inactive';
  lastLogin?: string;
  permissions: string[]; // List of accessible modules/actions
  appAccess?: ('web' | 'ios' | 'ios_data_upload' | 'ai_assistant')[];
  iosDataUpload?: boolean;
  iosPttVisibility?: 'all' | 'custom';
  iosVisiblePtts?: string[];
}

export interface Bird {
  id: string;
  ring_id?: string;
  species: string; // e.g., "Houbara Bustard"
  sex: 'M' | 'F';
  origin?: 'Wild' | 'Breeding' | string;
  darvic_number?: string;
  hatch_date?: string;
  release_date?: string; // Obligatory on registration
  release_location: string; // Maps to "Release Site"
  release_lat: string;
  release_lon: string;
  assigned_transmitter_id?: string;
}

export interface Transmitter {
  id: string;
  platform_id: string; // PTT ID
  model: string;
  status: string;
  derived_status?: 'Active' | 'Potential Mortality' | 'Inactive' | 'Static test' | 'Dead';
  manual_status_override?: 'Active' | 'Potential Mortality' | 'Inactive' | 'Static test' | 'Dead' | null;
  manual_status_set_by?: string;
  manual_status_set_at?: string;
  inactive_since?: string;
  bird_id: string;
  battery_voltage?: number; // Optional now
  last_fix: string; // ISO Date
  duty_cycle: string; // e.g., "8h ON / 16h OFF"
  // New fields for detailed table
  frequency?: string;
  hex_id?: string;
  manufacturer?: string;
  reception_date?: string;
  program_region?: string;
  site_location?: string;
  satellite_time?: string;
  radio_time?: string;
  comment?: string;
  deployed?: boolean;
  assigned_bird_ring?: string;
  lat?: number;
  lon?: number;
  latitude?: number;
  longitude?: number;
  last_latitude?: number;
  last_longitude?: number;
  live?: {
    lastFix?: {
      type: 'GPS' | 'DOPPLER';
      date: string;
      lat: number;
      lon: number;
      class?: string | null;
      errorRadiusM?: number;
    };
    lastGps?: {
      date: string;
      lat: number;
      lon: number;
    };
    lastDoppler?: {
      date: string;
      lat: number;
      lon: number;
      class: string;
      errorRadiusM: number;
    };
    lastMessageAt?: string;
    firstFixAt?: string;
    fixCount?: number;
    updatedByRun?: string;
  };
}

export interface StaticTestPeriod {
  id: string;
  transmitter_id: string;
  platform_id: string;
  start_date: string;
  end_date: string;
  fix_count: number;
  days_on_test: number;
  archived_at?: string;
  active: boolean;
  expiry_alert_sent?: boolean;
}

export interface StatusHistoryRecord {
  id: string;
  transmitter_id: string;
  platform_id: string;
  bird_id?: string;
  status: 'Active' | 'Potential Mortality' | 'Inactive' | 'Static test' | 'Dead';
  start_date: string;
  end_date?: string | null;
  duration_days?: number;
  set_by?: string;
  comment?: string;
  created_at: string;
}

export interface Position {
  id: string;
  transmitter_id: string;
  timestamp: string;
  lat: number;
  lon: number;
  lc: '3' | '2' | '1' | '0' | 'A' | 'B' | 'Z';
  is_kalman: boolean;
  speed_kmh: number;
  course: number;
  satellite: string;
  locationType?: 'GPS' | 'DOPPLER' | 'Doppler'; // GPS or Doppler fix
  locationClass?: string | null;
  errorRadiusM?: number;
  firstMessageDate?: string; // First satellite message delivery
  lastMessageDate?: string; // Latest satellite message delivery
  deliveryCount?: number; // Times re-sent
  lagMinutes?: number; // Delivery lag in minutes
  messageDate?: string; // Satellite transmission/reception date
  locationDate?: string; // Actual location fix date (UTC)
}

export interface Alert {
  id: string;
  type: 'geofence' | 'border' | 'distance' | 'battery_low' | 'no_fix' | 'speed_anomaly' | 'temp_anomaly' | 'ticket_created' | 'nesting' | 'static_test_expiring';
  severity: 'critical' | 'warning' | 'info';
  transmitter_id?: string;
  bird_name?: string;
  message: string;
  timestamp: string;
  status: 'active' | 'acknowledged' | 'resolved';
  location?: { lat: number; lon: number };
}

export interface KPI {
  activeTransmitters: number;
  birdsTracked: number;
  alerts24h: number;
  ingestionLatency: string;
}

// 1. retrieve-bulk & retrieve-realtime
export interface ArgosMessage {
  id: string;
  programId: string;
  platformId: string;
  pttId?: string;
  timestamp: string;
  lat: string;
  lon: string;
  lc: string;
  locationClass?: string | null;
  msgType: string;
  satellite: string;
  rawData?: string;
  locationType?: 'GPS' | 'DOPPLER' | 'Doppler' | string;
  dopplerError?: string;
  errorRadiusM?: number;
  firstMessageDate?: string;
  lastMessageDate?: string;
  deliveryCount?: number;
  lagMinutes?: number;
  messageDate?: string; // Original satellite reception date
  locationDate?: string; // GPS / Location fix date
}

// 2. retrieve-device-list
export interface ArgosDevice {
  deviceRef: string;
  programRef: string;
  manufacturer: string;
  model: string;
  active: boolean;
  transType: string;
  deployDate?: string;
}

// 3. retrieve-doppler
export interface ArgosDoppler {
  id: string;
  platformId: string;
  programId: string;
  timestamp: string;
  satellite: string;
  frequency: number;
  locationClass: string;
  lat: number;
  lon: number;
  errorRadius: number;
}

// 4. retrieve-bulk-count
export interface ArgosCount {
  id: string;
  platformId: string;
  count: number;
  periodStart: string;
  periodEnd: string;
}

export interface QGISLayerStyle {
  color: string;
  fillColor: string;
  fillOpacity: number;
  weight: number;
  radius?: number;
}

export interface QGISLayer {
  id: string;
  name: string;
  type: 'file' | 'wms' | 'wfs';
  sourceUrl?: string;
  storageUrl?: string;
  format: 'geojson' | 'shapefile' | 'geopackage' | 'kml' | 'qgz' | 'qgs' | 'qlr' | 'csv' | 'gpx';
  geometryType: 'Point' | 'LineString' | 'Polygon' | 'MultiPolygon' | 'Mixed';
  featureCount: number;
  bounds: {
    minLat: number;
    maxLat: number;
    minLon: number;
    maxLon: number;
  };
  style: QGISLayerStyle;
  visible: boolean;
  zIndex: number;
  uploadedBy: string;
  uploadedAt: string;
  description?: string;
  wmsLayers?: string;
  properties?: string[];
}
