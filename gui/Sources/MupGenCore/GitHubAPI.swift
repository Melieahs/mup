import Foundation

public struct GitHubAPIError: Error, LocalizedError, Equatable, Sendable {
    public enum Kind: String, Sendable {
        case repoNotFound = "E9"
        case releaseNotFound = "E10"
        case forbidden = "E11"
        case server = "E12"
        case network = "E13"
        case invalidResponse = "E14"
    }

    public let kind: Kind
    public let status: Int?
    public let message: String
    public let detail: String?
    public let hint: String?

    public init(kind: Kind, status: Int? = nil, message: String, detail: String? = nil, hint: String? = nil) {
        self.kind = kind
        self.status = status
        self.message = message
        self.detail = detail
        self.hint = hint
    }

    public var code: String { kind.rawValue }

    public var errorDescription: String? {
        var text = message
        if let status { text += "（HTTP " + String(status) + "）" }
        if let detail, !detail.isEmpty { text += "：" + detail }
        return text
    }
}

public enum GitHubResponseParser {
    public static func parseRepo(_ data: Data) throws -> RepoInfo {
        do {
            return try JSONDecoder().decode(RepoInfo.self, from: data)
        } catch {
            throw GitHubAPIError(
                kind: .invalidResponse,
                message: "无法解析 GitHub 仓库响应",
                detail: error.localizedDescription
            )
        }
    }

    public static func parseRelease(_ data: Data) throws -> ReleaseInfo {
        do {
            return try JSONDecoder().decode(ReleaseInfo.self, from: data)
        } catch {
            throw GitHubAPIError(
                kind: .invalidResponse,
                message: "无法解析 GitHub Release 响应",
                detail: error.localizedDescription
            )
        }
    }

    public static func parseUser(_ data: Data) throws -> GitHubUser {
        do {
            return try JSONDecoder().decode(GitHubUser.self, from: data)
        } catch {
            throw GitHubAPIError(
                kind: .invalidResponse,
                message: "无法解析 GitHub 用户响应",
                detail: error.localizedDescription
            )
        }
    }
}

/// GitHub REST 客户端。token 只保存在内存与请求头中，不写日志。
public struct GitHubClient: @unchecked Sendable {
    public static let apiVersion = "2022-11-28"
    public static let userAgent = "mup-gen-app/" + MupGenVersion.current

    private let token: String?
    private let session: URLSession
    private let baseURL: URL

    public init(token: String? = nil, session: URLSession = .shared, baseURL: URL = URL(string: "https://api.github.com")!) {
        self.token = token?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.session = session
        self.baseURL = baseURL
    }

    public func fetchRepository(owner: String, repo: String) async throws -> RepoInfo {
        let data = try await get(path: ["repos", owner, repo], notFound: .repoNotFound, notFoundMessage: "仓库不存在：" + owner + "/" + repo)
        return try GitHubResponseParser.parseRepo(data)
    }

    public func fetchRelease(owner: String, repo: String, tag: String?) async throws -> ReleaseInfo {
        let path: [String]
        let label: String
        if let tag, !tag.isEmpty {
            path = ["repos", owner, repo, "releases", "tags", tag]
            label = owner + "/" + repo + "@" + tag
        } else {
            path = ["repos", owner, repo, "releases", "latest"]
            label = owner + "/" + repo + " latest"
        }
        let data = try await get(path: path, notFound: .releaseNotFound, notFoundMessage: "Release 不存在：" + label)
        let release = try GitHubResponseParser.parseRelease(data)
        guard !release.assets.isEmpty else {
            throw GitHubAPIError(kind: .releaseNotFound, status: nil, message: "Release 没有资产：" + label, hint: "请检查该 Release 是否附带 dmg/zip/tar 文件")
        }
        return release
    }

    public func currentUser() async throws -> GitHubUser {
        let data = try await get(path: ["user"], notFound: .forbidden, notFoundMessage: "GitHub token 无效")
        return try GitHubResponseParser.parseUser(data)
    }

    /// 需要细粒度/经典 token 的 repo 权限。只读调用。
    public func checkPushPermission(owner: String, repo: String) async throws -> Bool {
        let info = try await fetchRepository(owner: owner, repo: repo)
        return info.permissions?.push == true || info.permissions?.admin == true
    }

    private func get(path: [String], notFound: GitHubAPIError.Kind, notFoundMessage: String) async throws -> Data {
        guard let url = GitHubURLBuilder.url(baseURL: baseURL, path: path) else {
            throw GitHubAPIError(kind: .invalidResponse, message: "无法构造 GitHub API 地址")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 30
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue(GitHubClient.apiVersion, forHTTPHeaderField: "X-GitHub-Api-Version")
        request.setValue(GitHubClient.userAgent, forHTTPHeaderField: "User-Agent")
        if let token {
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw GitHubAPIError(kind: .network, status: nil, message: "无法连接 GitHub", detail: error.localizedDescription, hint: "检查网络或代理设置")
        }
        guard let http = response as? HTTPURLResponse else {
            throw GitHubAPIError(kind: .invalidResponse, message: "GitHub 返回了非 HTTP 响应")
        }
        let bodyMessage = Self.apiMessage(from: data)
        switch http.statusCode {
        case 200...299:
            return data
        case 401, 403:
            let hint = http.value(forHTTPHeaderField: "x-ratelimit-remaining") == "0"
                ? "未认证请求限额已用尽；在设置中填入 GitHub token 可提高限额"
                : "token 权限不足或请求被拒绝"
            throw GitHubAPIError(kind: .forbidden, status: http.statusCode, message: "GitHub 拒绝请求", detail: bodyMessage, hint: hint)
        case 404:
            throw GitHubAPIError(kind: notFound, status: 404, message: notFoundMessage, detail: bodyMessage)
        case 500...599:
            throw GitHubAPIError(kind: .server, status: http.statusCode, message: "GitHub 服务端错误", detail: bodyMessage, hint: "稍后重试")
        default:
            throw GitHubAPIError(kind: .invalidResponse, status: http.statusCode, message: "GitHub 返回了意外状态", detail: bodyMessage)
        }
    }

    private static func apiMessage(from data: Data) -> String? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return object["message"] as? String
    }
}

public enum MupGenVersion {
    /// 单一版本源：.app 的 Info.plist 优先，其次 SPM 资源 VERSION。
    public static let current: String = {
        if Bundle.main.bundleURL.pathExtension.lowercased() == "app",
           let value = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
           !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return value.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let url = Bundle.module.url(forResource: "VERSION", withExtension: nil),
           let value = try? String(contentsOf: url, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
           !value.isEmpty {
            return value
        }
        return "0.0.0"
    }()
}

public extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
