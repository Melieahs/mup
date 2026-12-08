import Foundation

public enum ManifestBuilder {
    /// 固定键顺序：schemaVersion,id,name,version,description,homepage,license,vendor,
    /// upstream,os,artifacts,update,uninstall,notes,provenance。
    public static func build(
        fields: GenFields,
        origin: ManifestOrigin,
        syncedAt: Date = Date(),
        convertedAt: Date = Date(),
        unchecked: Bool = false,
        extraNotes: [String] = []
    ) -> JSONValue {
        let arch = Arch(rawValue: fields.arch)
        let strategy = UpdateStrategy(rawValue: fields.strategy)
        let homepage = fields.homepage.isEmpty ? defaultHomepage(for: origin) : fields.homepage
        let vendor = fields.vendor.isEmpty ? defaultVendor(bundleId: fields.bundleId) : fields.vendor
        let synced = iso8601(syncedAt)
        var upstream: [(String, JSONValue?)] = [
            ("source", .string(origin.upstreamSource)),
            ("ref", .string(origin.upstreamRef)),
            ("url", .string(upstreamURL(for: origin, fields: fields))),
            ("syncedAt", .string(synced)),
        ]
        if case .github(_, _, let commit) = origin, let commit, !commit.isEmpty {
            upstream.append(("commit", .string(commit)))
        }

        let os = jsonObject([
            ("min", JSONValue.from(fields.minOS)),
            ("arch", arch.map { .array([.string($0.rawValue)]) }),
        ])

        let artifact = jsonObject([
            ("type", .string("app")),
            ("format", .string(serializedFormat(fields.format))),
            ("url", JSONValue.from(fields.url)),
            ("sha256", JSONValue.from(fields.sha256)),
            ("size", .from(fields.size)),
            ("arch", arch.map { .array([.string($0.rawValue)]) }),
            ("bundleId", JSONValue.from(fields.bundleId)),
            ("bundleName", JSONValue.from(fields.bundleName)),
            ("install", jsonObject([
                ("scope", JSONValue.from(fields.installScope)),
                ("dir", JSONValue.from(fields.installDir)),
            ])),
        ])

        let uninstall = jsonObject([
            ("bundleIds", fields.bundleId.isEmpty ? nil : .array([.string(fields.bundleId)])),
        ])

        let note = notes(fields: fields, extraNotes: extraNotes, unchecked: unchecked)
        let manifest = jsonObject([
            ("schemaVersion", .int(1)),
            ("id", JSONValue.from(fields.id)),
            ("name", JSONValue.from(fields.name)),
            ("version", JSONValue.from(fields.version)),
            ("description", JSONValue.from(truncate(fields.description, limit: 200))),
            ("homepage", JSONValue.from(homepage)),
            ("license", JSONValue.from(fields.license)),
            ("vendor", JSONValue.from(vendor)),
            ("upstream", .object(upstream.compactMap { key, value in value.map { (key, $0) } })),
            ("os", os),
            ("artifacts", .array([artifact])),
            ("update", jsonObject([("strategy", strategy.map { .string($0.rawValue) })])),
            ("uninstall", uninstall),
            ("notes", JSONValue.from(note)),
            ("provenance", jsonObject([
                ("converter", jsonObject([
                    ("name", .string("mup-gen")),
                    ("version", .string(MupGenVersion.current)),
                    ("protocol", .int(1)),
                ])),
                ("convertedAt", .string(iso8601(convertedAt))),
                ("sourceRepo", .string(origin.sourceRepo)),
            ])),
        ])
        return manifest
    }

    public static func serialize(
        fields: GenFields,
        origin: ManifestOrigin,
        syncedAt: Date = Date(),
        convertedAt: Date = Date(),
        unchecked: Bool = false,
        extraNotes: [String] = []
    ) -> String {
        build(
            fields: fields,
            origin: origin,
            syncedAt: syncedAt,
            convertedAt: convertedAt,
            unchecked: unchecked,
            extraNotes: extraNotes
        ).serialized()
    }

    public static func iso8601(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    public static func serializedFormat(_ format: ArtifactFormat) -> String {
        switch format {
        case .dmg: return "dmg"
        case .zip: return "zip"
        case .tar: return "tar"
        case .pkg: return "pkg"
        case .iso: return "iso"
        case .app: return "app"
        case .unknown: return "zip"
        }
    }

    public static func truncate(_ value: String, limit: Int) -> String {
        guard value.count > limit else { return value }
        return String(value.prefix(limit))
    }

    private static func defaultHomepage(for origin: ManifestOrigin) -> String {
        switch origin {
        case .github(let repo, _, _): return "https://github.com/" + repo
        case .localApp: return ""
        // 直链没有可推断的主页；留空，由用户自行填写。
        case .directUrl: return ""
        }
    }

    private static func upstreamURL(for origin: ManifestOrigin, fields: GenFields) -> String {
        switch origin {
        case .github(let repo, _, _): return "https://github.com/" + repo
        case .localApp: return fields.url
        case .directUrl(let url): return url
        }
    }

    private static func defaultVendor(bundleId: String) -> String {
        guard let first = bundleId.split(separator: ".").first else { return "" }
        return String(first)
    }

    private static func notes(fields: GenFields, extraNotes: [String], unchecked: Bool) -> String? {
        var notes = extraNotes
        if fields.sha256.isEmpty {
            notes.append("sha256 未提供；update.strategy 为 manual")
        }
        if unchecked {
            notes.append("字段未经资产检查")
        }
        let joined = notes.filter { !$0.isEmpty }.joined(separator: "; ")
        return joined.isEmpty ? nil : truncate(joined, limit: 500)
    }
}
