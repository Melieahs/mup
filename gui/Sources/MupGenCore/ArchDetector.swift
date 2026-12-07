import Darwin
import Foundation

public enum ArchDetector {
    /// 当前主机架构（不是进程是否 Rosetta，与 uname -m 口径一致）。
    public static var hostArchitecture: Arch {
        var info = utsname()
        uname(&info)
        let machine = withUnsafePointer(to: &info.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 256) { String(cString: $0) }
        }
        if machine.hasPrefix("arm64") { return .arm64 }
        return .x86_64
    }

    public static func architectures(executable: URL) throws -> [String] {
        let result = try ProcessRunner.run(ProcessRunner.lipo, ["-archs", executable.path], timeout: 30)
        guard result.succeeded else {
            throw MupGenError(code: "E8", message: "lipo 无法读取架构", detail: result.output.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return result.output.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    }

    /// arm64e→arm64、i386→x86_64；同时含 x86_64 与 arm64 则为 universal。
    public static func normalize(_ architectures: [String]) -> Arch? {
        var hasArm = false
        var hasX86 = false
        for raw in architectures {
            switch raw.lowercased() {
            case "arm64", "arm64e": hasArm = true
            case "x86_64", "x86-64", "i386", "x64": hasX86 = true
            case "universal", "universal2": return .universal
            default: continue
            }
        }
        if hasArm && hasX86 { return .universal }
        if hasArm { return .arm64 }
        if hasX86 { return .x86_64 }
        return nil
    }
}
