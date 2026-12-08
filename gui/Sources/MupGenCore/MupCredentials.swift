import Foundation

/// 复用 mup CLI 已配置的凭据：~/.mup/credentials.json 的 github.token。
/// 只读取，不写回；GUI 自己保存的 token 仍在钥匙串中。
public enum MupCredentials {
    public static func gitHubToken(homeDirectory: String = NSHomeDirectory()) -> String? {
        let url = URL(fileURLWithPath: homeDirectory, isDirectory: true)
            .appendingPathComponent(".mup", isDirectory: true)
            .appendingPathComponent("credentials.json")
        guard let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let github = root["github"] as? [String: Any],
              let token = github["token"] as? String else {
            return nil
        }
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
