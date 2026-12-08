import Foundation

public enum ArchiveInspector {
    /// 解包 dmg/zip/tar 到 workDir，找到唯一 .app 并读取 Info.plist。
    public static func inspect(archive: URL, format: ArtifactFormat, workDir: URL) throws -> InspectedBundle {
        try FileManager.default.createDirectory(at: workDir, withIntermediateDirectories: true)
        switch format {
        case .dmg, .iso:
            return try inspectDMG(archive: archive, workDir: workDir)
        case .zip:
            let dest = workDir.appendingPathComponent("unpacked", isDirectory: true)
            try FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
            let result = try ProcessRunner.run(ProcessRunner.ditto, ["-x", "-k", archive.path, dest.path], timeout: 180)
            guard result.succeeded else {
                throw MupGenError.unpackFailed(result.output.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            return try inspectDirectory(dest, workDir: workDir)
        case .tar:
            let dest = workDir.appendingPathComponent("unpacked", isDirectory: true)
            try FileManager.default.createDirectory(at: dest, withIntermediateDirectories: true)
            let result = try ProcessRunner.run(ProcessRunner.tar, ["-xzf", archive.path, "-C", dest.path], timeout: 180)
            guard result.succeeded else {
                throw MupGenError.unpackFailed(result.output.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            return try inspectDirectory(dest, workDir: workDir)
        case .app:
            return try PlistReader.read(appURL: archive)
        case .pkg, .unknown:
            throw MupGenError(code: "E7", message: "不支持的资产格式", detail: format.rawValue)
        }
    }

    public static func findApps(in directory: URL, maxDepth: Int = 3) -> [URL] {
        var results: [URL] = []
        func walk(_ url: URL, depth: Int) {
            guard depth <= maxDepth else { return }
            let children = (try? FileManager.default.contentsOfDirectory(at: url, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles])) ?? []
            for child in children {
                let isDirectory = (try? child.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                guard isDirectory else { continue }
                if child.pathExtension.lowercased() == "app" {
                    results.append(child)
                } else {
                    walk(child, depth: depth + 1)
                }
            }
        }
        walk(directory, depth: 1)
        return results
    }

    private static func inspectDirectory(_ directory: URL, workDir: URL) throws -> InspectedBundle {
        let apps = findApps(in: directory)
        guard apps.count == 1, let app = apps.first else {
            if apps.isEmpty {
                throw MupGenError(code: "E7", message: "归档中没有 .app", detail: directory.path)
            }
            throw MupGenError.multipleBundles(apps.map(\.lastPathComponent).joined(separator: ", "))
        }
        return try PlistReader.read(appURL: app)
    }

    private static func inspectDMG(archive: URL, workDir: URL) throws -> InspectedBundle {
        let mount = workDir.appendingPathComponent("mnt", isDirectory: true)
        try? FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
        let attach = try ProcessRunner.run(ProcessRunner.hdiutil, ["attach", "-nobrowse", "-readonly", "-mountpoint", mount.path, archive.path], timeout: 180)
        guard attach.succeeded else {
            throw MupGenError.unpackFailed(attach.output.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        defer {
            _ = try? ProcessRunner.run(ProcessRunner.hdiutil, ["detach", mount.path, "-force"], timeout: 60)
        }
        let apps = findApps(in: mount)
        guard apps.count == 1, let app = apps.first else {
            if apps.isEmpty {
                throw MupGenError(code: "E7", message: "挂载的镜像中没有 .app", detail: mount.path)
            }
            throw MupGenError.multipleBundles(apps.map(\.lastPathComponent).joined(separator: ", "))
        }
        // Copy under the bundle's real name: the manifest derives bundleName
        // from the copied path, and a fixed placeholder name would leak into
        // generated manifests (it did: every dmg manifest said inspected.app).
        let copy = workDir.appendingPathComponent(app.lastPathComponent, isDirectory: true)
        let result = try ProcessRunner.run(ProcessRunner.ditto, [app.path, copy.path], timeout: 120)
        guard result.succeeded else {
            throw MupGenError.unpackFailed(result.output.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        return try PlistReader.read(appURL: copy)
    }
}

public enum LocalArchiver {
    /// 把 .app 打成 zip（等价 --archive），返回 zip 与大小。
    public static func createZip(appURL: URL, destination: URL) throws -> (url: URL, size: Int64) {
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: destination.path) {
            try FileManager.default.removeItem(at: destination)
        }
        let result = try ProcessRunner.run(
            ProcessRunner.ditto,
            ["-c", "-k", "--sequesterRsrc", "--keepParent", appURL.path, destination.path],
            timeout: 180
        )
        guard result.succeeded else {
            throw MupGenError(code: "E7", message: "无法打包本地应用", detail: result.output.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let size = (try? destination.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { Int64($0) } ?? 0
        return (destination, size)
    }
}
