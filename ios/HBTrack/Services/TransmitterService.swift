import Foundation
import FirebaseFirestore
import UIKit
import CoreLocation

class TransmitterService {
    static let shared = TransmitterService()
    private init() {}
    
    // In-memory caching
    private var cachedTransmitters: [Transmitter]?
    private var cachedBirds: [Bird]?
    private var cachedPositions: [Position]?
    private var cachedAlerts: [Alert]?
    private var lastCacheTime: Date?
    private let cacheTTL: TimeInterval = 300 // 5 minutes
    private var historyCache: [String: [(startMs: Double, endMs: Double, cachedAt: Date, positions: [Position])]] = [:]
    private let historyCacheTTL: TimeInterval = 900 // 15 minutes
    
    func invalidateCache() {
        cachedTransmitters = nil
        cachedBirds = nil
        cachedPositions = nil
        cachedAlerts = nil
        lastCacheTime = nil
        historyCache.removeAll()
    }
    
    func fetchAllTransmitters(forceRefresh: Bool = false) async throws -> [Transmitter] {
        if !forceRefresh, let cached = cachedTransmitters, let last = lastCacheTime, Date().timeIntervalSince(last) < cacheTTL {
            return cached
        }
        
        var transmitters: [Transmitter] = try await FirestoreService.shared.getDocuments(collection: "transmitters")
        var knownPids = Set(transmitters.map { $0.platform_id.trimmingCharacters(in: .whitespacesAndNewlines) })
        
        // Only scan recent positions/argos_positions if transmitters collection is empty (cloud pipeline promotes new PTTs directly)
        if transmitters.isEmpty {
            let db = FirestoreService.shared.db
            do {
                let snap = try await db.collection("positions").order(by: "timestamp", descending: true).limit(to: 100).getDocuments()
                for doc in snap.documents {
                    let data = doc.data()
                    let pid = String(describing: data["transmitter_id"] ?? data["platformId"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    if !pid.isEmpty && !knownPids.contains(pid) {
                        knownPids.insert(pid)
                        let tx = Transmitter(
                            id: doc.documentID,
                            platform_id: pid,
                            status: "Active",
                            derived_status: "Active",
                            last_fix: data["timestamp"] as? String
                        )
                        transmitters.append(tx)
                    }
                }
            } catch {
                print("Warning: positions discovery: \(error)")
            }
            
            do {
                let snap = try await db.collection("argos_positions").order(by: "timestamp", descending: true).limit(to: 100).getDocuments()
                for doc in snap.documents {
                    let data = doc.data()
                    let pid = String(describing: data["platformId"] ?? data["transmitter_id"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    if !pid.isEmpty && !knownPids.contains(pid) {
                        knownPids.insert(pid)
                        let tx = Transmitter(
                            id: doc.documentID,
                            platform_id: pid,
                            status: "Active",
                            derived_status: "Active",
                            last_fix: data["timestamp"] as? String
                        )
                        transmitters.append(tx)
                    }
                }
            } catch {
                print("Warning: argos_positions discovery: \(error)")
            }
        }
        
        self.cachedTransmitters = transmitters
        self.lastCacheTime = Date()
        return transmitters
    }
    
    func fetchAllBirds(forceRefresh: Bool = false) async throws -> [Bird] {
        if !forceRefresh, let cached = cachedBirds, let last = lastCacheTime, Date().timeIntervalSince(last) < cacheTTL {
            return cached
        }
        
        let birds: [Bird] = try await FirestoreService.shared.getDocuments(collection: "birds")
        self.cachedBirds = birds
        return birds
    }
    
    /**
     * Efficiently fetches the latest positions for all transmitters using batch queries.
     * Prevents Firestore thread exhaustion / internal assertion failures,
     * and seamlessly falls back to direct transmitter coordinates when available.
     */
    func fetchLatestPositionsPerTransmitter(for transmitters: [Transmitter], forceRefresh: Bool = false) async throws -> [Position] {
        if !forceRefresh, let cached = cachedPositions, let last = lastCacheTime, Date().timeIntervalSince(last) < cacheTTL {
            return cached
        }
        
        let db = FirestoreService.shared.db
        let decoder = Firestore.Decoder()
        var latestPositionsByTx: [String: Position] = [:]
        
        // Helper to ingest a position and keep only the latest fix per transmitter
        let ingestPosition: (Position) -> Void = { mutPos in
            var pos = mutPos
            guard pos.lat != 0, pos.lon != 0, !pos.lat.isNaN, !pos.lon.isNaN, abs(pos.lat) <= 90, abs(pos.lon) <= 180 else { return }
            
            let trueDate = pos.locationDate ?? pos.timestamp
            pos.timestamp = trueDate
            pos.locationDate = trueDate

            let keys = [pos.transmitter_id, pos.platformId].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            for key in keys {
                if let existing = latestPositionsByTx[key] {
                    if pos.timestamp > existing.timestamp {
                        latestPositionsByTx[key] = pos
                    }
                } else {
                    latestPositionsByTx[key] = pos
                }
            }
        }
        
        // Only query recent positions/argos_positions if any transmitter lacks directCoordinate on its summary doc
        let needsPositionLookup = transmitters.contains { $0.directCoordinate == nil }
        if needsPositionLookup {
            do {
                let snap = try await db.collection("positions")
                    .order(by: "timestamp", descending: true)
                    .limit(to: 150)
                    .getDocuments()
                
                for doc in snap.documents {
                    if let pos = try? doc.data(as: Position.self, decoder: decoder) {
                        ingestPosition(pos)
                    }
                }
            } catch {
                print("Warning: Could not fetch from positions collection: \(error)")
            }
            
            do {
                let snap = try await db.collection("argos_positions")
                    .order(by: "timestamp", descending: true)
                    .limit(to: 150)
                    .getDocuments()
                
                for doc in snap.documents {
                    if let pos = try? doc.data(as: Position.self, decoder: decoder) {
                        ingestPosition(pos)
                    }
                }
            } catch {
                print("Warning: Could not fetch from argos_positions collection: \(error)")
            }
        }
        
        // 3. Match transmitters and fallback to direct coordinates when not in recent batches
        var resultPositions: [Position] = []
        for transmitter in transmitters {
            let pid = transmitter.platform_id.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !pid.isEmpty else { continue }
            let docId = (transmitter.id ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            
            if let pos = latestPositionsByTx[pid] ?? (docId.isEmpty ? nil : latestPositionsByTx[docId]) {
                // If transmitter document itself has a last_fix with coordinates that are newer or equal, prefer the transmitter's coordinates
                if let directCoord = transmitter.directCoordinate, let txLastFix = transmitter.last_fix {
                    let txDateMs = DateFormatters.fastParseTimestampMs(txLastFix)
                    let posDateMs = pos.timestampMs > 0 ? pos.timestampMs : DateFormatters.fastParseTimestampMs(pos.timestamp)
                    if txDateMs >= posDateMs {
                        let directPos = Position(
                            id: "tx-direct-\(docId.isEmpty ? pid : docId)",
                            transmitter_id: pid,
                            platformId: pid,
                            timestamp: txLastFix,
                            lat: directCoord.latitude,
                            lon: directCoord.longitude,
                            lc: "3",
                            is_kalman: false,
                            speed_kmh: 0,
                            course: 0,
                            satellite: "GPS",
                            locationType: "GPS",
                            timestampMs: txDateMs,
                            locationDate: txLastFix
                        )
                        resultPositions.append(directPos)
                        continue
                    }
                }
                resultPositions.append(pos)
            } else if let directCoord = transmitter.directCoordinate {
                let fallbackPos = Position(
                    id: "tx-direct-\(docId.isEmpty ? pid : docId)",
                    transmitter_id: pid,
                    platformId: pid,
                    timestamp: transmitter.last_fix ?? ISO8601DateFormatter().string(from: Date()),
                    lat: directCoord.latitude,
                    lon: directCoord.longitude,
                    lc: "3",
                    is_kalman: false,
                    speed_kmh: 0,
                    course: 0,
                    satellite: "GPS",
                    locationType: "GPS",
                    locationDate: transmitter.last_fix
                )
                resultPositions.append(fallbackPos)
            }
        }
        
        self.cachedPositions = resultPositions
        self.lastCacheTime = Date()
        return resultPositions
    }
    
    /**
     * Cloned directly from Web App `getHistoricalPositions` in `firestoreService.ts`.
     * High-speed, indexed queries with instant in-memory timestamp & coordinate deduplication.
     */
    func fetchHistoricalPositions(transmitterIds: [String], startDate: Date, endDate: Date, locationType: String? = nil) async throws -> [String: [Position]] {
        let db = FirestoreService.shared.db
        let startMs = startDate.timeIntervalSince1970 * 1000.0
        let endMs = endDate.timeIntervalSince1970 * 1000.0
        let isoFormatter = ISO8601DateFormatter()
        isoFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let startBufferIso = isoFormatter.string(from: startDate.addingTimeInterval(-86400))
        let endBufferIso = isoFormatter.string(from: endDate.addingTimeInterval(86400))
        let endGraceMs = 300_000.0 // 5 minutes
        var results: [String: [Position]] = [:]
        
        func parseCoord(_ val: Any?) -> Double? {
            if let d = val as? Double { return d }
            if let num = val as? NSNumber { return num.doubleValue }
            if let s = val as? String { return Double(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
            return nil
        }
        
        for pttId in transmitterIds {
            let pidStr = pttId.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !pidStr.isEmpty else { continue }

            // Check in-memory range-covering cache first (0 Firestore reads on cache hit)
            let now = Date()
            let validEntries = (historyCache[pidStr] ?? []).filter { now.timeIntervalSince($0.cachedAt) < historyCacheTTL }
            historyCache[pidStr] = validEntries.isEmpty ? nil : validEntries
            if let covered = validEntries.first(where: { $0.startMs <= startMs && $0.endMs + endGraceMs >= endMs }) {
                results[pidStr] = covered.positions.filter { $0.timestampMs >= startMs && $0.timestampMs <= endMs }
                continue
            }

            var seenKeys = Set<String>()
            var pttDocs: [Position] = []
            
            // Helper matching processDoc in firestoreService.ts
            let processDoc: ([String: Any], String) -> Void = { d, docId in
                let rawDataStr = (d["rawData"] as? String ?? d["raw_data"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                let knownGpsDate = !rawDataStr.isEmpty ? ArgosAPIService.knownRawLocationDates[rawDataStr] : nil
                
                let rawLocType = (d["locationType"] as? String)?.uppercased() ?? ""
                let rawLc = (d["lc"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                let isGps = rawLocType.contains("GPS") || (rawLocType.isEmpty && (rawLc.isEmpty || rawLc == "GPS"))
                
                // Prioritize actual GPS Location Date over satellite message reception date
                let rawTs: String? = {
                    if let s = d["locationDate"] as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return s }
                    if let s = d["gpsLocDate"] as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return s }
                    if let loc = d["location"] as? [String: Any], let s = loc["locationDate"] as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return s }
                    if let known = knownGpsDate { return known }
                    if !isGps {
                        if let s = d["timestamp"] as? String { return s }
                        if let s = d["date"] as? String { return s }
                        if let s = d["msgDatetime"] as? String { return s }
                        if let s = d["bestDate"] as? String { return s }
                        if let ts = d["timestamp"] as? Timestamp {
                            return ISO8601DateFormatter().string(from: ts.dateValue())
                        }
                        if let ts = d["date"] as? Timestamp {
                            return ISO8601DateFormatter().string(from: ts.dateValue())
                        }
                    }
                    return nil
                }()
                guard let validRawTs = rawTs else { return }
                let docTs = DateFormatters.fastParseTimestampMs(validRawTs)
                if docTs.isNaN || docTs < startMs || docTs > endMs { return }
                
                let rawLat = parseCoord(d["lat"]) ?? parseCoord(d["latitude"])
                let rawLon = parseCoord(d["lon"]) ?? parseCoord(d["longitude"])
                guard let lat = rawLat, var lon = rawLon, lat != 0, lon != 0, !lat.isNaN, !lon.isNaN, abs(lat) <= 90, abs(lon) <= 180 else {
                    return
                }
                
                // Auto-correct negative longitude for transmitter 242086
                if pidStr == "242086" && lon < 0 {
                    lon = abs(lon)
                }
                
                let dedupeKey = "\(Int64(docTs / 1000))_\(String(format: "%.4f", lat))_\(String(format: "%.4f", lon))"
                if seenKeys.contains(dedupeKey) { return }
                seenKeys.insert(dedupeKey)
                
                let rawType = (d["locationType"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                let sat = ((d["satellite"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
                
                let locType: String = {
                    if rawType == "GPS" || rawType.contains("GPS") || rawLc == "GPS" || rawLc == "G" || sat == "GPS" { return "GPS" }
                    if rawType == "DOPPLER" || rawType.contains("DOPPLER") { return "Doppler" }
                    if ["3", "2", "1", "0", "A", "B", "Z"].contains(rawLc) { return "Doppler" }
                    return "GPS"
                }()
                
                let speed = parseCoord(d["speed_kmh"]) ?? parseCoord(d["speed"]) ?? 0.0
                let course = parseCoord(d["course"]) ?? 0.0
                
                let pos = Position(
                    id: (d["id"] as? String) ?? docId,
                    transmitter_id: pidStr,
                    platformId: pidStr,
                    timestamp: rawTs,
                    lat: lat,
                    lon: lon,
                    lc: rawLc.isEmpty ? (locType == "GPS" ? "GPS" : "3") : rawLc,
                    is_kalman: d["is_kalman"] as? Bool ?? false,
                    speed_kmh: speed,
                    course: course,
                    satellite: sat.isEmpty ? (locType == "GPS" ? "GPS" : "") : sat,
                    locationType: locType,
                    timestampMs: docTs,
                    locationDate: (d["locationDate"] as? String) ?? (d["gpsLocDate"] as? String) ?? knownGpsDate,
                    messageDate: d["msgDatetime"] as? String,
                    rawData: rawDataStr
                )
                pttDocs.append(pos)
            }
            
            // Helper to execute bounded date-range query (falls back to capped field query if composite index is absent)
            func fetchAndProcess(_ col: String, field: String, val: Any) async {
                do {
                    let snap = try await db.collection(col)
                        .whereField(field, isEqualTo: val)
                        .whereField("timestamp", isGreaterThanOrEqualTo: startBufferIso)
                        .whereField("timestamp", isLessThanOrEqualTo: endBufferIso)
                        .order(by: "timestamp", descending: false)
                        .getDocuments()
                    for doc in snap.documents {
                        processDoc(doc.data(), doc.documentID)
                    }
                } catch {
                    if let fallbackSnap = try? await db.collection(col)
                        .whereField(field, isEqualTo: val)
                        .limit(to: 5000)
                        .getDocuments() {
                        for doc in fallbackSnap.documents {
                            processDoc(doc.data(), doc.documentID)
                        }
                    }
                }
            }
            
            // Query authoritative argos_positions first; only query legacy positions if empty (cuts reads by ~50-85%)
            await fetchAndProcess("argos_positions", field: "platformId", val: pidStr)
            if pttDocs.isEmpty {
                await fetchAndProcess("positions", field: "transmitter_id", val: pidStr)
            }
            
            // Sort chronologically using pre-parsed timestampMs (nanosecond speed)
            pttDocs.sort { $0.timestampMs < $1.timestampMs }
            if historyCache.count >= 40 && historyCache[pidStr] == nil {
                historyCache.removeAll()
            }
            var nextCache = validEntries.suffix(3) + [(startMs: startMs, endMs: endMs, cachedAt: Date(), positions: pttDocs)]
            historyCache[pidStr] = Array(nextCache)
            results[pidStr] = pttDocs
        }
        
        return results
    }
    
    func fetchHistoricalPositions(transmitterId: String, startDate: Date, endDate: Date, locationType: String? = nil) async throws -> [Position] {
        let dict = try await fetchHistoricalPositions(transmitterIds: [transmitterId], startDate: startDate, endDate: endDate, locationType: locationType)
        return dict[transmitterId] ?? []
    }
    
    func subscribeToPositions(onChange: @escaping ([Position]) -> Void) -> ListenerRegistration {
        return FirestoreService.shared.db
            .collection("positions")
            .order(by: "timestamp", descending: true)
            .limit(to: 50)
            .addSnapshotListener { snapshot, error in
                guard let documents = snapshot?.documents else { return }
                let positions = documents.compactMap { try? $0.data(as: Position.self, decoder: Firestore.Decoder()) }
                onChange(positions)
            }
    }
    
    func fetchAlerts(forceRefresh: Bool = false) async throws -> [Alert] {
        if !forceRefresh, let cached = cachedAlerts, let last = lastCacheTime, Date().timeIntervalSince(last) < cacheTTL {
            return cached
        }
        
        let snapshot = try await FirestoreService.shared.db
            .collection("alerts")
            .whereField("status", isEqualTo: "active")
            .limit(to: 50)
            .getDocuments()
            
        let alerts = snapshot.documents.compactMap { try? $0.data(as: Alert.self, decoder: Firestore.Decoder()) }
        self.cachedAlerts = alerts
        return alerts
    }
}
