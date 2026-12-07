import Foundation
import XCTest
@testable import MupGenCore

enum TestSupport {
    static func tempDirectory(_ name: String = "mup-gen-tests") throws -> URL {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(name + "-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    static func date(_ iso: String) -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: iso)!
    }

    static func validFields() -> GenFields {
        GenFields(
            id: "demo-app",
            name: "Demo",
            version: "1.2.3",
            description: "A demo app",
            homepage: "https://example.com/demo",
            license: "MIT",
            vendor: "com",
            bundleId: "com.example.demo",
            bundleName: "Demo.app",
            minOS: "13.0",
            arch: "universal",
            format: .zip,
            url: "https://example.com/Demo-1.2.3.zip",
            sha256: String(repeating: "a", count: 64),
            size: 123,
            strategy: "managed"
        )
    }

    static func appFixture(in directory: URL, name: String = "Demo.app", info: [String: Any]? = nil, executable: Bool = true) throws -> URL {
        let app = directory.appendingPathComponent(name, isDirectory: true)
        try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents/MacOS"), withIntermediateDirectories: true)
        let plist: [String: Any] = info ?? [
            "CFBundleIdentifier": "com.example.demo",
            "CFBundleDisplayName": "Demo",
            "CFBundleName": "Demo",
            "CFBundleShortVersionString": "1.2.3",
            "CFBundleVersion": "45",
            "CFBundleExecutable": "Demo",
            "LSMinimumSystemVersion": "13.0",
            "LSUIElement": false,
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        try data.write(to: app.appendingPathComponent("Contents/Info.plist"))
        if executable {
            try FileManager.default.copyItem(at: URL(fileURLWithPath: "/bin/ls"), to: app.appendingPathComponent("Contents/MacOS/Demo"))
        }
        return app
    }

    static func releaseJSON() -> String {
        """
        {
          "tag_name": "v0.17.0",
          "name": "v0.17.0",
          "target_commitish": "master",
          "html_url": "https://github.com/acme/terminal/releases/tag/v0.17.0",
          "assets": [
            {
              "id": 11,
              "name": "Terminal-v0.17.0.dmg",
              "size": 6136240,
              "browser_download_url": "https://github.com/acme/terminal/releases/download/v0.17.0/Terminal-v0.17.0.dmg",
              "digest": "sha256:ad8d7de35fb38e43184776cac6dfee05ca325caa0b6639a06a55e54e4b026620",
              "content_type": "application/x-apple-diskimage"
            },
            {
              "id": 12,
              "name": "Terminal-v0.17.0-arm64.dmg",
              "size": 6000000,
              "browser_download_url": "https://github.com/acme/terminal/releases/download/v0.17.0/Terminal-v0.17.0-arm64.dmg"
            }
          ]
        }
        """
    }

    static func repoJSON() -> String {
        """
        {
          "full_name": "acme/terminal",
          "description": "A terminal",
          "html_url": "https://github.com/acme/terminal",
          "default_branch": "main",
          "license": { "spdx_id": "MIT", "name": "MIT License" },
          "permissions": { "admin": false, "push": true, "pull": true },
          "archived": false
        }
        """
    }
}
