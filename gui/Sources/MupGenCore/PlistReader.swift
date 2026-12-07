import Foundation

/// 读取 Info.plist 并组装 InspectedBundle。lipo 失败时仅降级架构，不阻断其他字段。
public enum PlistReader {
    public static func read(appURL: URL) throws -> InspectedBundle {
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: appURL.path, isDirectory: &isDirectory), isDirectory.boolValue else {
            throw MupGenError.invalidApp(appURL.path)
        }
        let infoURL = appURL.appendingPathComponent("Contents/Info.plist")
        guard FileManager.default.fileExists(atPath: infoURL.path) else {
            throw MupGenError.noInfoPlist(infoURL.path)
        }
        let data: Data
        do {
            data = try Data(contentsOf: infoURL)
        } catch {
            throw MupGenError(code: "E5", message: "Info.plist 无法读取", detail: error.localizedDescription)
        }
        let object: Any
        do {
            object = try PropertyListSerialization.propertyList(from: data, options: [], format: nil)
        } catch {
            throw MupGenError(code: "E5", message: "Info.plist 已损坏", detail: error.localizedDescription)
        }
        guard let info = object as? [String: Any] else {
            throw MupGenError(code: "E5", message: "Info.plist 根节点不是字典", detail: infoURL.path)
        }

        let bundleName = appURL.lastPathComponent
        let executable = string(info["CFBundleExecutable"]) ?? bundleName.replacingOccurrences(of: ".app", with: "")
        var architectures: [String] = []
        if !executable.isEmpty {
            let executableURL = appURL.appendingPathComponent("Contents/MacOS/" + executable)
            architectures = (try? ArchDetector.architectures(executable: executableURL)) ?? []
        }
        let sparkle = FileManager.default.fileExists(atPath: appURL.appendingPathComponent("Contents/Frameworks/Sparkle.framework").path)
        let feed = string(info["SUFeedURL"])
        let uiElement = bool(info["LSUIElement"]) ?? false

        return InspectedBundle(
            appPath: appURL,
            bundleId: string(info["CFBundleIdentifier"]),
            displayName: string(info["CFBundleDisplayName"]) ?? string(info["CFBundleName"]),
            bundleName: bundleName,
            shortVersion: string(info["CFBundleShortVersionString"]),
            bundleVersion: string(info["CFBundleVersion"]),
            minimumSystemVersion: normalizeMinOS(string(info["LSMinimumSystemVersion"])),
            executable: executable,
            architectures: architectures,
            architecture: ArchDetector.normalize(architectures),
            uiElement: uiElement,
            sparkleFeedURL: (sparkle || feed != nil) ? feed : nil
        )
    }

    /// GUI 展示与 manifest 统一为 13.0 形式；10.x 保留两段。
    public static func normalizeMinOS(_ raw: String?) -> String? {
        guard var raw else { return nil }
        raw = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = raw.split(separator: ".").map(String.init)
        guard !parts.isEmpty, parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }) else { return nil }
        guard let major = Int(parts[0]) else { return nil }
        if major >= 11 { return String(major) + ".0" }
        if major == 10 {
            let minor = parts.count > 1 ? parts[1] : "0"
            return "10." + minor
        }
        return String(major) + ".0"
    }

    private static func string(_ value: Any?) -> String? {
        if let value = value as? String {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
        return nil
    }

    private static func bool(_ value: Any?) -> Bool? {
        if let value = value as? Bool { return value }
        if let value = value as? String { return value == "1" || value.lowercased() == "true" }
        if let value = value as? NSNumber { return value.boolValue }
        return nil
    }
}
