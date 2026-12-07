import Foundation

/// 统一构造 GitHub REST URL：路径段逐个 percent-encode，斜杠只作为分隔符。
enum GitHubURLBuilder {
    static func url(baseURL: URL, path: [String], query: [URLQueryItem] = []) -> URL? {
        var text = baseURL.absoluteString
        if !text.hasSuffix("/") { text += "/" }
        text += path.map(encodeComponent).joined(separator: "/")
        guard var components = URLComponents(string: text) else { return nil }
        if !query.isEmpty { components.queryItems = query }
        return components.url
    }

    static func encodeComponent(_ value: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/?#%")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }
}
