import Foundation

/// Release 资产筛选与评分。规则与 manifest-generator §4.3 一致。
public enum AssetResolver {
    private static let excludedSuffixes = [".sha256", ".sha256sum", ".sig", ".asc", ".json", ".txt", ".md"]
    private static let excludedPlatformPattern = "(^|[^a-z0-9])(windows|win32|win64|win|linux|ubuntu|debian|fedora|appimage|raspberry|rpi|android|ios|osx32|freebsd|openbsd|netbsd)([^a-z0-9]|$)"

    public static func format(for name: String) -> ArtifactFormat {
        let lower = name.lowercased()
        if lower.hasSuffix(".tar.gz") || lower.hasSuffix(".tgz") || lower.hasSuffix(".tar") { return .tar }
        if lower.hasSuffix(".dmg") { return .dmg }
        if lower.hasSuffix(".iso") { return .iso }
        if lower.hasSuffix(".zip") { return .zip }
        if lower.hasSuffix(".pkg") { return .pkg }
        if lower.hasSuffix(".app") { return .app }
        return .unknown
    }

    public static func isExcluded(_ name: String) -> Bool {
        let lower = name.lowercased()
        return excludedSuffixes.contains(where: { lower.hasSuffix($0) })
    }

    /// 非 macOS 平台资产（Windows/Linux/移动端/32 位 OSX）必须排除。
    public static func isPlatformExcluded(_ name: String) -> Bool {
        name.lowercased().range(of: excludedPlatformPattern, options: .regularExpression) != nil
    }

    /// 从文件名提取架构词；同时出现 arm 与 x86 视为 universal。
    public static func architectureHint(for name: String) -> Arch? {
        let lower = name.lowercased()
        if lower.range(of: "(^|[^a-z0-9])universal(2)?([^a-z0-9]|$)", options: .regularExpression) != nil {
            return .universal
        }
        let arm = lower.range(of: "(^|[^a-z0-9])(arm64e?|aarch64)([^a-z0-9]|$)", options: .regularExpression) != nil ||
            lower.range(of: "apple[ _-]?silicon", options: .regularExpression) != nil
        let x86 = lower.range(of: "(^|[^a-z0-9])(x86[_-]?64|x64|amd64|intel)([^a-z0-9]|$)", options: .regularExpression) != nil
        if arm && x86 { return .universal }
        if arm { return .arm64 }
        if x86 { return .x86_64 }
        return nil
    }

    public static func candidate(for asset: ReleaseAsset, target: Arch) -> AssetCandidate {
        let format = format(for: asset.name)
        let architecture = architectureHint(for: asset.name)
        var eligibility: AssetEligibility = .eligible

        if isPlatformExcluded(asset.name) {
            eligibility = .unsupportedPlatform
        } else if isExcluded(asset.name) {
            eligibility = .unsupportedFormat
        } else {
            switch format {
            case .unknown:
                eligibility = .unsupportedFormat
            case .pkg:
                eligibility = .pkgUnsupported
            case .dmg, .zip, .tar, .iso, .app:
                switch target {
                case .universal:
                    eligibility = architecture == .universal ? .eligible : .architectureMismatch(expected: target, found: architecture)
                case .x86_64, .arm64:
                    if let architecture, architecture != target, architecture != .universal {
                        eligibility = .architectureMismatch(expected: target, found: architecture)
                    }
                }
            }
        }

        var score = 0
        if architecture == .universal { score += 50 }
        if architecture == target { score += 30 }
        if architecture == nil { score += 10 }
        let lower = asset.name.lowercased()
        if lower.range(of: "mac|macos|osx|darwin", options: .regularExpression) != nil { score += 5 }
        if format == .dmg { score += 5 }
        if format == .iso { score += 4 }

        return AssetCandidate(
            id: asset.id,
            name: asset.name,
            size: asset.size,
            downloadURL: asset.downloadURL,
            digest: asset.digest,
            contentType: asset.contentType,
            format: format,
            architecture: architecture,
            eligibility: eligibility,
            score: score
        )
    }

    /// 返回全部候选（含不合格项），合格优先，再按评分、大小、id 降序。
    public static func resolve(assets: [ReleaseAsset], target: Arch) -> [AssetCandidate] {
        assets.map { candidate(for: $0, target: target) }.sorted { lhs, rhs in
            if lhs.eligibility.isEligible != rhs.eligibility.isEligible {
                return lhs.eligibility.isEligible
            }
            if lhs.score != rhs.score { return lhs.score > rhs.score }
            if lhs.size != rhs.size { return lhs.size > rhs.size }
            return lhs.id > rhs.id
        }
    }

    public static func best(in candidates: [AssetCandidate]) -> AssetCandidate? {
        candidates.first(where: { $0.eligibility.isEligible })
    }
}
