import Foundation

/// GUI 侧错误码（E1-E23, E30-E36）。文案与 docs/gui-generator.md 对齐。
public struct MupGenError: Error, LocalizedError, Equatable, Sendable {
    public let code: String
    public let message: String
    public let detail: String?
    public let hint: String?

    public init(code: String, message: String, detail: String? = nil, hint: String? = nil) {
        self.code = code
        self.message = message
        self.detail = detail
        self.hint = hint
    }

    public var errorDescription: String? {
        var text = "[" + code + "] " + message
        if let detail, !detail.isEmpty { text += "：" + detail }
        return text
    }

    public static func invalidApp(_ detail: String) -> MupGenError {
        MupGenError(code: "E1", message: "选择的不是 .app 应用包", detail: detail)
    }

    public static func multipleApps(_ detail: String) -> MupGenError {
        MupGenError(code: "E2", message: "一次只能选择一个 .app", detail: detail)
    }

    public static func unsupportedInput(_ detail: String) -> MupGenError {
        MupGenError(code: "E3", message: "无法识别输入链接", detail: detail)
    }

    public static func unsupportedArchive(_ detail: String) -> MupGenError {
        MupGenError(
            code: "E4",
            message: "请先解压或选择其中的 .app",
            detail: detail,
            hint: "支持直接拖入 .app；.dmg/.zip/.tar 请先挂载或解包"
        )
    }

    public static func noInfoPlist(_ path: String) -> MupGenError {
        MupGenError(code: "E5", message: "应用缺少 Info.plist", detail: path)
    }

    public static func multipleBundles(_ detail: String) -> MupGenError {
        MupGenError(code: "E6", message: "归档中存在多个 .app", detail: detail)
    }

    public static func unpackFailed(_ detail: String) -> MupGenError {
        MupGenError(code: "E7", message: "解包失败", detail: detail)
    }

    public static func archFailed(_ detail: String) -> MupGenError {
        MupGenError(code: "E8", message: "无法检测应用架构", detail: detail)
    }

    public static func digestMismatch(expected: String, actual: String) -> MupGenError {
        MupGenError(code: "E15", message: "SHA-256 与 GitHub digest 不一致", detail: "expected " + expected + ", got " + actual)
    }
}
