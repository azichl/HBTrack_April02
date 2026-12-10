import SwiftUI
import WebKit
import CoreLocation

struct LeafletMapView: UIViewRepresentable {
    @ObservedObject var viewModel: MapViewModel
    var activeWeatherOverlay: String = "none" // "none", "temp_new", "precipitation_new", "wind_new", "clouds_new"
    var activeBaseLayer: String = "google_roadmap" // "google_roadmap", "google_hybrid", "osm", "esri"
    var onMarkerTapped: ((String) -> Void)?
    var onMapTapped: ((CLLocationCoordinate2D) -> Void)?
    
    func makeUIView(context: Context) -> WKWebView {
        let contentController = WKUserContentController()
        contentController.add(context.coordinator, name: "onMarkerClick")
        contentController.add(context.coordinator, name: "onMapClick")
        contentController.add(context.coordinator, name: "onMeasurePoint")
        contentController.add(context.coordinator, name: "onFocusHistory")
        contentController.add(context.coordinator, name: "onOpenUrl")
        
        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.allowsInlineMediaPlayback = true
        
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.navigationDelegate = context.coordinator
        
        let html = generateLeafletHTML()
        webView.loadHTMLString(html, baseURL: URL(string: "https://houbaratracker.com"))
        
        context.coordinator.webView = webView
        return webView
    }
    
    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.isLoaded else { return }
        updateMapState(in: webView)
    }
    
    func updateMapState(in webView: WKWebView) {
        // 1. Update Base Layer
        let layerJs = "setBaseLayer('\(activeBaseLayer)');"
        webView.evaluateJavaScript(layerJs, completionHandler: nil)
        
        // 2. Update Weather Overlay
        let weatherJs = "setWeatherOverlay('\(activeWeatherOverlay)');"
        webView.evaluateJavaScript(weatherJs, completionHandler: nil)
        
        // 3. Update Transmitters JSON (hide unselected transmitters when history mode is active, and align pin with last collected position)
        let createMarkerPayload: (String, Double, Double, Transmitter?, TransmitterMapAnnotation?, Position?) -> [String: Any]? = { pttId, lat, lon, tx, ann, pos in
            guard lat != 0.0 && lon != 0.0 else { return nil }
            let status = tx?.effectiveStatus ?? "Active"
            let birdRing = tx?.assigned_bird_ring ?? ann?.bird?.ring_id ?? ""
            let species = ann?.bird?.species ?? ""
            let batteryStr: String = {
                if let v = tx?.battery_voltage, v > 0 {
                    return String(format: "%.2f V", v)
                }
                return "-- V"
            }()
            let rawTs = pos?.timestamp ?? tx?.last_fix ?? ""
            let displayFix: String = {
                if let d = DateFormatters.parseDate(rawTs) {
                    return DateFormatters.displayFormat(d)
                }
                return rawTs.isEmpty ? "--" : rawTs
            }()
            let locType = pos?.locationType ?? "GPS"
            
            return [
                "id": pttId,
                "lat": lat,
                "lon": lon,
                "status": status,
                "birdRing": birdRing,
                "species": species,
                "battery": batteryStr,
                "lastFix": displayFix,
                "rawTimestamp": rawTs,
                "type": locType
            ]
        }
        
        var markersData: [[String: Any]] = []
        if viewModel.showHistory && !viewModel.selectedTransmitterIds.isEmpty {
            for pttId in viewModel.selectedTransmitterIds {
                let ann = viewModel.annotations.first(where: { $0.transmitter.platform_id == pttId })
                let tx = ann?.transmitter ?? viewModel.transmitters.first(where: { $0.platform_id == pttId })
                var lat = ann?.coordinate.latitude ?? 0.0
                var lon = ann?.coordinate.longitude ?? 0.0
                var pos = viewModel.positions.first(where: { $0.effectiveTransmitterId == pttId })
                
                // Rule matching Web App:
                // When path history is active, the green marker represents the LAST position of the filtered history path:
                // - When "ALL" fixes is chosen: last position collected (GPS or Doppler)
                // - When "GPS" filter is chosen: last position collected of quality GPS
                // - When "Doppler" filter is chosen: last position collected of quality Doppler
                if let hp = viewModel.historyPaths.first(where: { $0.id == pttId }),
                   let lastFix = hp.positions.last {
                    lat = lastFix.coordinate.latitude
                    lon = lastFix.coordinate.longitude
                    pos = lastFix
                }
                
                if let payload = createMarkerPayload(pttId, lat, lon, tx, ann, pos) {
                    markersData.append(payload)
                }
            }
        } else {
            for ann in viewModel.annotations {
                let tx = ann.transmitter
                let pttId = tx.platform_id
                let pos = viewModel.positions.first(where: { $0.effectiveTransmitterId == pttId })
                if let payload = createMarkerPayload(pttId, ann.coordinate.latitude, ann.coordinate.longitude, tx, ann, pos) {
                    markersData.append(payload)
                }
            }
        }
        
        if let jsonData = try? JSONSerialization.data(withJSONObject: markersData),
           let jsonString = String(data: jsonData, encoding: .utf8) {
            let js = "updateMarkers(\(jsonString));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
        
        // 4. Update History Polyline & Points (Multi-PTT colored paths)
        if viewModel.showHistory && !viewModel.historyPaths.isEmpty {
            let pathsData = viewModel.historyPaths.map { hp -> [String: Any] in
                return [
                    "id": hp.id,
                    "color": hp.color,
                    "path": hp.positions.map { pos -> [String: Any] in
                        return [
                            "lat": pos.coordinate.latitude,
                            "lon": pos.coordinate.longitude,
                            "date": pos.timestamp,
                            "speed": pos.speed_kmh ?? 0,
                            "course": pos.course ?? 0,
                            "type": pos.locationType ?? "GPS",
                            "lc": pos.lc ?? ""
                        ]
                    }
                ]
            }
            if let histJson = try? JSONSerialization.data(withJSONObject: pathsData),
               let histStr = String(data: histJson, encoding: .utf8) {
                let js = "drawHistoryPaths(\(histStr));"
                webView.evaluateJavaScript(js, completionHandler: nil)
            }
        } else {
            webView.evaluateJavaScript("clearHistory();", completionHandler: nil)
        }
        
        // 5. Update Measurement Mode
        let measureJs = "setMeasurementMode(\(viewModel.isMeasuring));"
        webView.evaluateJavaScript(measureJs, completionHandler: nil)
        if !viewModel.isMeasuring || viewModel.measurePoints.isEmpty {
            webView.evaluateJavaScript("clearMeasurement();", completionHandler: nil)
        }
        
        // 6. Update User GPS Location
        if viewModel.isTrackingUser, let userLoc = viewModel.userLocation {
            let headingParam = viewModel.userHeading != nil ? "\(viewModel.userHeading!)" : "null"
            let gpsJs = "updateUserLocation(\(userLoc.latitude), \(userLoc.longitude), 25, \(headingParam));"
            webView.evaluateJavaScript(gpsJs, completionHandler: nil)
        } else {
            webView.evaluateJavaScript("clearUserLocation();", completionHandler: nil)
        }
        
        // 7. Handle flyTo target
        if let target = viewModel.flyToTarget {
            let flyJs = "flyToCoord(\(target.coordinate.latitude), \(target.coordinate.longitude), \(target.zoom));"
            webView.evaluateJavaScript(flyJs, completionHandler: nil)
            DispatchQueue.main.async {
                viewModel.flyToTarget = nil
            }
        }
    }
    
    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }
    
    class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var parent: LeafletMapView
        var webView: WKWebView?
        var isLoaded = false
        
        init(_ parent: LeafletMapView) {
            self.parent = parent
        }
        
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isLoaded = true
            webView.evaluateJavaScript("if (typeof map !== 'undefined') { map.invalidateSize(); }", completionHandler: nil)
            parent.updateMapState(in: webView)
        }
        
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == "onMarkerClick" {
                if let txId = message.body as? String {
                    DispatchQueue.main.async {
                        if let transmitter = self.parent.viewModel.transmitters.first(where: { $0.platform_id == txId }) {
                            self.parent.viewModel.selectedTransmitter = transmitter
                            self.parent.viewModel.selectedBird = self.parent.viewModel.birds.first { $0.ring_id == transmitter.platform_id || $0.id == transmitter.id }
                            self.parent.viewModel.selectedPosition = self.parent.viewModel.positions.first { $0.effectiveTransmitterId == transmitter.platform_id }
                        }
                        self.parent.onMarkerTapped?(txId)
                    }
                }
            } else if message.name == "onFocusHistory" {
                if let txId = message.body as? String {
                    DispatchQueue.main.async {
                        if let transmitter = self.parent.viewModel.transmitters.first(where: { $0.platform_id == txId }) {
                            self.parent.viewModel.selectTransmitterForHistory(transmitter)
                        }
                    }
                }
            } else if message.name == "onOpenUrl" {
                if let urlStr = message.body as? String, let url = URL(string: urlStr) {
                    DispatchQueue.main.async {
                        UIApplication.shared.open(url)
                    }
                }
            } else if message.name == "onMapClick" {
                if let dict = message.body as? [String: Double],
                   let lat = dict["lat"], let lon = dict["lon"] {
                    let coord = CLLocationCoordinate2D(latitude: lat, longitude: lon)
                    DispatchQueue.main.async {
                        self.parent.onMapTapped?(coord)
                    }
                }
            } else if message.name == "onMeasurePoint" {
                if let dict = message.body as? [String: Double],
                   let lat = dict["lat"], let lon = dict["lon"] {
                    let coord = CLLocationCoordinate2D(latitude: lat, longitude: lon)
                    DispatchQueue.main.async {
                        self.parent.viewModel.addMeasurePoint(coord)
                    }
                }
            }
        }
    }
    
    private func generateLeafletHTML() -> String {
        return """
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
            <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
            <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
            <style>
                html, body, #map {
                    width: 100%;
                    height: 100%;
                    margin: 0;
                    padding: 0;
                    background-color: #0b0f19;
                }
                .leaflet-container {
                    background: #111827;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                }
                .ptt-badge-label {
                    background: #ffffff !important;
                    color: #0f172a !important;
                    font-weight: 800 !important;
                    font-size: 11px !important;
                    padding: 1px 7px !important;
                    border-radius: 9999px !important;
                    box-shadow: 0 2px 6px rgba(0,0,0,0.3) !important;
                    border: 2px solid #22c55e;
                    white-space: nowrap !important;
                    text-align: center !important;
                }
                .ptt-badge-label.active { border-color: #22c55e; }
                .ptt-badge-label.potential { border-color: #f97316; }
                .ptt-badge-label.static { border-color: #eab308; }
                .ptt-badge-label.dead { border-color: #dc2626; }
                .ptt-badge-label.inactive { border-color: #0f172a; }
                
                .leaflet-tooltip-top:before {
                    display: none !important;
                }
                .custom-leaflet-tooltip {
                    background: transparent !important;
                    border: none !important;
                    box-shadow: none !important;
                    padding: 0 !important;
                }
                
                /* Reposition Leaflet bottom controls (scale, zoom, attribution) */
                .leaflet-bottom {
                    bottom: 8px !important;
                }
                
                .leaflet-left .leaflet-control-scale {
                    margin-left: 12px !important;
                    margin-bottom: 4px !important;
                }
                
                /* Zoom +/- separated and positioned cleanly on top of Leaflet attribution */
                .leaflet-right .leaflet-control-zoom {
                    margin-right: 35px !important;
                    margin-bottom: 10px !important;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.3) !important;
                    border-radius: 8px !important;
                    overflow: hidden;
                    border: 1px solid rgba(0,0,0,0.15) !important;
                }
                
                .leaflet-control-attribution {
                    background: rgba(15, 23, 42, 0.8) !important;
                    color: #94a3b8 !important;
                    font-size: 8.5px !important;
                    padding: 2px 6px !important;
                    border-radius: 4px !important;
                    margin-right: 12px !important;
                    margin-bottom: 4px !important;
                }
                .leaflet-control-attribution a {
                    color: #cbd5e1 !important;
                    text-decoration: none !important;
                }
                
                /* Compass Rose: scaled up by 70% (80x80px) and positioned cleanly on top of zoom icon with no overlap */
                .compass-rose {
                    position: absolute;
                    bottom: 118px;
                    right: 12px;
                    width: 80px;
                    height: 80px;
                    z-index: 999;
                    pointer-events: none;
                    filter: drop-shadow(0 3px 8px rgba(0,0,0,0.5));
                }
                
                /* User GPS Pulse Animation */
                @keyframes gps-pulse {
                    0% { transform: scale(0.6); opacity: 1; }
                    100% { transform: scale(2.2); opacity: 0; }
                }
                
                .weather-temp-popup .leaflet-popup-content-wrapper {
                    background: #0f172a !important;
                    color: #ffffff !important;
                    border-radius: 14px !important;
                    border: 1px solid rgba(255, 255, 255, 0.15) !important;
                    box-shadow: 0 8px 24px rgba(0,0,0,0.4) !important;
                    padding: 4px 8px !important;
                }
                .weather-temp-popup .leaflet-popup-tip {
                    background: #0f172a !important;
                }
                
                .transmitter-leaflet-popup .leaflet-popup-content-wrapper {
                    background: #ffffff !important;
                    color: #0f172a !important;
                    border-radius: 16px !important;
                    border: 1px solid rgba(0, 0, 0, 0.08) !important;
                    box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.2), 0 8px 10px -6px rgba(0, 0, 0, 0.1) !important;
                    padding: 2px !important;
                }
                .transmitter-leaflet-popup .leaflet-popup-content {
                    margin: 10px 12px !important;
                    line-height: 1.4 !important;
                }
                .transmitter-leaflet-popup .leaflet-popup-tip {
                    background: #ffffff !important;
                }
                
                /* Ensure popups are ALWAYS on top of all markers, tooltips, and canvas layers */
                .leaflet-pane.leaflet-popup-pane {
                    z-index: 10000 !important;
                }
                .leaflet-popup {
                    z-index: 10000 !important;
                }
                
                /* Enhanced weather tile colors: 10% above web contrast/saturate/brightness */
                .weather-enhanced {
                    filter: contrast(1.60) saturate(3.3) brightness(1.20) !important;
                }
            </style>
        </head>
        <body>
            <div id="map"></div>
            <svg class="compass-rose" viewBox="0 0 100 100">
                <circle cx="50" cy="50" r="46" fill="rgba(15, 23, 42, 0.85)" stroke="#eab308" stroke-width="2"/>
                <polygon points="50,12 43,48 50,44 57,48" fill="#ef4444"/>
                <polygon points="50,88 43,52 50,56 57,52" fill="#ffffff"/>
                <polygon points="12,50 48,43 44,50 48,57" fill="#cbd5e1"/>
                <polygon points="88,50 52,43 56,50 52,57" fill="#cbd5e1"/>
                <text x="50" y="24" fill="#ffffff" font-size="10" font-weight="bold" text-anchor="middle">N</text>
                <text x="50" y="82" fill="#ffffff" font-size="10" font-weight="bold" text-anchor="middle">S</text>
                <text x="22" y="53" fill="#ffffff" font-size="10" font-weight="bold" text-anchor="middle">W</text>
                <text x="78" y="53" fill="#ffffff" font-size="10" font-weight="bold" text-anchor="middle">E</text>
                <circle cx="50" cy="50" r="4" fill="#eab308"/>
            </svg>

            <script>
                const WEATHER_API_KEY = 'c748a0edae0f262b7a5405b65c42eac9';
                let currentActiveWeather = 'none';
                
                // Initialize Map centered on Afro-Eurasia (matches web default sharedMapCenter: [36.0, 42.0], sharedMapZoom: 3)
                const map = L.map('map', {
                    center: [36.0, 42.0],
                    zoom: 3,
                    minZoom: 2,
                    zoomControl: false,
                    attributionControl: true
                });

                // Add Zoom & Scale Controls
                L.control.zoom({ position: 'bottomright' }).addTo(map);
                L.control.scale({ imperial: true, metric: true, position: 'bottomleft' }).addTo(map);

                // Auto-invalidate map size on resize and load to guarantee tile rendering
                window.addEventListener('resize', () => map.invalidateSize());
                setTimeout(() => map.invalidateSize(), 150);
                setTimeout(() => map.invalidateSize(), 500);

                // Base Tile Layers (identical to web app)
                const baseLayers = {
                    'google_hybrid': L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', {
                        maxZoom: 20,
                        attribution: '&copy; Google'
                    }),
                    'google_roadmap': L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
                        maxZoom: 20,
                        attribution: '&copy; Google'
                    }),
                    'osm': L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                        maxZoom: 19,
                        attribution: '&copy; OpenStreetMap'
                    }),
                    'esri': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
                        maxZoom: 19,
                        attribution: '&copy; Esri'
                    })
                };

                let currentBaseLayer = baseLayers['google_roadmap'];
                currentBaseLayer.addTo(map);

                function setBaseLayer(layerKey) {
                    if (baseLayers[layerKey] && baseLayers[layerKey] !== currentBaseLayer) {
                        map.removeLayer(currentBaseLayer);
                        currentBaseLayer = baseLayers[layerKey];
                        currentBaseLayer.addTo(map);
                    }
                }

                // Weather Overlays (OpenWeatherMap)
                let currentWeatherLayer = null;
                function setWeatherOverlay(overlayKey) {
                    if (overlayKey === currentActiveWeather && (overlayKey === 'none' || currentWeatherLayer)) return;
                    currentActiveWeather = overlayKey;
                    if (currentWeatherLayer) {
                        map.removeLayer(currentWeatherLayer);
                        currentWeatherLayer = null;
                    }
                    if (overlayKey && overlayKey !== 'none') {
                        currentWeatherLayer = L.tileLayer('https://tile.openweathermap.org/map/' + overlayKey + '/{z}/{x}/{y}.png?appid=' + WEATHER_API_KEY, {
                            maxZoom: 18,
                            opacity: 0.70,
                            zIndex: 400,
                            className: 'weather-enhanced'
                        });
                        currentWeatherLayer.addTo(map);
                    }
                }

                // Custom SVG Marker Pin generator (identical to web app)
                function createPinSvg(colorHex) {
                    return `
                        <div style="position: relative; width: 22px; height: 36px; cursor: pointer;">
                            <svg width="22" height="36" viewBox="0 0 25 41" xmlns="http://www.w3.org/2000/svg">
                                <path d="M12.5 0C5.596 0 0 5.596 0 12.5C0 21.875 12.5 41 12.5 41C12.5 41 25 21.875 25 12.5C25 5.596 19.404 0 12.5 0Z" fill="${colorHex}" stroke="#000000" stroke-width="1.5" stroke-opacity="0.4"/>
                                <circle cx="12.5" cy="12.5" r="5" fill="#ffffff" opacity="0.9"/>
                            </svg>
                        </div>
                    `;
                }

                function getStatusColor(status) {
                    const s = (status || '').toLowerCase();
                    if (s === 'active') return '#22c55e';
                    if (s.includes('mortality') || s === 'potential') return '#f97316';
                    if (s.includes('static')) return '#eab308';
                    if (s === 'dead') return '#dc2626';
                    return '#0f172a';
                }

                function getBadgeClass(status) {
                    const s = (status || '').toLowerCase();
                    if (s === 'active') return 'active';
                    if (s.includes('mortality') || s === 'potential') return 'potential';
                    if (s.includes('static')) return 'static';
                    if (s === 'dead') return 'dead';
                    return 'inactive';
                }

                // Dedicated high-priority panes to ensure transmitter pins and badges are strictly ON TOP of all history lines and points!
                if (!map.getPane('transmitterMarkerPane')) {
                    const tmPane = map.createPane('transmitterMarkerPane');
                    tmPane.style.zIndex = '750';
                    tmPane.style.pointerEvents = 'auto';
                }
                if (!map.getPane('transmitterTooltipPane')) {
                    const ttPane = map.createPane('transmitterTooltipPane');
                    ttPane.style.zIndex = '800';
                    ttPane.style.pointerEvents = 'auto';
                }
                if (map.getPane('popupPane')) {
                    map.getPane('popupPane').style.zIndex = '10000';
                }

                // Action Handlers for Transmitter Popups
                window.handleFocusHistory = function(id) {
                    if (window.webkit && window.webkit.messageHandlers.onFocusHistory) {
                        window.webkit.messageHandlers.onFocusHistory.postMessage(id);
                    }
                };
                window.handleGoogleEarth = function(lat, lon) {
                    const url = 'https://earth.google.com/web/search/' + lat + ',' + lon;
                    if (window.webkit && window.webkit.messageHandlers.onOpenUrl) {
                        window.webkit.messageHandlers.onOpenUrl.postMessage(url);
                    } else {
                        window.open(url, '_blank');
                    }
                };

                // Coordinate & Local Timezone Formatter
                const tzCoordCache = {};
                function formatCoordinateDateTime(isoString, timeZoneName, fallbackLon) {
                    if (!isoString) return { dateStr: '--', tzStr: '' };
                    try {
                        let parsed = String(isoString).trim();
                        if (!parsed.endsWith('Z') && !parsed.match(/[+-]\\d{2}:?\\d{2}$/)) {
                            parsed = parsed.replace(' ', 'T') + 'Z';
                        }
                        const d = new Date(parsed);
                        if (isNaN(d.getTime())) return { dateStr: isoString, tzStr: '' };

                        let targetTz = timeZoneName;
                        if (!targetTz && fallbackLon !== undefined && !isNaN(fallbackLon)) {
                            const offsetHours = Math.round(fallbackLon / 15);
                            const sign = offsetHours >= 0 ? '+' : '-';
                            const approxLabel = 'UTC' + sign + Math.abs(offsetHours);
                            const dOffset = new Date(d.getTime() + offsetHours * 3600 * 1000);
                            const formattedApprox = new Intl.DateTimeFormat('en-GB', {
                                year: 'numeric', month: '2-digit', day: '2-digit',
                                hour: '2-digit', minute: '2-digit', second: '2-digit',
                                hour12: false, timeZone: 'UTC'
                            }).format(dOffset).replace(',', '');
                            return { dateStr: formattedApprox, tzStr: approxLabel };
                        }

                        let opts = {
                            year: 'numeric', month: '2-digit', day: '2-digit',
                            hour: '2-digit', minute: '2-digit', second: '2-digit',
                            hour12: false
                        };
                        if (targetTz) {
                            try {
                                opts.timeZone = targetTz;
                                const formatted = new Intl.DateTimeFormat('en-GB', opts).format(d).replace(',', '');
                                return { dateStr: formatted, tzStr: targetTz };
                            } catch(e) {}
                        }
                        opts.timeZone = 'UTC';
                        const formattedUtc = new Intl.DateTimeFormat('en-GB', opts).format(d).replace(',', '');
                        return { dateStr: formattedUtc, tzStr: 'UTC' };
                    } catch(e) {
                        return { dateStr: isoString, tzStr: '' };
                    }
                }

                // Quick Air Temp (2m) fetch for Green Marker / Last Position
                const airTempCache = {};
                async function fetchAirTemp2m(lat, lon, isoTimestamp, elementId, idStr) {
                    if (idStr && airTempCache[idStr]) {
                        const el = document.getElementById(elementId);
                        if (el) el.innerHTML = airTempCache[idStr];
                        return;
                    }
                    const el = document.getElementById(elementId);
                    try {
                        let parsed = String(isoTimestamp || '').trim();
                        if (parsed && !parsed.endsWith('Z') && !parsed.match(/[+-]\\d{2}:?\\d{2}$/)) {
                            parsed = parsed.replace(' ', 'T') + 'Z';
                        }
                        let date = new Date(parsed);
                        if (isNaN(date.getTime())) date = new Date();
                        const dateStr = date.toISOString().split('T')[0];
                        const utcHour = date.getUTCHours();
                        const diffDays = (Date.now() - date.getTime()) / (1000 * 3600 * 24);
                        const isArchive = diffDays > 5;

                        const archiveUrl = 'https://archive-api.open-meteo.com/v1/archive?latitude=' + lat + '&longitude=' + lon + '&start_date=' + dateStr + '&end_date=' + dateStr + '&hourly=temperature_2m&timezone=UTC';
                        const forecastUrl = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&start_date=' + dateStr + '&end_date=' + dateStr + '&hourly=temperature_2m&timezone=UTC';

                        const primaryUrl = isArchive ? archiveUrl : forecastUrl;
                        const fallbackUrl = isArchive ? forecastUrl : archiveUrl;
                        let res = null;
                        try {
                            res = await fetch(primaryUrl);
                            if (!res.ok) throw new Error('Primary failed');
                        } catch (e) {
                            try {
                                res = await fetch(fallbackUrl);
                            } catch (e2) {}
                        }
                        if (!res || !res.ok) {
                            try {
                                res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&current=temperature_2m');
                                const currData = await res.json();
                                if (currData && currData.current && currData.current.temperature_2m !== undefined) {
                                    const tempText = Number(currData.current.temperature_2m).toFixed(1) + '°C';
                                    if (idStr) airTempCache[idStr] = tempText;
                                    const elem = document.getElementById(elementId);
                                    if (elem) elem.innerHTML = tempText;
                                    return;
                                }
                            } catch(e3) {}
                            throw new Error('Weather failed');
                        }
                        const data = await res.json();
                        if (data && data.hourly && data.hourly.temperature_2m) {
                            const idx = (utcHour >= 0 && utcHour < 24) ? utcHour : 0;
                            const air = data.hourly.temperature_2m[idx];
                            if (air !== null && air !== undefined) {
                                const tempText = Number(air).toFixed(1) + '°C';
                                if (idStr) airTempCache[idStr] = tempText;
                                const elem = document.getElementById(elementId);
                                if (elem) elem.innerHTML = tempText;
                                return;
                            }
                        }
                        const elem = document.getElementById(elementId);
                        if (elem) elem.innerHTML = '--';
                    } catch(err) {
                        const elem = document.getElementById(elementId);
                        if (elem) elem.innerHTML = '--';
                    }
                }

                function buildTransmitterPopupHtml(m, tempUid) {
                    const idStr = String(m.id);
                    const lat = Number(m.lat);
                    const lon = Number(m.lon);
                    const rawStatus = (m.status || 'Active').trim();
                    let statusBadgeStyle = 'background: #dcfce7; color: #15803d; border: 1px solid #bbf7d0;';
                    if (rawStatus.toLowerCase().includes('potential')) {
                        statusBadgeStyle = 'background: #ffedd5; color: #c2410c; border: 1px solid #fed7aa;';
                    } else if (rawStatus.toLowerCase().includes('static')) {
                        statusBadgeStyle = 'background: #fef9c3; color: #a16207; border: 1px solid #fef08a;';
                    } else if (rawStatus.toLowerCase().includes('dead')) {
                        statusBadgeStyle = 'background: #fee2e2; color: #b91c1c; border: 1px solid #fecaca;';
                    } else if (rawStatus.toLowerCase().includes('inactive')) {
                        statusBadgeStyle = 'background: #f1f5f9; color: #475569; border: 1px solid #e2e8f0;';
                    }

                    const batteryVal = m.battery || '-- V';
                    const batteryColor = (batteryVal !== '-- V' && parseFloat(batteryVal) < 3.5 && parseFloat(batteryVal) > 0) ? '#dc2626' : '#16a34a';
                    const initialTemp = airTempCache[idStr] || 'Loading...';

                    return `
                        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; min-width: 230px; max-width: 270px; padding: 2px;">
                            <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px solid #f1f5f9;">
                                <span style="font-size: 16px; font-weight: 800; color: #0f172a;">${idStr}</span>
                                <span style="font-size: 10px; font-weight: 800; padding: 2px 8px; border-radius: 9999px; text-transform: uppercase; ${statusBadgeStyle}">
                                    ${m.status || 'ACTIVE'}
                                </span>
                            </div>
                            <div style="display: flex; flex-direction: column; gap: 6px; font-size: 11.5px;">
                                <div style="display: flex; justify-content: space-between; align-items: center;">
                                    <span style="color: #64748b; display: flex; align-items: center; gap: 4px;">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>
                                        Ring ID
                                    </span>
                                    <span style="font-weight: 600; color: #1e293b;">${m.birdRing || 'Unassigned'}</span>
                                </div>
                                <div style="display: flex; justify-content: space-between; align-items: flex-start;">
                                    <span style="color: #64748b; display: flex; align-items: center; gap: 4px; margin-top: 1px;">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                                        Last Fix
                                    </span>
                                    <span style="font-weight: 600; color: #1e293b; text-align: right; max-width: 150px;">${m.lastFix || '--'}</span>
                                </div>
                                <div style="display: flex; justify-content: space-between; align-items: center;">
                                    <span style="color: #64748b; display: flex; align-items: center; gap: 4px;">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="6" width="18" height="12" rx="2"/><line x1="23" y1="13" x2="23" y2="11"/></svg>
                                        Battery
                                    </span>
                                    <span style="font-weight: 600; color: ${batteryColor};">${batteryVal}</span>
                                </div>
                                <div style="display: flex; justify-content: space-between; align-items: center;">
                                    <span style="color: #64748b; display: flex; align-items: center; gap: 4px;">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>
                                        Type
                                    </span>
                                    <span style="font-weight: 700; color: #2563eb;">${m.type || 'GPS'}</span>
                                </div>
                                <div style="display: flex; justify-content: space-between; align-items: center;">
                                    <span style="color: #64748b; display: flex; align-items: center; gap: 4px;">
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#ea580c" stroke-width="2"><path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z"/></svg>
                                        Air Temp (2m)
                                    </span>
                                    <span id="${tempUid}" style="font-weight: 800; color: #ea580c;">${initialTemp}</span>
                                </div>
                            </div>
                            <div style="margin-top: 8px; padding-top: 6px; border-top: 1px solid #f1f5f9; display: flex; justify-content: space-between; font-size: 10px; color: #94a3b8; font-family: monospace;">
                                <span>Lat: ${lat.toFixed(4)}</span>
                                <span>Lon: ${lon.toFixed(4)}</span>
                            </div>
                            <div style="margin-top: 10px;">
                                <button onclick="handleGoogleEarth(${lat}, ${lon})" style="width: 100%; padding: 7px 0; background: #eff6ff; color: #1d4ed8; font-weight: 700; border-radius: 6px; border: 1px solid #bfdbfe; font-size: 10px; text-transform: uppercase; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 1px 2px rgba(0,0,0,0.04);">
                                    🌐 Google Earth
                                </button>
                            </div>
                            <div style="margin-top: 6px;">
                                <button onclick="handleFocusHistory('${idStr}')" style="width: 100%; padding: 7px 4px; background: #f8fafc; color: #1e40af; font-weight: 700; border-radius: 6px; border: 1px solid #e2e8f0; font-size: 10px; text-transform: uppercase; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px;">
                                    🕒 Focus & History
                                </button>
                            </div>
                        </div>
                    `;
                }

                // Markers Management
                const markerMap = {};
                const markerGroup = L.featureGroup().addTo(map);

                function updateMarkers(markers) {
                    const incomingIds = new Set(markers.map(m => String(m.id)));
                    
                    // Remove old markers
                    for (const id in markerMap) {
                        if (!incomingIds.has(id)) {
                            markerGroup.removeLayer(markerMap[id]);
                            delete markerMap[id];
                        }
                    }

                    // Add or update
                    markers.forEach(m => {
                        const idStr = String(m.id);
                        const lat = Number(m.lat);
                        const lon = Number(m.lon);
                        if (isNaN(lat) || isNaN(lon) || (lat === 0 && lon === 0)) return;

                        const color = getStatusColor(m.status);
                        const badgeClass = getBadgeClass(m.status);
                        
                        const icon = L.divIcon({
                            className: 'custom-pin-marker',
                            html: createPinSvg(color),
                            iconSize: [22, 36],
                            iconAnchor: [11, 36],
                            popupAnchor: [0, -42]
                        });

                        const tempUid = 'tx-temp-' + idStr;
                        const popupContent = buildTransmitterPopupHtml(m, tempUid);

                        if (markerMap[idStr]) {
                            markerMap[idStr].setLatLng([lat, lon]);
                            markerMap[idStr].setIcon(icon);
                            markerMap[idStr].setZIndexOffset(10000);
                            markerMap[idStr].setPopupContent(popupContent);
                            markerMap[idStr].off('popupopen');
                            markerMap[idStr].off('popupclose');
                            markerMap[idStr].off('click');
                            markerMap[idStr].on('popupopen', () => {
                                markerMap[idStr].closeTooltip();
                                fetchAirTemp2m(lat, lon, m.rawTimestamp, tempUid, idStr);
                            });
                            markerMap[idStr].on('popupclose', () => {
                                markerMap[idStr].openTooltip();
                            });
                            markerMap[idStr].on('click', () => {
                                if (userLocationMarker) {
                                    const ll = markerMap[idStr].getLatLng();
                                    setNavTarget(idStr, ll.lat, ll.lng);
                                }
                                if (window.webkit && window.webkit.messageHandlers.onMarkerClick) {
                                    window.webkit.messageHandlers.onMarkerClick.postMessage(idStr);
                                }
                            });
                            if (navTargetData && navTargetData.id === idStr) {
                                setNavTarget(idStr, lat, lon);
                            }
                            if (markerMap[idStr].isPopupOpen && markerMap[idStr].isPopupOpen()) {
                                fetchAirTemp2m(lat, lon, m.rawTimestamp, tempUid, idStr);
                            }
                        } else {
                            const marker = L.marker([lat, lon], {
                                icon: icon,
                                pane: 'transmitterMarkerPane',
                                zIndexOffset: 10000
                            });
                            
                            // Permanent Top PTT ID Badge
                            marker.bindTooltip(
                                `<div class="ptt-badge-label ${badgeClass}">${idStr}</div>`,
                                {
                                    permanent: true,
                                    direction: 'top',
                                    offset: [0, -32],
                                    pane: 'transmitterTooltipPane',
                                    className: 'custom-leaflet-tooltip'
                                }
                            );

                            marker.bindPopup(popupContent, { maxWidth: 290, className: 'transmitter-leaflet-popup', offset: [0, -4] });
                            marker.on('popupopen', () => {
                                marker.closeTooltip();
                                fetchAirTemp2m(lat, lon, m.rawTimestamp, tempUid, idStr);
                            });
                            marker.on('popupclose', () => {
                                marker.openTooltip();
                            });

                            marker.on('click', () => {
                                // When GPS is active, set this marker as navigation target using its current coordinates
                                if (userLocationMarker) {
                                    const ll = marker.getLatLng();
                                    setNavTarget(idStr, ll.lat, ll.lng);
                                }
                                if (window.webkit && window.webkit.messageHandlers.onMarkerClick) {
                                    window.webkit.messageHandlers.onMarkerClick.postMessage(idStr);
                                }
                            });

                            markerGroup.addLayer(marker);
                            markerMap[idStr] = marker;
                        }
                    });
                }

                // History Track Polyline & Points
                let historyPolyline = null;
                let historyPointsGroup = L.featureGroup().addTo(map);

                async function fetchMeteoArchive(lat, lon, isoTimestamp, elementId, dateElementId) {
                    const el = document.getElementById(elementId);

                    // 1. Timezone detection & local date update for this coordinate
                    const tzKey = lat.toFixed(1) + ',' + lon.toFixed(1);
                    let detectedTz = tzCoordCache[tzKey];
                    if (!detectedTz) {
                        try {
                            const tzRes = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&current=temperature_2m&timezone=auto');
                            const tzJson = await tzRes.json();
                            if (tzJson && tzJson.timezone) {
                                detectedTz = tzJson.timezone;
                                tzCoordCache[tzKey] = detectedTz;
                            }
                        } catch(e) {}
                    }

                    if (detectedTz && dateElementId) {
                        const dateEl = document.getElementById(dateElementId);
                        if (dateEl) {
                            const localDate = formatCoordinateDateTime(isoTimestamp, detectedTz, lon);
                            dateEl.innerHTML = `
                                <div style="font-size: 12px; font-weight: 700; color: #1e293b;">${localDate.dateStr}</div>
                                <div style="font-size: 10px; color: #64748b; font-weight: 500; margin-top: 1px;">Local: ${detectedTz.replace('_', ' ')}</div>
                            `;
                        }
                    }

                    if (!el) return;

                    // 2. Weather Archive / Forecast Air Temp (2m)
                    try {
                        let parsed = String(isoTimestamp || '').trim();
                        if (parsed && !parsed.endsWith('Z') && !parsed.match(/[+-]\\d{2}:?\\d{2}$/)) {
                            parsed = parsed.replace(' ', 'T') + 'Z';
                        }
                        const date = new Date(parsed);
                        if (isNaN(date.getTime())) {
                            el.innerHTML = '<div style="font-size: 11px; color: #94a3b8; text-align: center; padding: 4px;">Time unavailable</div>';
                            return;
                        }

                        const dateStr = date.toISOString().split('T')[0];
                        const utcHour = date.getUTCHours();
                        const diffDays = (Date.now() - date.getTime()) / (1000 * 3600 * 24);
                        const isArchive = diffDays > 5;

                        const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${dateStr}&end_date=${dateStr}&hourly=temperature_2m&timezone=UTC`;
                        const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&start_date=${dateStr}&end_date=${dateStr}&hourly=temperature_2m&timezone=UTC`;

                        const primaryUrl = isArchive ? archiveUrl : forecastUrl;
                        const fallbackUrl = isArchive ? forecastUrl : archiveUrl;

                        let res = null;
                        let apiUsed = isArchive ? 'Open-Meteo ERA5 (Archive)' : 'Open-Meteo (Forecast)';

                        try {
                            res = await fetch(primaryUrl);
                            if (!res.ok) throw new Error('Primary failed');
                        } catch (e) {
                            res = await fetch(fallbackUrl);
                            apiUsed = isArchive ? 'Open-Meteo (Forecast)' : 'Open-Meteo ERA5 (Archive)';
                        }

                        if (!res.ok) {
                            throw new Error('All weather endpoints failed');
                        }

                        const data = await res.json();
                        if (data && data.hourly && data.hourly.temperature_2m) {
                            const h = data.hourly;
                            const idx = (utcHour >= 0 && utcHour < 24) ? utcHour : 0;
                            const air = h.temperature_2m[idx];

                            let html = '<div style="display: flex; justify-content: center; align-items: center; margin: 6px 0;">';
                            if (air !== null && air !== undefined) {
                                html += `
                                    <div style="text-align: center;">
                                        <div style="font-size: 10px; font-weight: 700; color: #64748b; text-transform: uppercase;">Air Temp (2m)</div>
                                        <div style="font-size: 20px; font-weight: 900; color: #ea580c; margin-top: 1px;">${Number(air).toFixed(1)}°C</div>
                                    </div>`;
                            }
                            html += '</div>';
                            html += `<div style="font-size: 8px; color: #c2410c; opacity: 0.8; text-align: center; margin-top: 2px;">Source: ${apiUsed}</div>`;
                            el.innerHTML = html;
                        } else {
                            el.innerHTML = '<div style="font-size: 11px; color: #94a3b8; text-align: center; padding: 4px;">Weather Data Unavailable</div>';
                        }
                    } catch (err) {
                        el.innerHTML = '<div style="font-size: 11px; color: #94a3b8; text-align: center; padding: 4px;">Weather Data Unavailable</div>';
                    }
                }

                // Dedicated pane for history points (zIndex 550: above polyline 400, but strictly under transmitter pins 750)
                if (!map.getPane('historyPointsPane')) {
                    const hpPane = map.createPane('historyPointsPane');
                    hpPane.style.zIndex = '550';
                    hpPane.style.pointerEvents = 'auto';
                }
                const historyCanvasRenderer = L.canvas({ padding: 0.5, tolerance: 15, pane: 'historyPointsPane' });
                let historyLayersGroup = L.featureGroup().addTo(map);
                let lastHistoryHash = '';

                function drawHistoryPaths(pathsList) {
                    if (!pathsList || pathsList.length === 0) {
                        clearHistory();
                        return;
                    }
                    
                    // Compute a fingerprint of the incoming data to detect actual changes
                    const dataHash = pathsList.map(p => p.id + ':' + (p.path ? p.path.length : 0)).join('|');
                    
                    // If data hasn't changed, skip redraw entirely (preserves user zoom/pan)
                    if (dataHash === lastHistoryHash) return;
                    lastHistoryHash = dataHash;
                    
                    // Data changed — full redraw
                    historyLayersGroup.clearLayers();

                    let allLatLngs = [];

                    pathsList.forEach((hp) => {
                        const pttId = hp.id || '';
                        const color = hp.color || '#6366f1';
                        const positions = hp.path || [];

                        const validPositions = positions.filter(p => {
                            const lat = Number(p.lat);
                            const lon = Number(p.lon);
                            return !isNaN(lat) && !isNaN(lon) && lat !== 0 && lon !== 0;
                        });
                        if (validPositions.length === 0) return;

                        const latlngs = validPositions.map(p => [Number(p.lat), Number(p.lon)]);
                        allLatLngs.push(...latlngs);

                        // 1. Draw distinct colored polyline for this PTT (interactive: false so it never steals clicks from points!)
                        const polyline = L.polyline(latlngs, {
                            color: color,
                            weight: 3.5,
                            opacity: 0.85,
                            dashArray: '7, 5',
                            interactive: false
                        }).addTo(historyLayersGroup);

                        // 2. High-performance canvas rendering for EVERY single fix (strictly on top of line!)
                        const total = validPositions.length;

                        validPositions.forEach((p, index) => {
                            const isStart = index === 0;
                            const isEnd = index === total - 1;

                            const latNum = Number(p.lat);
                            const lonNum = Number(p.lon);
                            const pt = [latNum, lonNum];
                            const isGps = (p.type || '').toUpperCase() === 'GPS';

                            // Circle marker on canvas: start = deep blue, end = emerald green, intermediate = blue dot for GPS / purple for Doppler (or PTT color)
                            const dotColor = pathsList.length > 1 ? color : (isGps ? '#2563eb' : '#9333ea');
                            const circle = L.circleMarker(pt, {
                                renderer: historyCanvasRenderer,
                                pane: 'historyPointsPane',
                                radius: isEnd ? 8 : (isStart ? 7.5 : 5.5),
                                fillColor: isEnd ? '#22c55e' : (isStart ? '#1e40af' : dotColor),
                                color: '#ffffff',
                                weight: 2,
                                opacity: 1,
                                fillOpacity: 1,
                                interactive: true
                            });

                            const popupUid = 'meteo-pop-' + Math.floor(Math.random() * 1000000);
                            const dateElUid = 'history-date-' + popupUid;
                            const fixBadgeStyle = isGps 
                                ? 'background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd;' 
                                : 'background: #f3e8ff; color: #7e22ce; border: 1px solid #e9d5ff;';
                            const fixLabel = isGps ? 'GPS' : `Doppler ${p.lc ? '(LC ' + p.lc + ')' : ''}`;

                            // Coordinate formatting (HDD, HDMM, HDMS matching web app)
                            function formatDM(val, isLat) {
                                const abs = Math.abs(val || 0);
                                const deg = Math.floor(abs);
                                const min = (abs - deg) * 60;
                                const dir = isLat ? (val >= 0 ? "N" : "S") : (val >= 0 ? "E" : "W");
                                return deg + "° " + min.toFixed(3) + "' " + dir;
                            }
                            function formatDMS(val, isLat) {
                                const abs = Math.abs(val || 0);
                                const deg = Math.floor(abs);
                                const min = Math.floor((abs - deg) * 60);
                                const sec = ((abs - deg) * 60 - min) * 60;
                                const dir = isLat ? (val >= 0 ? "N" : "S") : (val >= 0 ? "E" : "W");
                                return deg + "° " + min + "' " + sec.toFixed(1) + '" ' + dir;
                            }

                            const hddStr = latNum.toFixed(5) + ", " + lonNum.toFixed(5);
                            const hdmmStr = formatDM(latNum, true) + "  " + formatDM(lonNum, false);
                            const hdmsStr = formatDMS(latNum, true) + "  " + formatDMS(lonNum, false);

                            const tzKey = latNum.toFixed(1) + ',' + lonNum.toFixed(1);
                            const cachedTz = tzCoordCache[tzKey];
                            const localDate = formatCoordinateDateTime(p.date, cachedTz, lonNum);

                            const popupHtml = `
                                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; min-width: 220px; max-width: 260px; padding: 2px;">
                                    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; border-bottom: 1px solid #f1f5f9; padding-bottom: 5px;">
                                        <span style="font-size: 14px; font-weight: 800; color: ${color};">PTT ${p.pttId || pttId}</span>
                                        <span style="font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 6px; ${fixBadgeStyle}">
                                            ${fixLabel}
                                        </span>
                                    </div>
                                    <div id="${dateElUid}" style="margin-bottom: 6px; border-bottom: 1px solid #f1f5f9; padding-bottom: 5px;">
                                        <div style="font-size: 12px; font-weight: 700; color: #1e293b;">${localDate.dateStr}</div>
                                        ${localDate.tzStr ? `<div style="font-size: 10px; color: #64748b; font-weight: 500; margin-top: 1px;">Local: ${localDate.tzStr.replace('_', ' ')}</div>` : ''}
                                    </div>
                                    <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 6px 8px; border-radius: 6px; font-family: monospace; font-size: 10px; color: #475569; margin-bottom: 6px; line-height: 1.4;">
                                        <div><b>HDD:</b> ${hddStr}</div>
                                        <div><b>HDMM:</b> ${hdmmStr}</div>
                                        <div><b>HDMS:</b> ${hdmsStr}</div>
                                    </div>
                                    ${(p.speed > 0 || p.course > 0) ? `
                                    <div style="font-size: 10px; color: #64748b; margin-bottom: 6px;">
                                        Speed: <b>${Math.round(p.speed)} km/h</b> ${p.course > 0 ? '· Course: <b>' + Math.round(p.course) + '°</b>' : ''}
                                    </div>` : ''}
                                    <div style="background: linear-gradient(135deg, #fff7ed 0%, #ffedd5 100%); border: 1px solid #fed7aa; border-radius: 8px; padding: 7px; margin-bottom: 6px;">
                                        <div style="font-size: 9.5px; font-weight: 800; color: #9a3412; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 3px; display: flex; align-items: center; gap: 4px;">
                                            ☀️ Weather Context
                                        </div>
                                        <div id="${popupUid}">
                                            <div style="display: flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 0; color: #ea580c; font-size: 10.5px; font-weight: 600;">
                                                <span style="display: inline-block; width: 10px; height: 10px; border: 2px solid #fdba74; border-top-color: #ea580c; border-radius: 50%; animation: spin 0.8s linear infinite;"></span>
                                                Loading Weather Archive...
                                            </div>
                                        </div>
                                    </div>
                                    <a href="https://earth.google.com/web/search/${latNum},${lonNum}" target="_blank" style="display: flex; align-items: center; justify-content: center; gap: 4px; padding: 5px 0; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; border-radius: 6px; text-decoration: none; font-size: 10px; font-weight: 700; text-transform: uppercase;">
                                        🌐 View on Google Earth
                                    </a>
                                </div>
                            `;

                            circle.bindPopup(popupHtml, { maxWidth: 280, className: 'custom-history-popup' });
                            circle.on('popupopen', () => {
                                fetchMeteoArchive(latNum, lonNum, p.date, popupUid, dateElUid);
                            });

                            historyLayersGroup.addLayer(circle);
                        });
                    });

                    if (allLatLngs.length > 1) {
                        map.fitBounds(L.latLngBounds(allLatLngs), { padding: [50, 50], maxZoom: 13 });
                    } else if (allLatLngs.length === 1) {
                        map.flyTo(allLatLngs[0], 11, { animate: true });
                    }
                }

                function drawHistory(positions) {
                    drawHistoryPaths([{ id: '', color: '#6366f1', path: positions }]);
                }

                function clearHistory() {
                    historyLayersGroup.clearLayers();
                    lastHistoryHash = '';
                }

                // Measurement Mode
                let isMeasuring = false;
                let measurePoints = [];
                let measurePolyline = null;
                let measureMarkers = L.featureGroup().addTo(map);

                function setMeasurementMode(enabled) {
                    isMeasuring = enabled;
                }

                function clearMeasurement() {
                    measurePoints = [];
                    if (measurePolyline) {
                        map.removeLayer(measurePolyline);
                        measurePolyline = null;
                    }
                    measureMarkers.clearLayers();
                }

                // User GPS Marker & Location Tracking (Blue Directional Arrow — cloned from Web App)
                let userLocationMarker = null;
                let userAccuracyCircle = null;
                let navTargetData = null;
                let navPolylineGlow = null;
                let navPolylineCore = null;
                let navHudControl = null;

                function updateUserLocation(lat, lon, accuracy, heading) {
                    if (isNaN(lat) || isNaN(lon)) return;
                    
                    const rotation = (heading !== null && heading !== undefined && !isNaN(heading)) ? heading : 0;
                    
                    const userIcon = L.divIcon({
                        className: 'user-gps-marker',
                        html: `
                            <svg width="40" height="40" viewBox="0 0 40 40" style="transform: rotate(${rotation}deg); transform-origin: center center; filter: drop-shadow(0 4px 6px rgba(0,0,0,0.6)); overflow: visible;">
                                <path d="M 20 4 L 34 34 L 20 28 L 6 34 Z" fill="#0ea5e9" stroke="#0284c7" stroke-width="2" stroke-linejoin="round" />
                            </svg>
                        `,
                        iconSize: [40, 40],
                        iconAnchor: [20, 20]
                    });

                    if (userLocationMarker) {
                        userLocationMarker.setLatLng([lat, lon]);
                        userLocationMarker.setIcon(userIcon);
                    } else {
                        userLocationMarker = L.marker([lat, lon], { icon: userIcon, zIndexOffset: 2000 }).addTo(map);
                        userLocationMarker.bindPopup('Your Location');
                    }

                    if (accuracy && accuracy > 0) {
                        if (userAccuracyCircle) {
                            userAccuracyCircle.setLatLng([lat, lon]).setRadius(Math.min(accuracy, 500));
                        } else {
                            userAccuracyCircle = L.circle([lat, lon], {
                                radius: Math.min(accuracy, 500),
                                color: '#0ea5e9',
                                fillColor: '#0ea5e9',
                                fillOpacity: 0.10,
                                weight: 1
                            }).addTo(map);
                        }
                    }
                    
                    // Update navigation line if navTarget is set
                    updateNavLine(lat, lon);
                }

                function clearUserLocation() {
                    if (userLocationMarker) {
                        map.removeLayer(userLocationMarker);
                        userLocationMarker = null;
                    }
                    if (userAccuracyCircle) {
                        map.removeLayer(userAccuracyCircle);
                        userAccuracyCircle = null;
                    }
                    if (navTargetData) {
                        clearNavTarget();
                    }
                }
                
                // Navigation Target & Distance Line (cloned from Web App)
                function setNavTarget(id, lat, lon) {
                    navTargetData = { id: id, lat: lat, lon: lon };
                    
                    if (userLocationMarker) {
                        const userLL = userLocationMarker.getLatLng();
                        updateNavLine(userLL.lat, userLL.lng);
                    }
                }
                
                function clearNavTarget() {
                    if (!navTargetData && !navPolylineGlow && !navPolylineCore && !navHudControl) return;
                    navTargetData = null;
                    if (navPolylineGlow) { map.removeLayer(navPolylineGlow); navPolylineGlow = null; }
                    if (navPolylineCore) { map.removeLayer(navPolylineCore); navPolylineCore = null; }
                    removeNavHud();
                }
                
                function updateNavLine(userLat, userLon) {
                    // Remove old lines
                    if (navPolylineGlow) { map.removeLayer(navPolylineGlow); navPolylineGlow = null; }
                    if (navPolylineCore) { map.removeLayer(navPolylineCore); navPolylineCore = null; }
                    removeNavHud();
                    
                    if (!navTargetData) return;

                    let targetLat = navTargetData.lat;
                    let targetLon = navTargetData.lon;
                    if (markerMap[navTargetData.id]) {
                        const mll = markerMap[navTargetData.id].getLatLng();
                        targetLat = mll.lat;
                        targetLon = mll.lng;
                        navTargetData.lat = targetLat;
                        navTargetData.lon = targetLon;
                    }
                    
                    const coords = [[userLat, userLon], [targetLat, targetLon]];
                    
                    // Glow line (outer)
                    navPolylineGlow = L.polyline(coords, {
                        color: '#065f46', weight: 14, opacity: 0.3, interactive: false
                    }).addTo(map);
                    
                    // Core navigation line (inner)
                    navPolylineCore = L.polyline(coords, {
                        color: '#10b981', weight: 7, opacity: 0.95, interactive: false
                    }).addTo(map);
                    
                    // Calculate bearing and distance
                    const dLon = (targetLon - userLon) * Math.PI / 180;
                    const lat1r = userLat * Math.PI / 180;
                    const lat2r = targetLat * Math.PI / 180;
                    const yB = Math.sin(dLon) * Math.cos(lat2r);
                    const xB = Math.cos(lat1r) * Math.sin(lat2r) - Math.sin(lat1r) * Math.cos(lat2r) * Math.cos(dLon);
                    const bearing = (Math.atan2(yB, xB) * 180 / Math.PI + 360) % 360;
                    
                    const distM = map.distance([userLat, userLon], [targetLat, targetLon]);
                    const distText = distM < 1000 ? Math.round(distM) + ' m' : (distM / 1000).toFixed(1) + ' km';
                    
                    const cardinalDirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
                    const cardinal = cardinalDirs[Math.round(bearing / 22.5) % 16];
                    
                    showNavHud(cardinal, bearing, distText, navTargetData.id);
                }
                
                function showNavHud(cardinal, bearing, distText, targetId) {
                    removeNavHud();
                    
                    const NavHudControl = L.Control.extend({
                        options: { position: 'bottomleft' },
                        onAdd: function() {
                            const container = L.DomUtil.create('div');
                            container.style.cssText = 'position:fixed;bottom:90px;left:50%;transform:translateX(-50%);z-index:1000;width:calc(100% - 32px);max-width:400px;pointer-events:auto;';
                            container.innerHTML = `
                                <div style="background:rgba(0,0,0,0.85);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-radius:14px;padding:8px 12px;display:flex;align-items:center;gap:12px;border:1px solid rgba(16,185,129,0.4);box-shadow:0 8px 32px rgba(0,0,0,0.5);">
                                    <div style="display:flex;flex-direction:column;align-items:center;flex-shrink:0;">
                                        <div style="width:36px;height:36px;border-radius:50%;border:2px solid #10b981;display:flex;align-items:center;justify-content:center;background:rgba(16,185,129,0.1);">
                                            <svg width="14" height="22" viewBox="0 0 18 28" style="transform:rotate(${Math.round(bearing)}deg);transition:transform 0.3s ease;">
                                                <polygon points="9,0 5,14 9,11 13,14" fill="#10b981" />
                                                <polygon points="9,28 5,14 9,17 13,14" fill="rgba(255,255,255,0.3)" />
                                            </svg>
                                        </div>
                                        <span style="color:#10b981;font-size:9px;font-weight:800;margin-top:1px;">${cardinal}</span>
                                    </div>
                                    <div style="display:flex;flex-direction:column;align-items:center;flex-shrink:0;">
                                        <span style="color:rgba(255,255,255,0.5);font-size:8px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;">Bearing</span>
                                        <span style="color:white;font-size:18px;font-weight:900;line-height:1;font-family:'Arial Black',sans-serif;">${Math.round(bearing)}&deg;</span>
                                    </div>
                                    <div style="width:1px;height:28px;background:rgba(255,255,255,0.15);flex-shrink:0;"></div>
                                    <div style="display:flex;flex-direction:column;align-items:center;flex:1;min-width:0;">
                                        <span style="color:rgba(255,255,255,0.5);font-size:8px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;">Distance</span>
                                        <span style="color:#10b981;font-size:18px;font-weight:900;line-height:1;font-family:'Arial Black',sans-serif;">${distText}</span>
                                    </div>
                                    <div style="width:1px;height:28px;background:rgba(255,255,255,0.15);flex-shrink:0;"></div>
                                    <div style="display:flex;flex-direction:column;align-items:center;flex-shrink:0;">
                                        <span style="color:rgba(255,255,255,0.5);font-size:8px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px;">Target</span>
                                        <span style="color:white;font-size:14px;font-weight:800;line-height:1;">${targetId}</span>
                                    </div>
                                    <div onclick="clearNavTarget();" style="flex-shrink:0;width:28px;height:28px;border-radius:50%;background:rgba(239,68,68,0.2);border:1px solid rgba(239,68,68,0.4);display:flex;align-items:center;justify-content:center;cursor:pointer;color:#ef4444;font-size:14px;font-weight:900;">✕</div>
                                </div>
                            `;
                            L.DomEvent.disableClickPropagation(container);
                            L.DomEvent.disableScrollPropagation(container);
                            return container;
                        }
                    });
                    
                    navHudControl = new NavHudControl();
                    map.addControl(navHudControl);
                }
                
                function removeNavHud() {
                    if (navHudControl) {
                        map.removeControl(navHudControl);
                        navHudControl = null;
                    }
                }

                // Map Click Events (Measurement, Temperature Weather Fetch, Native Callback)
                map.on('click', async (e) => {
                    const lat = e.latlng.lat;
                    const lon = e.latlng.lng;

                    // Always notify native host to dismiss floating drawers/popups
                    if (window.webkit && window.webkit.messageHandlers.onMapClick) {
                        window.webkit.messageHandlers.onMapClick.postMessage({ lat: lat, lon: lon });
                    }

                    if (isMeasuring) {
                        measurePoints.push([lat, lon]);
                        
                        const dot = L.circleMarker([lat, lon], {
                            radius: 5,
                            fillColor: '#3b82f6',
                            color: '#ffffff',
                            weight: 2,
                            fillOpacity: 1
                        });
                        measureMarkers.addLayer(dot);

                        if (!measurePolyline) {
                            measurePolyline = L.polyline(measurePoints, {
                                color: '#3b82f6',
                                weight: 3,
                                dashArray: '5, 5'
                            }).addTo(map);
                        } else {
                            measurePolyline.setLatLngs(measurePoints);
                        }

                        if (window.webkit && window.webkit.messageHandlers.onMeasurePoint) {
                            window.webkit.messageHandlers.onMeasurePoint.postMessage({ lat: lat, lon: lon });
                        }
                    } else if (currentActiveWeather === 'temp_new') {
                        // Fetch temperature at this coordinate from OpenWeatherMap API
                        try {
                            const url = `https://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&units=metric&appid=${WEATHER_API_KEY}`;
                            const res = await fetch(url);
                            const data = await res.json();
                            if (data && data.main) {
                                const temp = Math.round(data.main.temp);
                                const desc = (data.weather && data.weather[0] ? data.weather[0].description : 'Weather').toUpperCase();
                                const tempColor = temp > 30 ? '#ef4444' : (temp > 20 ? '#f97316' : (temp > 10 ? '#eab308' : '#3b82f6'));
                                
                                const popupContent = `
                                    <div style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; padding: 2px 4px; text-align: center; min-width: 100px;">
                                        <div style="font-size: 9px; color: #94a3b8; font-weight: 700; letter-spacing: 0.5px; margin-bottom: 2px;">${desc}</div>
                                        <div style="font-size: 22px; font-weight: 800; color: ${tempColor}; line-height: 1.1;">${temp}°C</div>
                                        <div style="font-size: 9px; color: #64748b; margin-top: 4px;">${lat.toFixed(3)}°, ${lon.toFixed(3)}°</div>
                                    </div>
                                `;
                                L.popup({ className: 'weather-temp-popup', closeButton: true, offset: [0, -6] })
                                    .setLatLng([lat, lon])
                                    .setContent(popupContent)
                                    .openOn(map);
                            }
                        } catch(err) {
                            console.error("Temperature fetch error:", err);
                        }
                    }
                });

                function flyToCoord(lat, lon, zoom = 11) {
                    map.flyTo([lat, lon], zoom, { animate: true, duration: 1.2 });
                }
            </script>
        </body>
        </html>
        """
    }
}
