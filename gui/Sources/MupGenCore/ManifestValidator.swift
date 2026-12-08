import Foundation

public struct ValidationIssue: Identifiable, Equatable, Sendable {
    public enum Severity: String, Sendable, Comparable {
        case warning
        case error

        public static func < (lhs: Severity, rhs: Severity) -> Bool {
            lhs == .warning && rhs == .error
        }
    }

    public let rule: String
    public let code: String
    public let field: FieldKey?
    public let message: String
    public let severity: Severity

    public var id: String { code + ":" + (field?.rawValue ?? "-") }

    public init(rule: String, code: String, field: FieldKey?, message: String, severity: Severity) {
        self.rule = rule
        self.code = code
        self.field = field
        self.message = message
        self.severity = severity
    }
}

public struct ValidationReport: Sendable, Equatable {
    public let issues: [ValidationIssue]

    public init(issues: [ValidationIssue]) {
        self.issues = issues
    }

    public var errors: [ValidationIssue] { issues.filter { $0.severity == .error } }
    public var warnings: [ValidationIssue] { issues.filter { $0.severity == .warning } }
    public var hasErrors: Bool { !errors.isEmpty }
    public var isValidForSave: Bool { !hasErrors }
}

/// GUI 的 L1-L13 检查。纯函数，不访问网络与文件系统；home 由调用方注入以便测试。
public enum ManifestValidator {
    public static func validate(_ fields: GenFields, home: String = NSHomeDirectory()) -> ValidationReport {
        var issues: [ValidationIssue] = []

        // L1 url: 非空且 https
        if fields.url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            issues.append(.init(rule: "L1", code: "local.url.scheme", field: .url, message: "资产 URL 不能为空", severity: .error))
        } else if !isHTTPS(fields.url) {
            issues.append(.init(rule: "L1", code: "local.url.scheme", field: .url, message: "资产 URL 必须是 https 绝对链接", severity: .error))
        }

        // L2 sha256: 可省略；给出时必须是 64 位小写 hex
        if fields.sha256.isEmpty {
            issues.append(.init(rule: "L2", code: "local.sha256.missing", field: .sha256, message: "未填写 SHA-256；update.strategy 将为 manual", severity: .warning))
        } else if !Sha256.isValid(fields.sha256) {
            issues.append(.init(rule: "L2", code: "local.sha256.format", field: .sha256, message: "SHA-256 必须是 64 位小写十六进制", severity: .error))
        }

        // L3 id
        if fields.id.isEmpty {
            issues.append(.init(rule: "L3", code: "local.id.pattern", field: .id, message: "id 不能为空", severity: .error))
        } else if !IDNormalizer.isValid(fields.id) {
            issues.append(.init(rule: "L3", code: "local.id.pattern", field: .id, message: "id 只能包含小写字母、数字、点、下划线和连字符，且以字母或数字开头", severity: .error))
        }

        // L4 name
        if fields.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            issues.append(.init(rule: "L4", code: "local.name.empty", field: .name, message: "name 不能为空", severity: .error))
        } else if fields.name.count > 100 {
            issues.append(.init(rule: "L4", code: "local.name.length", field: .name, message: "name 不能超过 100 个字符", severity: .error))
        }

        // L5 version
        if !matches(fields.version, "^[A-Za-z0-9][A-Za-z0-9._+-]*$") {
            issues.append(.init(rule: "L5", code: "local.version.pattern", field: .version, message: "version 不能为空，且只能包含字母、数字、点、下划线、加号和连字符", severity: .error))
        }

        // L6 bundleId
        if fields.bundleId.isEmpty {
            issues.append(.init(rule: "L6", code: "local.bundleid.format", field: .bundleId, message: "bundleId 不能为空", severity: .error))
        } else if !matches(fields.bundleId, "^[A-Za-z0-9.-]+$") || !fields.bundleId.contains(".") {
            issues.append(.init(rule: "L6", code: "local.bundleid.format", field: .bundleId, message: "bundleId 必须包含至少一个点，且只能包含字母、数字、点和连字符", severity: .error))
        }

        // L7 bundleName
        if fields.bundleName.isEmpty {
            issues.append(.init(rule: "L7", code: "local.bundlename.suffix", field: .bundleName, message: "bundleName 不能为空", severity: .error))
        } else if !fields.bundleName.lowercased().hasSuffix(".app") {
            issues.append(.init(rule: "L7", code: "local.bundlename.suffix", field: .bundleName, message: "bundleName 必须以 .app 结尾", severity: .error))
        }

        // L8 homepage 可选；给出时必须是 http/https
        if !fields.homepage.isEmpty, !isHTTP(fields.homepage) {
            issues.append(.init(rule: "L8", code: "local.homepage.url", field: .homepage, message: "homepage 必须是 http/https 绝对链接", severity: .warning))
        }

        // L9 os.min
        if fields.minOS.isEmpty {
            issues.append(.init(rule: "L9", code: "local.osmin.format", field: .minOS, message: "未声明最低系统版本", severity: .warning))
        } else if !matches(fields.minOS, "^\\d{1,2}(\\.\\d{1,2}){1,2}$") {
            issues.append(.init(rule: "L9", code: "local.osmin.format", field: .minOS, message: "os.min 必须形如 13.0 或 10.14.6", severity: .error))
        }

        // L10 arch
        if Arch(rawValue: fields.arch) == nil {
            issues.append(.init(rule: "L10", code: "local.arch.enum", field: .arch, message: "arch 只能是 x86_64、arm64 或 universal", severity: .error))
        }

        // L11 install
        let install = expandTilde(fields.installDir, home: home)
        if fields.installScope != "user" {
            issues.append(.init(rule: "L11", code: "local.install.scope", field: .installScope, message: "P0 只支持 user scope", severity: .error))
        }
        if install.isEmpty || !isUnder(install, parent: home) || install == home {
            issues.append(.init(rule: "L11", code: "local.install.dir", field: .installDir, message: "install.dir 必须展开到 $HOME 之下", severity: .error))
        }

        // L12 strategy
        if UpdateStrategy(rawValue: fields.strategy) == nil {
            issues.append(.init(rule: "L12", code: "local.strategy.enum", field: .strategy, message: "update.strategy 只能是 self、managed 或 manual", severity: .error))
        }

        // L13 format: the URL extension must agree with the declared format
        if let inferred = ArtifactFormat.fromURL(fields.url), inferred != fields.format {
            issues.append(.init(rule: "L13", code: "local.format.mismatch", field: .format, message: "url 的扩展名是 .\(inferred.rawValue)，format 却是 \(fields.format.rawValue)：mup 安装时会用错解包器而失败", severity: .warning))
        }

        // 额外：schema 约束（size 非负）
        if let size = fields.size, size < 0 {
            issues.append(.init(rule: "L2", code: "local.size.negative", field: .size, message: "size 不能为负数", severity: .error))
        }

        return ValidationReport(issues: issues)
    }

    public static func isHTTPS(_ value: String) -> Bool {
        guard let components = URLComponents(string: value), components.scheme?.lowercased() == "https" else { return false }
        return !(components.host ?? "").isEmpty
    }

    public static func isHTTP(_ value: String) -> Bool {
        guard let components = URLComponents(string: value), let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
        return !(components.host ?? "").isEmpty
    }

    public static func expandTilde(_ path: String, home: String) -> String {
        if path == "~" { return home }
        if path.hasPrefix("~/") { return home + String(path.dropFirst()) }
        return path
    }

    public static func isUnder(_ path: String, parent: String) -> Bool {
        let normalizedParent = parent.hasSuffix("/") ? parent : parent + "/"
        return path.hasPrefix(normalizedParent) && !path.split(separator: "/").contains("..")
    }

    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }
}
