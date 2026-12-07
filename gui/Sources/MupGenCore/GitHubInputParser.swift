import Foundation

/// 解析后的 GitHub 输入。
public struct GitHubInput: Sendable, Equatable {
    public let owner: String
    public let repo: String
    public let tag: String?
    public let assetName: String?

    public init(owner: String, repo: String, tag: String? = nil, assetName: String? = nil) {
        self.owner = owner
        self.repo = repo
        self.tag = tag
        self.assetName = assetName
    }

    public var repository: String { owner + "/" + repo }

    public var repositoryURL: URL {
        URL(string: "https://github.com/" + repository)!
    }
}

public enum GitHubInputError: Error, Equatable, LocalizedError {
    case invalid(String)

    public var errorDescription: String? {
        switch self {
        case .invalid(let message): return message
        }
    }
}

/// 支持 owner/repo、仓库 URL、release page、latest、tag、资产直链。
public enum GitHubInputParser {
    public static let attemptedForms = [
        "owner/repo",
        "https://github.com/owner/repo",
        "https://github.com/owner/repo/releases",
        "https://github.com/owner/repo/releases/latest",
        "https://github.com/owner/repo/releases/tag/<tag>",
        "https://github.com/owner/repo/releases/download/<tag>/<asset>",
    ]

    public static func parse(_ raw: String) throws -> GitHubInput {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            throw GitHubInputError.invalid("请输入 GitHub 仓库、Release 或资产 URL")
        }
        if text.hasPrefix("<"), text.hasSuffix(">") {
            text = String(text.dropFirst().dropLast())
        }

        if text.range(of: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", options: .regularExpression) != nil {
            let parts = text.split(separator: "/").map(String.init)
            return try make(owner: parts[0], repo: parts[1])
        }

        if !text.contains("://") {
            if text.lowercased().hasPrefix("github.com/") {
                text = "https://" + text
            } else {
                throw invalid("无法识别输入；支持 " + attemptedForms.joined(separator: "、"))
            }
        }

        guard let components = URLComponents(string: text), let scheme = components.scheme?.lowercased(),
              scheme == "https" || scheme == "http" else {
            throw invalid("请输入合法的 https://github.com/... URL")
        }
        guard let host = components.host?.lowercased(), host == "github.com" || host == "www.github.com" else {
            throw invalid("只支持 github.com 链接，收到 " + (components.host ?? "未知主机"))
        }

        let parts = components.path.split(separator: "/", omittingEmptySubsequences: true).map {
            String($0).removingPercentEncoding ?? String($0)
        }
        guard parts.count >= 2 else {
            throw invalid("GitHub URL 至少需要 owner/repo 两段路径")
        }
        let owner = parts[0]
        let repo = parts[1].replacingOccurrences(of: "(\\.git)$", with: "", options: [.regularExpression, .caseInsensitive])

        if parts.count == 2 {
            return try make(owner: owner, repo: repo)
        }

        guard parts[2] == "releases" else {
            throw invalid("不支持的 GitHub 路径：/" + parts.joined(separator: "/"))
        }
        if parts.count == 3 {
            return try make(owner: owner, repo: repo)
        }
        switch parts[3] {
        case "latest":
            guard parts.count == 4 else {
                throw invalid("latest 链接后面不应再有路径")
            }
            return try make(owner: owner, repo: repo)
        case "tag", "tags":
            guard parts.count == 5 else {
                throw invalid("Release tag 链接应为 /releases/tag/<tag>")
            }
            return try make(owner: owner, repo: repo, tag: parts[4])
        case "download":
            guard parts.count == 6 else {
                throw invalid("资产直链应为 /releases/download/<tag>/<asset>")
            }
            return try make(owner: owner, repo: repo, tag: parts[4], assetName: parts[5])
        default:
            throw invalid("不支持的 Release 路径：/" + parts.joined(separator: "/"))
        }
    }

    private static func make(owner: String, repo: String, tag: String? = nil, assetName: String? = nil) throws -> GitHubInput {
        guard owner.range(of: "^[A-Za-z0-9_.-]+$", options: .regularExpression) != nil,
              repo.range(of: "^[A-Za-z0-9_.-]+$", options: .regularExpression) != nil,
              !owner.isEmpty, !repo.isEmpty else {
            throw invalid("owner/repo 只能包含字母、数字、点、下划线和连字符")
        }
        return GitHubInput(owner: owner, repo: repo, tag: tag, assetName: assetName)
    }

    private static func invalid(_ message: String) -> GitHubInputError {
        .invalid(message + "；已尝试：" + attemptedForms.joined(separator: "、"))
    }
}
