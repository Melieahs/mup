import Foundation
import XCTest
@testable import MupGenCore

/// Regression: dmg inspection must keep the bundle's real name. The manifest
/// derives bundleName from the inspected path, and a fixed placeholder
/// ("inspected.app") used to leak into every dmg-generated manifest.
final class ArchiveInspectorTests: XCTestCase {
    private var repoRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // MupGenCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // gui
            .deletingLastPathComponent() // mup
    }

    func testDMGBundleKeepsRealName() throws {
        let fixture = repoRoot
            .appendingPathComponent("tests", isDirectory: true)
            .appendingPathComponent("fixtures", isDirectory: true)
            .appendingPathComponent("artifacts", isDirectory: true)
            .appendingPathComponent("hello-1.0.0.dmg")
        guard FileManager.default.fileExists(atPath: fixture.path) else {
            throw XCTSkip("fixture dmg not found at \(fixture.path)")
        }
        let work = FileManager.default.temporaryDirectory
            .appendingPathComponent("mup-gen-archive-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: work) }

        let bundle = try ArchiveInspector.inspect(archive: fixture, format: .dmg, workDir: work)
        XCTAssertEqual(bundle.bundleName, "Hello.app")
        XCTAssertEqual(bundle.bundleId, "com.example.hello")
        XCTAssertEqual(bundle.shortVersion, "1.0.0")
    }
}
