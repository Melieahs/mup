import Foundation

// MARK: - 输入与字段

/// 生成器输入模式。两种模式互斥，切换时由 UI 负责确认未保存修改。
public enum InputMode: String, Sendable, CaseIterable, Identifiable {
    case github
    case localApp
    case directUrl

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .github: return "GitHub Release"
        case .localApp: return "本地 .app"
        case .directUrl: return "下载链接"
        }
    }

    /// 模式说明，显示在输入区顶部。
    public var subtitle: String {
        switch self {
        case .github: return "从 GitHub 仓库的 Release 资产生成 manifest。"
        case .localApp: return "从本地 .app 生成 manifest，需要同时填写下载地址。"
        case .directUrl: return "给一个 https 下载链接，自动下载、识别应用并生成 manifest。"
        }
    }
}

/// manifest 中可编辑的字段。用于字段来源徽标、校验定位与重置。
public enum FieldKey: String, Sendable, CaseIterable, Identifiable {
    case id
    case name
    case version
    case description
    case homepage
    case license
    case vendor
    case bundleId
    case bundleName
    case minOS
    case arch
    case url
    case format
    case sha256
    case size
    case strategy
    case installScope
    case installDir

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .id: return "id"
        case .name: return "name"
        case .version: return "version"
        case .description: return "description"
        case .homepage: return "homepage"
        case .license: return "license"
        case .vendor: return "vendor"
        case .bundleId: return "bundleId"
        case .bundleName: return "bundleName"
        case .minOS: return "os.min"
        case .arch: return "arch"
        case .url: return "url"
        case .format: return "format"
        case .sha256: return "sha256"
        case .size: return "size"
        case .strategy: return "update.strategy"
        case .installScope: return "install.scope"
        case .installDir: return "install.dir"
        }
    }
}

/// 字段来源。用户一旦编辑，来源变为 .user；重置恢复推断值。
public enum FieldSource: String, Sendable, CaseIterable {
    case plist
    case github
    case calculated
    case url
    case user

    public var title: String {
        switch self {
        case .plist: return "plist"
        case .github: return "GitHub"
        case .calculated: return "计算"
        case .url: return "url"
        case .user: return "用户"
        }
    }
}

// MARK: - 架构与格式

public enum Arch: String, Codable, Sendable, CaseIterable, Identifiable {
    case x86_64
    case arm64
    case universal

    public var id: String { rawValue }
    public var title: String { rawValue }
}

public enum ArtifactFormat: String, Sendable, CaseIterable {
    case dmg
    case zip
    case tar
    case pkg
    case iso
    case app
    case unknown

    public var title: String { rawValue }

    /// Infers the artifact format from a URL's path extension. Nil when the
    /// extension is unrecognised (served by a redirect or an opaque path).
    public static func fromURL(_ raw: String) -> ArtifactFormat? {
        guard let url = URL(string: raw) else { return nil }
        let name = url.lastPathComponent.lowercased()
        if name.hasSuffix(".tar.gz") || name.hasSuffix(".tgz") || name.hasSuffix(".tar") { return .tar }
        if name.hasSuffix(".dmg") { return .dmg }
        if name.hasSuffix(".iso") { return .iso }
        if name.hasSuffix(".zip") { return .zip }
        if name.hasSuffix(".pkg") { return .pkg }
        return nil
    }
}

public enum UpdateStrategy: String, Sendable, CaseIterable, Identifiable {
    case selfUpdate = "self"
    case managed
    case manual

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .selfUpdate: return "self（应用内更新）"
        case .managed: return "managed（mup 管理）"
        case .manual: return "manual（手动）"
        }
    }
}

public enum ManifestOrigin: Sendable, Equatable {
    case github(repo: String, tag: String, commit: String?)
    case localApp(name: String)
    case directUrl(url: String)

    public var upstreamSource: String {
        switch self {
        case .github: return "github"
        case .localApp: return "local-app"
        case .directUrl: return "direct-url"
        }
    }

    public var upstreamRef: String {
        switch self {
        case .github(let repo, _, _): return repo
        case .localApp(let name): return name
        case .directUrl(let url): return ManifestOrigin.urlRef(url)
        }
    }

    public var sourceRepo: String {
        switch self {
        case .github(let repo, _, _): return "github:" + repo
        case .localApp: return "local-app"
        case .directUrl: return "direct-url"
        }
    }

    /// 下载链接作为上游标识：host + path，丢弃 query（签名参数会过期）。
    static func urlRef(_ raw: String) -> String {
        guard let url = URL(string: raw), let host = url.host, !host.isEmpty else { return raw }
        return host + url.path
    }
}

// MARK: - GitHub 数据

public struct LicenseInfo: Codable, Sendable, Equatable {
    public let spdxId: String?
    public let name: String?

    public init(spdxId: String?, name: String?) {
        self.spdxId = spdxId
        self.name = name
    }

    enum CodingKeys: String, CodingKey {
        case spdxId = "spdx_id"
        case name
    }
}

public struct RepoPermissions: Codable, Sendable, Equatable {
    public let admin: Bool?
    public let push: Bool?
    public let maintain: Bool?
    public let triage: Bool?
    public let pull: Bool?

    public init(admin: Bool? = nil, push: Bool? = nil, maintain: Bool? = nil, triage: Bool? = nil, pull: Bool? = nil) {
        self.admin = admin
        self.push = push
        self.maintain = maintain
        self.triage = triage
        self.pull = pull
    }
}

public struct RepoInfo: Codable, Sendable, Equatable {
    public let fullName: String
    public let description: String?
    public let htmlURL: URL
    public let defaultBranch: String?
    public let license: LicenseInfo?
    public let permissions: RepoPermissions?
    public let archived: Bool?

    public init(
        fullName: String,
        description: String? = nil,
        htmlURL: URL,
        defaultBranch: String? = nil,
        license: LicenseInfo? = nil,
        permissions: RepoPermissions? = nil,
        archived: Bool? = nil
    ) {
        self.fullName = fullName
        self.description = description
        self.htmlURL = htmlURL
        self.defaultBranch = defaultBranch
        self.license = license
        self.permissions = permissions
        self.archived = archived
    }

    enum CodingKeys: String, CodingKey {
        case fullName = "full_name"
        case description
        case htmlURL = "html_url"
        case defaultBranch = "default_branch"
        case license
        case permissions
        case archived
    }
}

public struct ReleaseAsset: Codable, Sendable, Equatable, Identifiable {
    public let id: Int64
    public let name: String
    public let size: Int64
    public let downloadURL: URL
    public let digest: String?
    public let contentType: String?

    public init(id: Int64, name: String, size: Int64, downloadURL: URL, digest: String? = nil, contentType: String? = nil) {
        self.id = id
        self.name = name
        self.size = size
        self.downloadURL = downloadURL
        self.digest = digest
        self.contentType = contentType
    }

    enum CodingKeys: String, CodingKey {
        case id
        case name
        case size
        case downloadURL = "browser_download_url"
        case digest
        case contentType = "content_type"
    }

    /// digest 形如 "sha256:<64 hex>"。非 sha256 或缺省返回 nil。
    public var sha256FromDigest: String? {
        guard let digest else { return nil }
        let parts = digest.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2, parts[0].lowercased() == "sha256" else { return nil }
        let value = parts[1].lowercased()
        guard value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
        return value
    }
}

public struct ReleaseInfo: Codable, Sendable, Equatable {
    public let tagName: String
    public let name: String?
    public let body: String?
    public let targetCommitish: String?
    public let htmlURL: URL?
    public let publishedAt: String?
    public let assets: [ReleaseAsset]

    public init(
        tagName: String,
        name: String? = nil,
        body: String? = nil,
        targetCommitish: String? = nil,
        htmlURL: URL? = nil,
        publishedAt: String? = nil,
        assets: [ReleaseAsset]
    ) {
        self.tagName = tagName
        self.name = name
        self.body = body
        self.targetCommitish = targetCommitish
        self.htmlURL = htmlURL
        self.publishedAt = publishedAt
        self.assets = assets
    }

    enum CodingKeys: String, CodingKey {
        case tagName = "tag_name"
        case name
        case body
        case targetCommitish = "target_commitish"
        case htmlURL = "html_url"
        case publishedAt = "published_at"
        case assets
    }
}

public struct GitHubUser: Codable, Sendable, Equatable {
    public let login: String
    public let name: String?

    public init(login: String, name: String? = nil) {
        self.login = login
        self.name = name
    }
}

// MARK: - 资产候选

public enum AssetEligibility: Sendable, Equatable {
    case eligible
    case pkgUnsupported
    case unsupportedPlatform
    case unsupportedFormat
    case architectureMismatch(expected: Arch, found: Arch?)

    public var isEligible: Bool {
        if case .eligible = self { return true }
        return false
    }

    public var reason: String? {
        switch self {
        case .eligible:
            return nil
        case .pkgUnsupported:
            return "P0 不支持 .pkg 资产"
        case .unsupportedPlatform:
            return "非 macOS 平台资产"
        case .unsupportedFormat:
            return "不支持的资产格式"
        case .architectureMismatch(let expected, let found):
            return "架构不匹配（目标 " + expected.rawValue + "，资产 " + (found?.rawValue ?? "未知") + "）"
        }
    }
}

public struct AssetCandidate: Sendable, Equatable, Identifiable {
    public let id: Int64
    public let name: String
    public let size: Int64
    public let downloadURL: URL
    public let digest: String?
    public let contentType: String?
    public let format: ArtifactFormat
    public let architecture: Arch?
    public let eligibility: AssetEligibility
    public let score: Int

    public init(
        id: Int64,
        name: String,
        size: Int64,
        downloadURL: URL,
        digest: String? = nil,
        contentType: String? = nil,
        format: ArtifactFormat,
        architecture: Arch?,
        eligibility: AssetEligibility,
        score: Int
    ) {
        self.id = id
        self.name = name
        self.size = size
        self.downloadURL = downloadURL
        self.digest = digest
        self.contentType = contentType
        self.format = format
        self.architecture = architecture
        self.eligibility = eligibility
        self.score = score
    }

    public var sha256FromDigest: String? {
        guard let digest else { return nil }
        let parts = digest.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2, parts[0].lowercased() == "sha256" else { return nil }
        let value = parts[1].lowercased()
        guard value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return nil }
        return value
    }
}

// MARK: - 检查结果

public struct InspectedBundle: Sendable, Equatable {
    public let appPath: URL
    public let bundleId: String?
    public let displayName: String?
    public let bundleName: String
    public let shortVersion: String?
    public let bundleVersion: String?
    public let minimumSystemVersion: String?
    public let executable: String?
    public let architectures: [String]
    public let architecture: Arch?
    public let uiElement: Bool
    public let sparkleFeedURL: String?

    public init(
        appPath: URL,
        bundleId: String?,
        displayName: String?,
        bundleName: String,
        shortVersion: String?,
        bundleVersion: String?,
        minimumSystemVersion: String?,
        executable: String?,
        architectures: [String],
        architecture: Arch?,
        uiElement: Bool,
        sparkleFeedURL: String?
    ) {
        self.appPath = appPath
        self.bundleId = bundleId
        self.displayName = displayName
        self.bundleName = bundleName
        self.shortVersion = shortVersion
        self.bundleVersion = bundleVersion
        self.minimumSystemVersion = minimumSystemVersion
        self.executable = executable
        self.architectures = architectures
        self.architecture = architecture
        self.uiElement = uiElement
        self.sparkleFeedURL = sparkleFeedURL
    }
}

// MARK: - 可编辑字段

public struct GenFields: Sendable, Equatable {
    public var id: String
    public var name: String
    public var version: String
    public var description: String
    public var homepage: String
    public var license: String
    public var vendor: String
    public var bundleId: String
    public var bundleName: String
    public var minOS: String
    public var arch: String
    public var format: ArtifactFormat
    public var url: String
    public var sha256: String
    public var size: Int64?
    public var strategy: String
    public var installScope: String
    public var installDir: String

    public init(
        id: String = "",
        name: String = "",
        version: String = "",
        description: String = "",
        homepage: String = "",
        license: String = "",
        vendor: String = "",
        bundleId: String = "",
        bundleName: String = "",
        minOS: String = "",
        arch: String = "x86_64",
        format: ArtifactFormat = .zip,
        url: String = "",
        sha256: String = "",
        size: Int64? = nil,
        strategy: String = "managed",
        installScope: String = "user",
        installDir: String = "~/Applications"
    ) {
        self.id = id
        self.name = name
        self.version = version
        self.description = description
        self.homepage = homepage
        self.license = license
        self.vendor = vendor
        self.bundleId = bundleId
        self.bundleName = bundleName
        self.minOS = minOS
        self.arch = arch
        self.format = format
        self.url = url
        self.sha256 = sha256
        self.size = size
        self.strategy = strategy
        self.installScope = installScope
        self.installDir = installDir
    }
}

// MARK: - 发布信息

public struct ReleaseSummary: Sendable, Equatable {
    public let repo: RepoInfo
    public let release: ReleaseInfo
    public let candidates: [AssetCandidate]

    public init(repo: RepoInfo, release: ReleaseInfo, candidates: [AssetCandidate]) {
        self.repo = repo
        self.release = release
        self.candidates = candidates
    }

    public var bestCandidate: AssetCandidate? {
        candidates.first(where: { $0.eligibility.isEligible })
    }
}
