import Foundation

/// 与 CLI 的 normalizeId 完全一致：manifest id 规范化。
public enum IDNormalizer {
    public static func normalize(_ base: String) -> String {
        var id = base.lowercased().map { character -> Character in
            if character.isASCII, character.isLetter || character.isNumber || character == "." || character == "_" || character == "-" {
                return character
            }
            return "-"
        }.reduce(into: "") { $0.append($1) }

        id = id.replacingOccurrences(of: "-+", with: "-", options: .regularExpression)
        id = id.replacingOccurrences(of: "^[-.]+", with: "", options: .regularExpression)
        id = id.replacingOccurrences(of: "[-.]+$", with: "", options: .regularExpression)
        guard !id.isEmpty else { return "" }
        if let first = id.first, !(first.isASCII && (first.isLetter || first.isNumber)) {
            id = "p-" + id
        }
        if id.count > 64 {
            let prefix = String(id.prefix(55)).replacingOccurrences(of: "[-.]+$", with: "", options: .regularExpression)
            let hash = String(Sha256.hash(data: Data(base.utf8)).prefix(8))
            id = prefix + "-" + hash
        }
        return id
    }

    /// 只用仓库名（v0.9.0 起不再拼接 owner）。
    public static func githubId(repo: String) -> String {
        normalize(repo)
    }

    public static func appId(appURL: URL) -> String {
        let name = appURL.lastPathComponent
        let base = name.replacingOccurrences(of: "(\\.app)$", with: "", options: [.regularExpression, .caseInsensitive])
        return normalize(base)
    }

    public static func isValid(_ id: String) -> Bool {
        id.range(of: "^[a-z0-9][a-z0-9._-]*$", options: .regularExpression) != nil
    }
}
