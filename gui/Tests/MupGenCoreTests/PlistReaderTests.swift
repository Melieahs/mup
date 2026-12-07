import XCTest
@testable import MupGenCore

final class PlistReaderTests: XCTestCase {
    func testReadsBundleMetadataAndArchitecture() throws {
        let directory = try TestSupport.tempDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let app = try TestSupport.appFixture(in: directory)
        let bundle = try PlistReader.read(appURL: app)
        XCTAssertEqual(bundle.bundleId, "com.example.demo")
        XCTAssertEqual(bundle.displayName, "Demo")
        XCTAssertEqual(bundle.bundleName, "Demo.app")
        XCTAssertEqual(bundle.shortVersion, "1.2.3")
        XCTAssertEqual(bundle.bundleVersion, "45")
        XCTAssertEqual(bundle.minimumSystemVersion, "13.0")
        XCTAssertEqual(bundle.executable, "Demo")
        XCTAssertFalse(bundle.architectures.isEmpty, "lipo 应识别 /bin/ls 副本的架构")
        XCTAssertNotNil(bundle.architecture)
        XCTAssertFalse(bundle.uiElement)
    }

    func testMissingInfoPlistThrowsE5() throws {
        let directory = try TestSupport.tempDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let app = directory.appendingPathComponent("Broken.app")
        try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        XCTAssertThrowsError(try PlistReader.read(appURL: app)) { error in
            XCTAssertEqual((error as? MupGenError)?.code, "E5")
        }
    }

    func testCorruptInfoPlistThrowsE5() throws {
        let directory = try TestSupport.tempDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let app = directory.appendingPathComponent("Broken.app")
        try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
        try Data("not a plist".utf8).write(to: app.appendingPathComponent("Contents/Info.plist"))
        XCTAssertThrowsError(try PlistReader.read(appURL: app)) { error in
            XCTAssertEqual((error as? MupGenError)?.code, "E5")
        }
    }

    func testSparkleDetection() throws {
        let directory = try TestSupport.tempDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let app = try TestSupport.appFixture(in: directory, info: [
            "CFBundleIdentifier": "com.example.demo",
            "CFBundleShortVersionString": "1.0",
            "CFBundleExecutable": "Demo",
            "SUFeedURL": "https://example.com/appcast.xml",
        ])
        let bundle = try PlistReader.read(appURL: app)
        XCTAssertEqual(bundle.sparkleFeedURL, "https://example.com/appcast.xml")
    }

    func testMinOSNormalization() {
        XCTAssertEqual(PlistReader.normalizeMinOS("13.0"), "13.0")
        XCTAssertEqual(PlistReader.normalizeMinOS("13.0.0"), "13.0")
        XCTAssertEqual(PlistReader.normalizeMinOS("13"), "13.0")
        XCTAssertEqual(PlistReader.normalizeMinOS("14.2.1"), "14.0")
        XCTAssertEqual(PlistReader.normalizeMinOS("10.15.7"), "10.15")
        XCTAssertNil(PlistReader.normalizeMinOS("beta"))
        XCTAssertNil(PlistReader.normalizeMinOS(nil))
    }
}
