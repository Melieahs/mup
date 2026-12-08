import AppKit
import Foundation
import MupGenCore
import SwiftUI

@MainActor
final class GeneratorViewModel: ObservableObject {
    @Published var mode: InputMode = .github
    @Published var githubText = ""
    @Published var localAppURL: URL?
    @Published var directURLText = ""
    @Published var repo: RepoInfo?
    @Published var release: ReleaseInfo?
    @Published var candidates: [AssetCandidate] = []
    @Published var selectedAssetID: Int64?
    @Published var showAllAssets = false
    @Published var inspected: InspectedBundle?
    @Published var unchecked = false
    @Published var fields = GenFields()
    @Published var sources: [FieldKey: FieldSource] = [:]
    @Published var busy = false
    @Published var downloadProgress: Double?
    @Published var statusText = "就绪"
    @Published var errorMessage: String?
    @Published var dryRun: SubmissionDryRun?
    @Published var allowOverwrite = false
    @Published var isSubmitting = false
    @Published var savedPath: URL?
    @Published var saveBlocked = false
    @Published var pendingOversizeAsset: AssetCandidate?

    @Published var directTargetRepo: String
    @Published var directBranch: String
    @Published var directDirectory: String
    @Published var directUpdateIndex: Bool
    @Published var directDryRun: DirectImportDryRun?
    @Published var isImporting = false
    @Published var directResultText: String?

    @Published var sourcePackages: [SourcePackage] = []
    @Published var isLoadingPackages = false
    @Published var sourceManageMessage: String?

    @Published var saveDirectory: String
    @Published var maxDownloadMB: Int
    @Published var targetArch: Arch
    @Published var token: String

    private var generatedAt = Date()
    private var generation = 0
    private var downloader: AssetDownloader?
    private var currentTask: Task<Void, Never>?

    private static let saveDirectoryKey = "mup-gen.saveDirectory"
    private static let maxDownloadKey = "mup-gen.maxDownloadMB"
    private static let targetArchKey = "mup-gen.targetArch"
    private static let directRepoKey = "mup-gen.directRepo"
    private static let directBranchKey = "mup-gen.directBranch"
    private static let directDirectoryKey = "mup-gen.directDirectory"
    private static let directUpdateIndexKey = "mup-gen.directUpdateIndex"

    init() {
        let defaults = UserDefaults.standard
        saveDirectory = defaults.string(forKey: Self.saveDirectoryKey) ?? "~/Documents/mup-manifests"
        let storedMax = defaults.integer(forKey: Self.maxDownloadKey)
        maxDownloadMB = storedMax > 0 ? storedMax : 500
        let storedArch = defaults.string(forKey: Self.targetArchKey).flatMap(Arch.init(rawValue:))
        targetArch = storedArch ?? ArchDetector.hostArchitecture
        directTargetRepo = defaults.string(forKey: Self.directRepoKey) ?? "Melieahs/mup-personal"
        directBranch = defaults.string(forKey: Self.directBranchKey) ?? "main"
        directDirectory = defaults.string(forKey: Self.directDirectoryKey) ?? "manifests"
        let storedIndexFlag = defaults.object(forKey: Self.directUpdateIndexKey) as? Bool
        directUpdateIndex = storedIndexFlag ?? true
        token = Keychain.readToken() ?? MupCredentials.gitHubToken() ?? ""
    }

    var validation: ValidationReport { ManifestValidator.validate(fields, home: NSHomeDirectory()) }

    var visibleCandidates: [AssetCandidate] {
        showAllAssets ? candidates : candidates.filter { $0.eligibility.isEligible }
    }

    var selectedCandidate: AssetCandidate? {
        candidates.first { $0.id == selectedAssetID }
    }

    var origin: ManifestOrigin {
        if mode == .github, let repo {
            return .github(repo: repo.fullName, tag: release?.tagName ?? "", commit: nil)
        }
        if mode == .directUrl {
            return .directUrl(url: fields.url)
        }
        let name = fields.bundleName.isEmpty ? (localAppURL?.lastPathComponent ?? "local.app") : fields.bundleName
        return .localApp(name: name)
    }

    var syncedAt: Date {
        guard let raw = release?.publishedAt else { return generatedAt }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: raw) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: raw) ?? generatedAt
    }

    var manifestJSON: String {
        ManifestBuilder.serialize(
            fields: fields,
            origin: origin,
            syncedAt: syncedAt,
            convertedAt: generatedAt,
            unchecked: unchecked
        )
    }

    var saveDirectoryURL: URL {
        let expanded = (saveDirectory as NSString).expandingTildeInPath
        return URL(fileURLWithPath: expanded, isDirectory: true)
    }

    var statusLine: String {
        if let errorMessage { return errorMessage }
        return statusText
    }

    // MARK: - 输入

    func loadGitHub() {
        let raw = githubText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else {
            present(MupGenError.unsupportedInput("请输入 owner/repo 或 GitHub 链接"))
            return
        }
        let parsed: GitHubInput
        do {
            parsed = try GitHubInputParser.parse(raw)
        } catch {
            present(error)
            return
        }

        currentTask?.cancel()
        generation += 1
        let current = generation
        busy = true
        downloadProgress = nil
        errorMessage = nil
        statusText = "正在读取 GitHub Release…"

        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let client = GitHubClient(token: token.isEmpty ? nil : token)
                async let repoTask = client.fetchRepository(owner: parsed.owner, repo: parsed.repo)
                async let releaseTask = client.fetchRelease(owner: parsed.owner, repo: parsed.repo, tag: parsed.tag)
                let (repo, release) = try await (repoTask, releaseTask)
                guard current == self.generation else { return }
                self.apply(repo: repo, release: release, parsed: parsed)
            } catch {
                guard current == self.generation else { return }
                self.present(error)
            }
            self.busy = false
        }
    }

    func loadLocalApp(_ url: URL) {
        let ext = url.pathExtension.lowercased()
        if ["dmg", "zip", "tar", "tgz", "gz"].contains(ext) {
            present(MupGenError.unsupportedArchive(url.lastPathComponent))
            return
        }
        guard ext == "app" else {
            present(MupGenError.invalidApp(url.path))
            return
        }
        saveBlocked = false
        pendingOversizeAsset = nil
        do {
            let bundle = try PlistReader.read(appURL: url)
            currentTask?.cancel()
            generation += 1
            mode = .localApp
            localAppURL = url
            repo = nil
            release = nil
            candidates = []
            selectedAssetID = nil
            dryRun = nil
            inspected = bundle
            unchecked = bundle.architectures.isEmpty
            fields = GenFields()
            sources = [:]
            fields.id = IDNormalizer.appId(appURL: url)
            sources[.id] = .plist
            fields.name = bundle.displayName ?? url.deletingPathExtension().lastPathComponent
            sources[.name] = .plist
            fields.version = bundle.shortVersion ?? bundle.bundleVersion ?? ""
            sources[.version] = .plist
            fields.bundleId = bundle.bundleId ?? ""
            sources[.bundleId] = .plist
            fields.bundleName = bundle.bundleName
            sources[.bundleName] = .plist
            fields.minOS = bundle.minimumSystemVersion ?? ""
            sources[.minOS] = .plist
            fields.arch = (bundle.architecture ?? targetArch).rawValue
            sources[.arch] = .plist
            if let bundleId = bundle.bundleId, let first = bundleId.split(separator: ".").first {
                fields.vendor = String(first)
                sources[.vendor] = .plist
            }
            fields.strategy = bundle.sparkleFeedURL == nil ? "managed" : "self"
            sources[.strategy] = .plist
            generatedAt = Date()
            statusText = "已读取 " + bundle.bundleName
            errorMessage = nil
        } catch {
            present(error)
        }
    }

    func handleDrop(_ urls: [URL]) {
        guard !urls.isEmpty else { return }
        if urls.count > 1 {
            present(MupGenError.multipleApps(urls.map(\.path).joined(separator: ", ")))
            return
        }
        loadLocalApp(urls[0])
    }

    // MARK: - 下载链接

    /// 从单个 https 下载链接生成 manifest：下载 → 校验 SHA-256 → 解包读 Info.plist。
    func loadDirectURL() {
        let raw = directURLText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else {
            present(MupGenError(code: "E20", message: "请输入 https 下载链接"))
            return
        }
        guard let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
            present(MupGenError(code: "E21", message: "只支持 https 链接（http 明文下载不被允许）"))
            return
        }
        let inferred = ArtifactFormat.fromURL(raw)
        let supported: [ArtifactFormat] = [.dmg, .zip, .tar, .iso]
        let format: ArtifactFormat
        if let inferred, supported.contains(inferred) {
            format = inferred
        } else if sources[.format] == .user, supported.contains(fields.format) {
            format = fields.format
        } else if let inferred, inferred == .pkg {
            present(MupGenError(code: "E22", message: "pkg 安装包不受支持；请改用 dmg、zip、tar.gz 或 iso"))
            return
        } else {
            present(MupGenError(code: "E23", message: "无法从链接识别容器格式（需要 .dmg/.zip/.tar.gz/.iso）；可在 manifest 字段里手动选择 format 后重试"))
            return
        }

        // 上一次输入（GitHub / 本地 .app）的字段与检查结果不应带进直链结果。
        fields = GenFields()
        sources = [:]
        inspected = nil
        unchecked = true

        currentTask?.cancel()
        generation += 1
        let current = generation
        busy = true
        downloadProgress = 0
        errorMessage = nil
        dryRun = nil
        saveBlocked = false
        mode = .directUrl
        repo = nil
        release = nil
        candidates = []
        selectedAssetID = nil
        localAppURL = nil
        statusText = "正在下载 " + (url.lastPathComponent.isEmpty ? raw : url.lastPathComponent) + "…"

        let work = FileManager.default.temporaryDirectory
            .appendingPathComponent("mup-gen", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        } catch {
            present(error)
            busy = false
            return
        }
        let suffix: String
        switch format {
        case .dmg: suffix = "dmg"
        case .tar: suffix = "tar.gz"
        case .iso: suffix = "iso"
        default: suffix = "zip"
        }
        let destination = work.appendingPathComponent("artifact." + suffix)
        let downloader = AssetDownloader()
        self.downloader = downloader
        let limit = Int64(maxDownloadMB) * 1024 * 1024

        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await downloader.download(
                    from: url,
                    to: destination,
                    expectedSHA256: nil,
                    maxBytes: limit,
                    progress: { [weak self] value in
                        Task { @MainActor [weak self] in
                            guard let self, current == self.generation else { return }
                            self.downloadProgress = value
                            self.statusText = "正在下载" + String(Int(value * 100)) + "%"
                        }
                    }
                )
                guard current == self.generation else { return }
                self.statusText = "正在校验 SHA-256…"
                let sha = try Sha256.hash(fileURL: destination)
                var size: Int64 = 0
                if let attrs = try? FileManager.default.attributesOfItem(atPath: destination.path),
                   let number = attrs[.size] as? NSNumber {
                    size = number.int64Value
                }
                self.statusText = "正在解包并读取 Info.plist…"
                let bundle = try ArchiveInspector.inspect(archive: destination, format: format, workDir: work)
                guard current == self.generation else { return }
                self.applyDirectInspection(bundle, sha256: sha, url: raw, format: format, size: size)
                try? FileManager.default.removeItem(at: work)
                self.downloadProgress = nil
                self.busy = false
                self.downloader = nil
            } catch {
                guard current == self.generation else { return }
                var message = self.describe(error)
                if let genError = error as? MupGenError, genError.code == "E19" {
                    message = "已取消下载"
                } else {
                    message += "（临时文件保留在 " + work.path + "）"
                }
                self.errorMessage = message
                self.statusText = "检查失败"
                self.downloadProgress = nil
                self.busy = false
                self.downloader = nil
            }
        }
    }

    // MARK: - 资产

    func selectAsset(_ id: Int64) {
        guard let asset = candidates.first(where: { $0.id == id }) else { return }
        selectedAssetID = id
        applyAssetMetadata(asset, resetInspection: true)
    }

    func inspectSelectedAsset() {
        guard let asset = selectedCandidate, asset.eligibility.isEligible else {
            present(MupGenError(code: "E3", message: "请先选择一个可用的 dmg、zip 或 tar 资产"))
            return
        }
        if asset.size > Int64(maxDownloadMB) * 1024 * 1024 {
            pendingOversizeAsset = asset
            return
        }
        startInspection(asset, allowOversize: false)
    }

    func confirmOversizeDownload() {
        guard let asset = pendingOversizeAsset else { return }
        pendingOversizeAsset = nil
        startInspection(asset, allowOversize: true)
    }

    func cancelOversizeDownload() {
        pendingOversizeAsset = nil
    }

    private func startInspection(_ asset: AssetCandidate, allowOversize: Bool) {
        currentTask?.cancel()
        generation += 1
        let current = generation
        busy = true
        downloadProgress = 0
        errorMessage = nil
        dryRun = nil
        saveBlocked = false
        statusText = "正在下载 " + asset.name + "…"

        let work = FileManager.default.temporaryDirectory
            .appendingPathComponent("mup-gen", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
        } catch {
            present(error)
            busy = false
            return
        }
        let suffix = AssetResolver.format(for: asset.name) == .dmg ? "dmg" : (AssetResolver.format(for: asset.name) == .tar ? "tar.gz" : "zip")
        let destination = work.appendingPathComponent("artifact." + suffix)
        let downloader = AssetDownloader()
        self.downloader = downloader
        let limit = allowOversize ? Int64.max : Int64(maxDownloadMB) * 1024 * 1024

        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await downloader.download(
                    from: asset.downloadURL,
                    to: destination,
                    expectedSHA256: Self.digestSHA(asset.digest),
                    maxBytes: limit,
                    progress: { [weak self] value in
                        Task { @MainActor [weak self] in
                            guard let self, current == self.generation else { return }
                            self.downloadProgress = value
                            self.statusText = "正在下载 " + asset.name + "（" + String(Int(value * 100)) + "%）"
                        }
                    }
                )
                guard current == self.generation else { return }
                self.statusText = "正在校验 SHA-256…"
                let sha = try Sha256.hash(fileURL: destination)
                if let expected = Self.digestSHA(asset.digest), expected != sha {
                    throw MupGenError.digestMismatch(expected: expected, actual: sha)
                }
                self.statusText = "正在解包并读取 Info.plist…"
                let format = AssetResolver.format(for: asset.name)
                let bundle = try ArchiveInspector.inspect(archive: destination, format: format, workDir: work)
                guard current == self.generation else { return }
                self.applyInspection(bundle, asset: asset, sha256: sha)
                try? FileManager.default.removeItem(at: work)
                self.downloadProgress = nil
                self.busy = false
                self.downloader = nil
            } catch {
                guard current == self.generation else { return }
                var message = self.describe(error)
                if let genError = error as? MupGenError, genError.code == "E19" {
                    message = "已取消下载"
                } else {
                    message += "（临时文件保留在 " + work.path + "）"
                }
                if let genError = error as? MupGenError, genError.code == "E15" {
                    self.saveBlocked = true
                }
                self.errorMessage = message
                self.statusText = "检查失败"
                self.downloadProgress = nil
                self.busy = false
                self.downloader = nil
            }
        }
    }

    func cancelDownload() {
        downloader?.cancel()
        downloader = nil
        busy = false
        downloadProgress = nil
        statusText = "已取消"
    }

    // MARK: - 字段

    func binding(_ key: FieldKey, _ keyPath: WritableKeyPath<GenFields, String>) -> Binding<String> {
        Binding(
            get: { self.fields[keyPath: keyPath] },
            set: { value in self.updateField(key, keyPath, value) }
        )
    }

    func pickerBinding(_ key: FieldKey, _ keyPath: WritableKeyPath<GenFields, String>) -> Binding<String> {
        binding(key, keyPath)
    }

    func formatBinding() -> Binding<String> {
        Binding(
            get: { self.fields.format.rawValue },
            set: { value in
                var copy = self.fields
                copy.format = ArtifactFormat(rawValue: value) ?? .zip
                self.fields = copy
                self.sources[.format] = .user
                self.generatedAt = Date()
                self.dryRun = nil
            }
        )
    }

    /// Infers the artifact format from a URL's path extension.
    public static func formatFromURL(_ raw: String) -> ArtifactFormat? {
        ArtifactFormat.fromURL(raw)
    }

    func markUser(_ key: FieldKey) {
        sources[key] = .user
    }

    private func updateField(_ key: FieldKey, _ keyPath: WritableKeyPath<GenFields, String>, _ value: String) {
        var copy = fields
        copy[keyPath: keyPath] = value
        // A pasted download URL decides the format unless the user picked one.
        if key == .url, sources[.format] != .user, let inferred = Self.formatFromURL(value) {
            copy.format = inferred
            sources[.format] = .url
        }
        fields = copy
        sources[key] = .user
        generatedAt = Date()
        dryRun = nil
    }

    func sourceLabel(_ key: FieldKey) -> String {
        switch sources[key] ?? .user {
        case .plist: return "plist"
        case .github: return "github"
        case .calculated: return "计算"
        case .url: return "url"
        case .user: return "用户"
        }
    }

    // MARK: - 保存与提交

    func save(to directory: URL, overwrite: Bool) throws -> URL {
        guard !fields.id.isEmpty else {
            throw MupGenError(code: "E17", message: "id 为空，无法保存", detail: "请先填写 id")
        }
        let manifests = directory.appendingPathComponent("manifests", isDirectory: true)
        try FileManager.default.createDirectory(at: manifests, withIntermediateDirectories: true)
        let destination = manifests.appendingPathComponent(fields.id + ".json")
        if FileManager.default.fileExists(atPath: destination.path), !overwrite {
            throw MupGenError(code: "E23", message: "目标文件已存在", detail: destination.path)
        }
        let temporary = manifests.appendingPathComponent("." + fields.id + ".json.tmp-" + UUID().uuidString)
        do {
            try Data(manifestJSON.utf8).write(to: temporary, options: [])
            let handle = try FileHandle(forWritingTo: temporary)
            try handle.synchronize()
            try handle.close()
            try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: temporary.path)
            if FileManager.default.fileExists(atPath: destination.path) {
                _ = try FileManager.default.replaceItemAt(destination, withItemAt: temporary)
            } else {
                try FileManager.default.moveItem(at: temporary, to: destination)
            }
        } catch {
            try? FileManager.default.removeItem(at: temporary)
            throw MupGenError(code: "E16", message: "保存失败", detail: error.localizedDescription)
        }
        savedPath = destination
        statusText = "已保存 " + destination.path
        return destination
    }

    func runDryRun() {
        guard !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            present(MupGenError(code: "E33", message: "需要 GitHub token 才能提交", detail: "请在设置中填写 token"))
            return
        }
        guard !validation.hasErrors else {
            present(MupGenError(code: "E30", message: "校验未通过，无法提交", detail: "请先修复校验错误"))
            return
        }
        isSubmitting = true
        errorMessage = nil
        statusText = "正在执行提交 dry-run…"
        let plan = submissionPlan
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let result = try await GitHubSubmitter(token: self.token).dryRun(plan, allowOverwrite: self.allowOverwrite)
                self.dryRun = result
                self.statusText = result.canSubmit ? "dry-run 通过，可以提交" : "dry-run 未通过"
            } catch {
                self.present(error)
            }
            self.isSubmitting = false
        }
    }

    func submitPullRequest() {
        guard let dryRun else { return }
        guard dryRun.canSubmit else {
            present(MupGenError(code: "E30", message: "dry-run 未通过，禁止提交"))
            return
        }
        isSubmitting = true
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let url = try await GitHubSubmitter(token: self.token).submit(dryRun)
                self.statusText = "已创建 PR：" + url.absoluteString
                self.savedPath = nil
            } catch {
                self.present(error)
            }
            self.isSubmitting = false
        }
    }

    // MARK: - 直接导入（不建分支、不开 PR）

    var directImportPlan: DirectImportPlan? {
        let parts = directTargetRepo.split(separator: "/").map(String.init)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return DirectImportPlan(
            owner: parts[0],
            repo: parts[1],
            branch: directBranch,
            directory: directDirectory,
            id: fields.id,
            name: fields.name,
            version: fields.version,
            manifestJSON: manifestJSON,
            updateIndex: directUpdateIndex
        )
    }

    func runDirectDryRun() {
        guard !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            present(MupGenError(code: "E33", message: "需要 GitHub token 才能导入", detail: "请在设置中填写 token"))
            return
        }
        guard !validation.hasErrors else {
            present(MupGenError(code: "E30", message: "校验未通过，无法导入", detail: "请先修复校验错误"))
            return
        }
        guard let plan = directImportPlan else {
            present(MupGenError(code: "E30", message: "目标仓库格式应为 owner/repo"))
            return
        }
        isImporting = true
        errorMessage = nil
        directResultText = nil
        statusText = "正在执行导入预检…"
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let result = try await DirectImporter(token: self.token).dryRun(plan, allowOverwrite: self.allowOverwrite)
                self.directDryRun = result
                if result.state == .equivalent {
                    self.statusText = "已存在且等价，无需导入"
                } else if result.canImport {
                    self.statusText = "预检通过，可以导入"
                } else {
                    self.statusText = "预检未通过"
                }
            } catch {
                self.present(error)
            }
            self.isImporting = false
        }
    }

    func importDirect() {
        guard let dryRun = directDryRun else {
            present(MupGenError(code: "E30", message: "请先执行导入预检"))
            return
        }
        guard dryRun.canImport else {
            present(MupGenError(code: "E30", message: "导入预检未通过，禁止导入"))
            return
        }
        isImporting = true
        statusText = "正在直接导入…"
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let result = try await DirectImporter(token: self.token).run(dryRun)
                if result.alreadyPresent {
                    self.directResultText = "已存在且等价，无需提交"
                } else if let url = result.commitURL {
                    self.directResultText = "已直接导入：" + url.absoluteString
                } else {
                    self.directResultText = "已直接导入"
                }
                self.statusText = self.directResultText ?? ""
                self.directDryRun = nil
            } catch {
                self.present(error)
            }
            self.isImporting = false
        }
    }

    // MARK: - 源包管理（删除）

    var sourceRepoParts: (owner: String, repo: String)? {
        let parts = directTargetRepo.split(separator: "/").map(String.init)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return (parts[0], parts[1])
    }

    func refreshSourcePackages() {
        guard let parts = sourceRepoParts else {
            present(MupGenError(code: "E30", message: "目标仓库格式应为 owner/repo"))
            return
        }
        guard !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            present(MupGenError(code: "E33", message: "需要 GitHub token 才能读取源仓库"))
            return
        }
        isLoadingPackages = true
        sourceManageMessage = nil
        errorMessage = nil
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let packages = try await DirectImporter(token: self.token).listPackages(
                    owner: parts.owner,
                    repo: parts.repo,
                    branch: self.directBranch,
                    directory: self.directDirectory
                )
                self.sourcePackages = packages
                self.sourceManageMessage = packages.isEmpty
                    ? "源仓库里没有包"
                    : "共 " + String(packages.count) + " 个包"
            } catch {
                self.present(error)
            }
            self.isLoadingPackages = false
        }
    }

    func deleteSourcePackage(_ package: SourcePackage) {
        guard let parts = sourceRepoParts else {
            present(MupGenError(code: "E30", message: "目标仓库格式应为 owner/repo"))
            return
        }
        isLoadingPackages = true
        errorMessage = nil
        statusText = "正在删除 " + package.id + "…"
        currentTask = Task { [weak self] in
            guard let self else { return }
            do {
                let importer = DirectImporter(token: self.token)
                let plan = SourceDeletePlan(
                    owner: parts.owner,
                    repo: parts.repo,
                    branch: self.directBranch,
                    directory: self.directDirectory,
                    id: package.id
                )
                let dryRun = try await importer.deleteDryRun(plan)
                let result = try await importer.delete(dryRun)
                if let url = result.commitURL {
                    self.sourceManageMessage = "已删除 " + package.id + "：" + url.absoluteString
                } else {
                    self.sourceManageMessage = "已删除 " + package.id
                }
                self.sourcePackages.removeAll { $0.id == package.id }
                if let url = result.commitURL {
                    self.statusText = "已从源仓库删除 " + package.id + "：" + url.absoluteString
                }
            } catch {
                self.present(error)
            }
            self.isLoadingPackages = false
        }
    }

    var submissionPlan: SubmissionPlan {
        SubmissionPlanner.plan(
            manifestJSON: manifestJSON,
            id: fields.id,
            version: fields.version,
            sourceRepo: origin.sourceRepo,
            assetName: selectedCandidate?.name ?? (URL(string: fields.url)?.lastPathComponent ?? "local-app"),
            sha256: fields.sha256
        )
    }

    func saveSettings() {
        let defaults = UserDefaults.standard
        defaults.set(saveDirectory, forKey: Self.saveDirectoryKey)
        defaults.set(maxDownloadMB, forKey: Self.maxDownloadKey)
        defaults.set(targetArch.rawValue, forKey: Self.targetArchKey)
        defaults.set(directTargetRepo, forKey: Self.directRepoKey)
        defaults.set(directBranch, forKey: Self.directBranchKey)
        defaults.set(directDirectory, forKey: Self.directDirectoryKey)
        defaults.set(directUpdateIndex, forKey: Self.directUpdateIndexKey)
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            Keychain.deleteToken()
        } else if !Keychain.saveToken(trimmed) {
            present(MupGenError(code: "E16", message: "无法把 token 写入钥匙串"))
        }
    }

    // MARK: - 派生

    private func apply(repo: RepoInfo, release: ReleaseInfo, parsed: GitHubInput) {
        mode = .github
        self.repo = repo
        self.release = release
        localAppURL = nil
        inspected = nil
        unchecked = true
        dryRun = nil
        savedPath = nil
        generatedAt = Date()

        candidates = AssetResolver.resolve(assets: release.assets, target: targetArch)
        selectedAssetID = AssetResolver.best(in: candidates)?.id

        fields = GenFields()
        sources = [:]
        fields.id = IDNormalizer.githubId(repo: parsed.repo)
        sources[.id] = .github
        fields.name = repo.fullName.split(separator: "/").last.map(String.init) ?? parsed.repo
        sources[.name] = .github
        fields.version = Self.versionFromTag(release.tagName)
        sources[.version] = .github
        fields.description = repo.description ?? ""
        sources[.description] = .github
        fields.homepage = repo.htmlURL.absoluteString
        sources[.homepage] = .github
        fields.license = repo.license?.spdxId ?? ""
        sources[.license] = .github
        fields.bundleName = fields.name + ".app"
        sources[.bundleName] = .github
        fields.installDir = "~/Applications"
        fields.installScope = "user"

        if let best = AssetResolver.best(in: candidates) {
            applyAssetMetadata(best, resetInspection: false)
        }
        statusText = "已载入 " + repo.fullName + " " + release.tagName + "（" + String(candidates.count) + " 个资产）"
        errorMessage = nil
    }

    private func applyAssetMetadata(_ asset: AssetCandidate, resetInspection: Bool) {
        fields.url = asset.downloadURL.absoluteString
        sources[.url] = .github
        fields.format = asset.format
        fields.size = asset.size
        fields.arch = (asset.architecture ?? targetArch).rawValue
        sources[.arch] = .github
        if let sha = Self.digestSHA(asset.digest) {
            fields.sha256 = sha
            sources[.sha256] = .github
            if sources[.strategy] != .user { fields.strategy = "managed" }
        } else if resetInspection {
            fields.sha256 = ""
            sources[.sha256] = .github
            if sources[.strategy] != .user { fields.strategy = "manual" }
        }
        if resetInspection {
            inspected = nil
            unchecked = true
            generatedAt = Date()
            dryRun = nil
            statusText = "已选择 " + asset.name
        }
    }

    private func applyInspection(_ bundle: InspectedBundle, asset: AssetCandidate, sha256: String) {
        inspected = bundle
        fields.bundleName = bundle.bundleName
        sources[.bundleName] = .plist
        if let bundleId = bundle.bundleId, !bundleId.isEmpty {
            fields.bundleId = bundleId
            sources[.bundleId] = .plist
            if sources[.vendor] != .user, let first = bundleId.split(separator: ".").first {
                fields.vendor = String(first)
                sources[.vendor] = .plist
            }
        }
        if sources[.name] != .user {
            fields.name = bundle.displayName ?? bundle.bundleName.replacingOccurrences(of: ".app", with: "")
            sources[.name] = .plist
        }
        if sources[.version] != .user {
            fields.version = bundle.shortVersion ?? bundle.bundleVersion ?? fields.version
            sources[.version] = .plist
        }
        if sources[.minOS] != .user, let minOS = bundle.minimumSystemVersion {
            fields.minOS = minOS
            sources[.minOS] = .plist
        }
        if sources[.arch] != .user, let arch = bundle.architecture {
            fields.arch = arch.rawValue
            sources[.arch] = .plist
        }
        if sources[.strategy] != .user {
            fields.strategy = bundle.sparkleFeedURL == nil ? "managed" : "self"
            sources[.strategy] = .plist
        }
        fields.sha256 = sha256
        sources[.sha256] = .calculated
        fields.size = asset.size
        fields.format = asset.format
        fields.url = asset.downloadURL.absoluteString
        unchecked = bundle.architectures.isEmpty
        generatedAt = Date()
        dryRun = nil
        statusText = "检查完成：" + bundle.bundleName + " " + (bundle.shortVersion ?? "")
    }


    /// 直链模式的检查结果落位：链接与容器信息来自下载，其余字段从 Info.plist 填充（用户已编辑的除外）。
    private func applyDirectInspection(_ bundle: InspectedBundle, sha256: String, url: String, format: ArtifactFormat, size: Int64) {
        mode = .directUrl
        inspected = bundle
        fields.url = url
        sources[.url] = .url
        fields.format = format
        sources[.format] = .url
        fields.size = size
        fields.sha256 = sha256
        sources[.sha256] = .calculated
        fields.bundleName = bundle.bundleName
        sources[.bundleName] = .plist
        if let bundleId = bundle.bundleId, !bundleId.isEmpty {
            fields.bundleId = bundleId
            sources[.bundleId] = .plist
            if sources[.vendor] != .user, let first = bundleId.split(separator: ".").first {
                fields.vendor = String(first)
                sources[.vendor] = .plist
            }
        }
        if sources[.name] != .user {
            fields.name = bundle.displayName ?? bundle.bundleName.replacingOccurrences(of: ".app", with: "")
            sources[.name] = .plist
        }
        if sources[.version] != .user {
            fields.version = bundle.shortVersion ?? bundle.bundleVersion ?? ""
            sources[.version] = .plist
        }
        if sources[.minOS] != .user, let minOS = bundle.minimumSystemVersion {
            fields.minOS = minOS
            sources[.minOS] = .plist
        }
        if sources[.arch] != .user, let arch = bundle.architecture {
            fields.arch = arch.rawValue
            sources[.arch] = .plist
        }
        if sources[.strategy] != .user {
            fields.strategy = bundle.sparkleFeedURL == nil ? "managed" : "self"
            sources[.strategy] = .plist
        }
        if sources[.id] != .user, fields.id.isEmpty,
           let name = URL(string: url)?.deletingPathExtension().lastPathComponent, !name.isEmpty {
            fields.id = IDNormalizer.normalize(name)
            sources[.id] = .url
        }
        unchecked = bundle.architectures.isEmpty
        generatedAt = Date()
        dryRun = nil
        statusText = "检查完成：" + bundle.bundleName + " " + (bundle.shortVersion ?? "")
    }
    private func present(_ error: Error) {
        errorMessage = describe(error)
        statusText = "操作失败"
        busy = false
    }

    private func describe(_ error: Error) -> String {
        if let error = error as? MupGenError { return error.errorDescription ?? error.message }
        if let error = error as? GitHubAPIError { return error.errorDescription ?? error.message }
        if let error = error as? SubmissionError { return error.errorDescription ?? error.message }
        return error.localizedDescription
    }

    static func versionFromTag(_ tag: String) -> String {
        var value = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.hasPrefix("v") || value.hasPrefix("V") { value.removeFirst() }
        return value.isEmpty ? tag : value
    }

    static func digestSHA(_ digest: String?) -> String? {
        guard let digest, digest.lowercased().hasPrefix("sha256:") else { return nil }
        let hex = String(digest.dropFirst(7)).lowercased()
        return Sha256.isValid(hex) ? hex : nil
    }
}
