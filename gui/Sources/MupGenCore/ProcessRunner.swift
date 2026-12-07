import Foundation

public struct ProcessResult: Sendable, Equatable {
    public let status: Int32
    public let output: String
    public let timedOut: Bool

    public var succeeded: Bool { status == 0 && !timedOut }
}

/// 只用于调用 hdiutil/ditto/tar/lipo/plutil，不经过 shell，不接受用户拼接的参数。
public enum ProcessRunner {
    public static let hdiutil = "/usr/bin/hdiutil"
    public static let ditto = "/usr/bin/ditto"
    public static let tar = "/usr/bin/tar"
    public static let lipo = "/usr/bin/lipo"
    public static let plutil = "/usr/bin/plutil"

    public static let allowedExecutables: Set<String> = [hdiutil, ditto, tar, lipo, plutil]

    public static func run(_ executable: String, _ arguments: [String], timeout: TimeInterval = 120) throws -> ProcessResult {
        guard allowedExecutables.contains(executable) else {
            throw MupGenError(
                code: "E7",
                message: "拒绝执行未授权的命令",
                detail: executable
            )
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe

        let lock = NSLock()
        var timedOut = false
        try process.run()
        let timer = DispatchWorkItem {
            lock.lock()
            if process.isRunning {
                timedOut = true
                process.terminate()
            }
            lock.unlock()
        }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout, execute: timer)
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        timer.cancel()
        lock.lock()
        let didTimeout = timedOut
        lock.unlock()
        let output = String(data: data, encoding: .utf8) ?? ""
        return ProcessResult(status: process.terminationStatus, output: output, timedOut: didTimeout)
    }

    public static func runChecked(_ executable: String, _ arguments: [String], timeout: TimeInterval = 120) throws -> String {
        let result = try run(executable, arguments, timeout: timeout)
        guard result.succeeded else {
            throw MupGenError(
                code: "E7",
                message: "命令执行失败",
                detail: URL(fileURLWithPath: executable).lastPathComponent + " " + arguments.joined(separator: " ") + "：" + result.output.trimmingCharacters(in: .whitespacesAndNewlines)
            )
        }
        return result.output
    }
}
