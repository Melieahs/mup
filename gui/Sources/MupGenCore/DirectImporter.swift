import Foundation

/// 直接导入到源仓库（不建分支、不开 PR）：一次 commit 写入 manifest 与可选索引。
public struct DirectImportPlan: Sendable, Equatable {
    public let owner: String
    public let repo: String
    public let branch: String
    public let directory: String
    public let id: String
    public let name: String
    public let version: String
    public let manifestJSON: String
    public let updateIndex: Bool
    public let timestamp: Date

    public init(
        owner: String,
        repo: String,
        branch: String = "main",
        directory: String = "manifests",
        id: String,
        name: String,
        version: String,
        manifestJSON: String,
        updateIndex: Bool = true,
        timestamp: Date = Date()
    ) {
        self.owner = owner.trimmingCharacters(in: .whitespacesAndNewlines)
        self.repo = repo.trimmingCharacters(in: .whitespacesAndNewlines)
        self.branch = branch.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "main"
        let dir = directory.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        self.directory = dir.isEmpty ? "manifests" : dir
        self.id = id
        self.name = name
        self.version = version
        self.manifestJSON = manifestJSON
        self.updateIndex = updateIndex
        self.timestamp = timestamp
    }

    public var manifestPath: String { directory + "/" + id + ".json" }
    public var indexPath: String { Self.indexPath(for: directory) }
    public var repositoryLabel: String { owner + "/" + repo }

    /// 索引与 manifest 目录同级：manifests/x -> index.json；a/manifests/x -> a/index.json；其他目录 -> index.json。
    public static func indexPath(for directory: String) -> String {
        let dir = directory.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        if dir == "manifests" { return "index.json" }
        if dir.hasSuffix("/manifests") {
            let parent = String(dir.dropLast("/manifests".count))
            return parent.isEmpty ? "index.json" : parent + "/index.json"
        }
        return "index.json"
    }
}

public struct DirectImportFile: Sendable, Equatable {
    /// create / update / unchanged
    public let action: String
    public let path: String

    public init(action: String, path: String) {
        self.action = action
        self.path = path
    }
}

public struct DirectImportDryRun: Sendable, Equatable {
    public let plan: DirectImportPlan
    public let checks: [SubmissionCheck]
    public let state: SubmissionState
    public let files: [DirectImportFile]
    public let indexJSON: String?

    public init(
        plan: DirectImportPlan,
        checks: [SubmissionCheck],
        state: SubmissionState,
        files: [DirectImportFile],
        indexJSON: String?
    ) {
        self.plan = plan
        self.checks = checks
        self.state = state
        self.files = files
        self.indexJSON = indexJSON
    }

    public var canImport: Bool {
        state != .equivalent && state != .conflict && checks.allSatisfy(\.passed)
    }
}

public struct DirectImportResult: Sendable, Equatable {
    public let commitURL: URL?
    public let alreadyPresent: Bool
    public let files: [DirectImportFile]

    public init(commitURL: URL?, alreadyPresent: Bool, files: [DirectImportFile]) {
        self.commitURL = commitURL
        self.alreadyPresent = alreadyPresent
        self.files = files
    }
}

public struct DirectImportError: Error, LocalizedError, Equatable, Sendable {
    public let code: String
    public let message: String
    public let detail: String?

    public init(code: String, message: String, detail: String? = nil) {
        self.code = code
        self.message = message
        self.detail = detail
    }

    public var errorDescription: String? {
        var text = "[" + code + "] " + message
        if let detail, !detail.isEmpty { text += "：" + detail }
        return text
    }
}

/// 使用 GitHub Git Data API 直接提交到源仓库的默认分支。
public struct DirectImporter: @unchecked Sendable {
    private let token: String
    private let session: URLSession
    private let baseURL: URL

    public init(
        token: String,
        session: URLSession = .shared,
        baseURL: URL = URL(string: "https://api.github.com")!
    ) {
        self.token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        self.session = session
        self.baseURL = baseURL
    }

    public func dryRun(
        _ plan: DirectImportPlan,
        allowOverwrite: Bool = false
    ) async throws -> DirectImportDryRun {
        var checks: [SubmissionCheck] = []

        do {
            let data = try await getJSON(path: ["user"])
            let user = try? GitHubResponseParser.parseUser(data)
            checks.append(.init(id: "token", title: "token 有效", passed: user != nil,
                                detail: user.map { "登录为 " + $0.login } ?? "无法读取用户"))
        } catch {
            checks.append(.init(id: "token", title: "token 有效", passed: false, detail: describe(error)))
        }

        do {
            let data = try await getJSON(path: ["repos", plan.owner, plan.repo])
            let info = try? GitHubResponseParser.parseRepo(data)
            let push = info?.permissions?.push == true || info?.permissions?.admin == true
            checks.append(.init(id: "push", title: "对目标仓库有 push 权限", passed: push,
                                detail: push ? plan.repositoryLabel : "token 缺少 push 权限或仓库不可见"))
        } catch {
            checks.append(.init(id: "push", title: "对目标仓库有 push 权限", passed: false, detail: describe(error)))
        }

        let baseStatus = (try? await status(path: ["repos", plan.owner, plan.repo, "git", "ref", "heads", plan.branch])) ?? 0
        checks.append(.init(id: "base", title: "目标分支存在", passed: baseStatus == 200,
                            detail: baseStatus == 200 ? plan.branch : "HTTP " + String(baseStatus)))

        var state: SubmissionState = .new
        var manifestAction = "create"
        do {
            let result = try await request(method: "GET", path: contentsPath(plan: plan, plan.manifestPath),
                                           query: [URLQueryItem(name: "ref", value: plan.branch)], body: nil)
            switch result.status {
            case 404:
                manifestAction = "create"
            case 200:
                let remote = try parseContent(result.data)
                if ManifestEquivalence.equivalent(plan.manifestJSON, remote) {
                    state = .equivalent
                    manifestAction = "unchanged"
                } else if allowOverwrite {
                    state = .overwrite
                    manifestAction = "update"
                } else {
                    state = .conflict
                }
            default:
                checks.append(.init(id: "path", title: "manifest 路径可用", passed: false,
                                    detail: "HTTP " + String(result.status)))
            }
        } catch {
            checks.append(.init(id: "path", title: "manifest 路径可用", passed: false, detail: describe(error)))
        }

        var indexJSON: String? = nil
        var indexAction: String? = nil
        if plan.updateIndex {
            do {
                let result = try await request(method: "GET", path: contentsPath(plan: plan, plan.indexPath),
                                               query: [URLQueryItem(name: "ref", value: plan.branch)], body: nil)
                let existing: String?
                switch result.status {
                case 200:
                    existing = try parseContent(result.data)
                case 404:
                    existing = nil
                default:
                    throw DirectImportError(code: "E30", message: "读取索引失败", detail: "HTTP " + String(result.status))
                }
                let built = try buildIndex(existing: existing, plan: plan)
                indexJSON = built.json
                if built.changed {
                    indexAction = existing == nil ? "create" : "update"
                } else {
                    indexAction = "unchanged"
                }
            } catch {
                checks.append(.init(id: "index", title: "索引可更新", passed: false, detail: describe(error)))
            }
        }

        var files: [DirectImportFile] = []
        if state != .conflict {
            files.append(DirectImportFile(action: manifestAction, path: plan.manifestPath))
            if let indexAction {
                files.append(DirectImportFile(action: indexAction, path: plan.indexPath))
            }
        }

        if state == .equivalent {
            checks.append(.init(id: "path", title: "manifest 状态", passed: true,
                                detail: "已存在且等价（Already present），无需提交"))
        } else if state == .conflict {
            checks.append(.init(id: "path", title: "manifest 状态", passed: false,
                                detail: "已存在且内容不同：勾选覆盖后重新预检"))
        } else if state == .overwrite {
            checks.append(.init(id: "path", title: "manifest 状态", passed: true,
                                detail: "将覆盖已有 manifest"))
        }

        return DirectImportDryRun(plan: plan, checks: checks, state: state, files: files, indexJSON: indexJSON)
    }

    public func run(_ dryRun: DirectImportDryRun) async throws -> DirectImportResult {
        switch dryRun.state {
        case .equivalent:
            return DirectImportResult(commitURL: nil, alreadyPresent: true, files: dryRun.files)
        case .conflict:
            throw DirectImportError(code: "E31", message: "目标 manifest 已存在且内容不同",
                                    detail: "勾选覆盖已有 manifest 后重新预检")
        case .new, .overwrite:
            break
        }
        let blocking = dryRun.checks.filter { !$0.passed }
        guard blocking.isEmpty else {
            throw DirectImportError(code: "E30", message: "预检未通过，禁止导入",
                                    detail: blocking.map(\.title).joined(separator: "、"))
        }

        let plan = dryRun.plan
        let baseSHA = try await branchSHA(plan: plan)
        let parentTree = try await commitTreeSHA(plan: plan, commitSHA: baseSHA)

        let manifestBlob = try await createBlob(plan: plan, content: plan.manifestJSON)
        var entries: [[String: Any]] = [[
            "path": plan.manifestPath,
            "mode": "100644",
            "type": "blob",
            "sha": manifestBlob,
        ]]
        if plan.updateIndex, let indexJSON = dryRun.indexJSON,
           dryRun.files.contains(where: { $0.path == plan.indexPath && $0.action != "unchanged" }) {
            let indexBlob = try await createBlob(plan: plan, content: indexJSON)
            entries.append([
                "path": plan.indexPath,
                "mode": "100644",
                "type": "blob",
                "sha": indexBlob,
            ])
        }

        let action = dryRun.state == .overwrite ? "update" : "add"
        let message = "mup-gen: " + action + " " + plan.id + " " + plan.version
        let treeSHA = try await createTree(plan: plan, baseTree: parentTree, entries: entries)
        let commitSHA = try await createCommit(plan: plan, message: message, tree: treeSHA, parent: baseSHA)
        try await updateRef(plan: plan, sha: commitSHA)

        let url = URL(string: "https://github.com/" + plan.repositoryLabel + "/commit/" + commitSHA)
        return DirectImportResult(commitURL: url, alreadyPresent: false, files: dryRun.files)
    }

    // MARK: - 索引

    struct BuiltIndex {
        let json: String
        let changed: Bool
    }

    func buildIndex(existing: String?, plan: DirectImportPlan) throws -> BuiltIndex {
        var root: [String: Any] = ["schemaVersion": 1]
        var packages: [[String: Any]] = []
        if let existing, let data = existing.data(using: .utf8),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            root = object
            if let array = object["packages"] as? [[String: Any]] { packages = array }
        }
        if root["schemaVersion"] == nil { root["schemaVersion"] = 1 }
        packages.removeAll { ($0["id"] as? String) == plan.id }
        packages.append([
            "id": plan.id,
            "name": plan.name,
            "version": plan.version,
            "manifest": plan.manifestPath,
        ])
        packages.sort { (($0["id"] as? String) ?? "") < (($1["id"] as? String) ?? "") }
        root["packages"] = packages
        let json = try serialize(root)
        let changed: Bool
        if let existing {
            changed = !ManifestEquivalence.equivalent(existing, json)
        } else {
            changed = true
        }
        return BuiltIndex(json: json, changed: changed)
    }

    private func serialize(_ object: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys])
        var text = String(data: data, encoding: .utf8) ?? "{}"
        if !text.hasSuffix("\n") { text += "\n" }
        return text
    }

    // MARK: - 请求

    private func parseContent(_ data: Data) throws -> String {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let content = object["content"] as? String,
              let decoded = Data(base64Encoded: content, options: .ignoreUnknownCharacters),
              let text = String(data: decoded, encoding: .utf8) else {
            throw DirectImportError(code: "E30", message: "无法读取远端文件",
                                    detail: String(data: data.prefix(200), encoding: .utf8) ?? "invalid response")
        }
        return text
    }

    private func contentsPath(plan: DirectImportPlan, _ file: String) -> [String] {
        ["repos", plan.owner, plan.repo, "contents"] + file.split(separator: "/").map(String.init)
    }

    private func branchSHA(plan: DirectImportPlan) async throws -> String {
        let data = try await getJSON(path: ["repos", plan.owner, plan.repo, "git", "ref", "heads", plan.branch])
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let nested = object["object"] as? [String: Any],
              let sha = nested["sha"] as? String else {
            throw DirectImportError(code: "E30", message: "无法读取目标分支 SHA")
        }
        return sha
    }

    private func commitTreeSHA(plan: DirectImportPlan, commitSHA: String) async throws -> String {
        let data = try await getJSON(path: ["repos", plan.owner, plan.repo, "git", "commits", commitSHA])
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tree = object["tree"] as? [String: Any],
              let sha = tree["sha"] as? String else {
            throw DirectImportError(code: "E30", message: "无法读取父提交树")
        }
        return sha
    }

    private func createBlob(plan: DirectImportPlan, content: String) async throws -> String {
        let body: [String: Any] = ["content": Data(content.utf8).base64EncodedString(), "encoding": "base64"]
        let result = try await request(method: "POST", path: ["repos", plan.owner, plan.repo, "git", "blobs"], body: body)
        guard (200...299).contains(result.status),
              let object = try? JSONSerialization.jsonObject(with: result.data) as? [String: Any],
              let sha = object["sha"] as? String else {
            throw DirectImportError(code: "E32", message: "创建 blob 失败", detail: "HTTP " + String(result.status))
        }
        return sha
    }

    private func createTree(plan: DirectImportPlan, baseTree: String, entries: [[String: Any]]) async throws -> String {
        let body: [String: Any] = ["base_tree": baseTree, "tree": entries]
        let result = try await request(method: "POST", path: ["repos", plan.owner, plan.repo, "git", "trees"], body: body)
        guard (200...299).contains(result.status),
              let object = try? JSONSerialization.jsonObject(with: result.data) as? [String: Any],
              let sha = object["sha"] as? String else {
            throw DirectImportError(code: "E32", message: "创建 tree 失败", detail: "HTTP " + String(result.status))
        }
        return sha
    }

    private func createCommit(plan: DirectImportPlan, message: String, tree: String, parent: String) async throws -> String {
        let body: [String: Any] = ["message": message, "tree": tree, "parents": [parent]]
        let result = try await request(method: "POST", path: ["repos", plan.owner, plan.repo, "git", "commits"], body: body)
        guard (200...299).contains(result.status),
              let object = try? JSONSerialization.jsonObject(with: result.data) as? [String: Any],
              let sha = object["sha"] as? String else {
            throw DirectImportError(code: "E32", message: "创建 commit 失败", detail: "HTTP " + String(result.status))
        }
        return sha
    }

    private func updateRef(plan: DirectImportPlan, sha: String) async throws {
        let body: [String: Any] = ["sha": sha, "force": false]
        let result = try await request(method: "PATCH", path: ["repos", plan.owner, plan.repo, "git", "refs", "heads", plan.branch], body: body)
        if result.status == 422 {
            throw DirectImportError(code: "E35", message: "分支已前移", detail: "目标分支在预检后更新过，请重新预检再导入")
        }
        guard (200...299).contains(result.status) else {
            throw DirectImportError(code: "E32", message: "更新分支失败", detail: "HTTP " + String(result.status))
        }
    }

    private func getJSON(path: [String]) async throws -> Data {
        let result = try await request(method: "GET", path: path, body: nil)
        if result.status == 401 || result.status == 403 {
            throw DirectImportError(code: "E33", message: "认证失败或无权限", detail: "HTTP " + String(result.status))
        }
        guard (200...299).contains(result.status) else {
            throw DirectImportError(code: "E30", message: "GitHub 请求失败", detail: "HTTP " + String(result.status))
        }
        return result.data
    }

    private func status(path: [String]) async throws -> Int {
        let result = try await request(method: "GET", path: path, body: nil)
        if result.status >= 500 {
            throw DirectImportError(code: "E30", message: "GitHub 服务端错误", detail: "HTTP " + String(result.status))
        }
        return result.status
    }

    private func request(
        method: String,
        path: [String],
        query: [URLQueryItem] = [],
        body: [String: Any]?
    ) async throws -> (status: Int, data: Data) {
        guard !token.isEmpty else {
            throw DirectImportError(code: "E33", message: "导入需要 GitHub token")
        }
        guard let url = GitHubURLBuilder.url(baseURL: baseURL, path: path, query: query) else {
            throw DirectImportError(code: "E30", message: "无法构造 GitHub API 地址")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 45
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue(GitHubClient.apiVersion, forHTTPHeaderField: "X-GitHub-Api-Version")
        request.setValue(GitHubClient.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw DirectImportError(code: "E30", message: "GitHub 返回非 HTTP 响应")
            }
            return (http.statusCode, data)
        } catch let error as DirectImportError {
            throw error
        } catch {
            throw DirectImportError(code: "E30", message: "无法连接 GitHub", detail: error.localizedDescription)
        }
    }

    private func describe(_ error: Error) -> String {
        if let error = error as? DirectImportError { return error.message }
        if let error = error as? SubmissionError { return error.message }
        if let error = error as? GitHubAPIError { return error.message }
        return error.localizedDescription
    }
}
