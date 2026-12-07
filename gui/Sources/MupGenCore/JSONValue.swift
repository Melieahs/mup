import Foundation

/// 手写有序 JSON 值。manifest 的键顺序由构造顺序决定，不能依赖字典。
public indirect enum JSONValue: Sendable {
    case string(String)
    case int(Int)
    case bool(Bool)
    case object([(String, JSONValue)])
    case array([JSONValue])
    case null

    /// 序列化为 2 空格缩进、LF、末尾单个换行的 JSON 文本。
    public func serialized() -> String {
        render(level: 0) + "\n"
    }

    private func render(level: Int) -> String {
        switch self {
        case .string(let value):
            return JSONValue.quote(value)
        case .int(let value):
            return String(value)
        case .bool(let value):
            return value ? "true" : "false"
        case .null:
            return "null"
        case .array(let values):
            if values.isEmpty { return "[]" }
            let indent = String(repeating: "  ", count: level + 1)
            let closing = String(repeating: "  ", count: level)
            let body = values.map { indent + $0.render(level: level + 1) }.joined(separator: ",\n")
            return "[\n" + body + "\n" + closing + "]"
        case .object(let entries):
            if entries.isEmpty { return "{}" }
            let indent = String(repeating: "  ", count: level + 1)
            let closing = String(repeating: "  ", count: level)
            let body = entries.map { key, value in
                indent + JSONValue.quote(key) + ": " + value.render(level: level + 1)
            }.joined(separator: ",\n")
            return "{\n" + body + "\n" + closing + "}"
        }
    }

    /// JSON 字符串转义：仅转义引号、反斜杠与控制字符，非 ASCII 原样保留。
    public static func quote(_ value: String) -> String {
        var out = "\""
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x22:
                out += "\\\""
            case 0x5C:
                out += "\\\\"
            case 0x08:
                out += "\\b"
            case 0x0C:
                out += "\\f"
            case 0x0A:
                out += "\\n"
            case 0x0D:
                out += "\\r"
            case 0x09:
                out += "\\t"
            case 0x00...0x1F:
                out += String(format: "\\u%04x", scalar.value)
            default:
                out.unicodeScalars.append(scalar)
            }
        }
        out += "\""
        return out
    }
}

public extension JSONValue {
    static func from(_ value: String?) -> JSONValue? {
        guard let value, !value.isEmpty else { return nil }
        return .string(value)
    }

    static func from(_ value: Int64?) -> JSONValue? {
        guard let value else { return nil }
        return .int(Int(value))
    }
}

/// 便于构造有序对象：过滤 nil 子值，保持调用顺序。
public func jsonObject(_ entries: [(String, JSONValue?)]) -> JSONValue {
    .object(entries.compactMap { key, value in
        guard let value else { return nil }
        return (key, value)
    })
}
