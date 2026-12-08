import XCTest
@testable import MupGenCore

final class ManifestValidatorTests: XCTestCase {
    private let home = "/Users/tester"

    private func codes(_ fields: GenFields) -> [String] {
        ManifestValidator.validate(fields, home: home).issues.map(\.code)
    }

    func testValidFieldsPassAllRules() {
        let report = ManifestValidator.validate(TestSupport.validFields(), home: home)
        XCTAssertFalse(report.hasErrors, "unexpected errors: " + report.errors.map(\.code).joined(separator: ","))
        XCTAssertTrue(report.warnings.isEmpty)
    }

    func testL1URLMustBeHTTPS() {
        var fields = TestSupport.validFields()
        fields.url = "http://example.com/App.zip"
        XCTAssertTrue(codes(fields).contains("local.url.scheme"))
        fields.url = ""
        XCTAssertTrue(codes(fields).contains("local.url.scheme"))
    }

    func testArtifactFormatFromURL() {
        XCTAssertEqual(ArtifactFormat.fromURL("https://a.example/Demo-1.2.3.dmg?sign=abc&t=1"), .dmg)
        XCTAssertEqual(ArtifactFormat.fromURL("https://a.example/Demo.zip"), .zip)
        XCTAssertEqual(ArtifactFormat.fromURL("https://a.example/Demo.tar.gz"), .tar)
        XCTAssertEqual(ArtifactFormat.fromURL("https://a.example/Demo.tgz"), .tar)
        XCTAssertEqual(ArtifactFormat.fromURL("https://a.example/Demo.pkg"), .pkg)
        XCTAssertEqual(ArtifactFormat.fromURL("https://a.example/Demo.iso"), .iso)
        XCTAssertNil(ArtifactFormat.fromURL("https://a.example/download?id=1"))
    }

    func testL13FormatMustMatchURL() {
        var fields = TestSupport.validFields()
        fields.format = .zip
        fields.url = "https://example.com/Demo-1.2.3.dmg"
        let mismatch = ManifestValidator.validate(fields, home: home)
        XCTAssertTrue(mismatch.warnings.contains { $0.code == "local.format.mismatch" })
        XCTAssertFalse(mismatch.errors.contains { $0.code == "local.format.mismatch" })

        fields.format = .dmg
        XCTAssertFalse(ManifestValidator.validate(fields, home: home).issues.map(\.code).contains("local.format.mismatch"))

        // A signed dmg URL keeps its extension after the query string.
        fields.format = .dmg
        fields.url = "https://example.com/Demo.dmg?sign=abc&t=1"
        XCTAssertFalse(ManifestValidator.validate(fields, home: home).issues.map(\.code).contains("local.format.mismatch"))

        // An ISO mirror URL with format=zip is the same class of mistake.
        fields.format = .zip
        fields.url = "https://mirror.example/Demo-1.2.3.iso"
        XCTAssertTrue(ManifestValidator.validate(fields, home: home).warnings.contains { $0.code == "local.format.mismatch" })
        fields.format = .iso
        XCTAssertFalse(ManifestValidator.validate(fields, home: home).issues.map(\.code).contains("local.format.mismatch"))
    }

    func testL2SHA256Format() {
        var fields = TestSupport.validFields()
        fields.sha256 = String(repeating: "A", count: 64)
        XCTAssertTrue(codes(fields).contains("local.sha256.format"))
        fields.sha256 = "abc"
        XCTAssertTrue(codes(fields).contains("local.sha256.format"))
        fields.sha256 = String(repeating: "0", count: 64)
        XCTAssertFalse(codes(fields).contains("local.sha256.format"))
    }

    func testL3IDPattern() {
        var fields = TestSupport.validFields()
        fields.id = "Bad ID"
        XCTAssertTrue(codes(fields).contains("local.id.pattern"))
        fields.id = ".hidden"
        XCTAssertTrue(codes(fields).contains("local.id.pattern"))
    }

    func testL4NameRequiredAndBounded() {
        var fields = TestSupport.validFields()
        fields.name = ""
        XCTAssertTrue(codes(fields).contains("local.name.empty"))
        fields.name = String(repeating: "n", count: 101)
        XCTAssertTrue(codes(fields).contains("local.name.length"))
    }

    func testL5VersionPattern() {
        var fields = TestSupport.validFields()
        fields.version = "-1.0"
        XCTAssertTrue(codes(fields).contains("local.version.pattern"))
        fields.version = ""
        XCTAssertTrue(codes(fields).contains("local.version.pattern"))
    }

    func testL6BundleId() {
        var fields = TestSupport.validFields()
        fields.bundleId = "nodot"
        XCTAssertTrue(codes(fields).contains("local.bundleid.format"))
        fields.bundleId = "com.example.demo"
        XCTAssertFalse(codes(fields).contains("local.bundleid.format"))
    }

    func testL7BundleNameSuffix() {
        var fields = TestSupport.validFields()
        fields.bundleName = "Demo"
        XCTAssertTrue(codes(fields).contains("local.bundlename.suffix"))
    }

    func testL8HomepageIsWarningOnly() {
        var fields = TestSupport.validFields()
        fields.homepage = "ftp://example.com"
        let report = ManifestValidator.validate(fields, home: home)
        XCTAssertTrue(report.warnings.contains { $0.code == "local.homepage.url" })
        XCTAssertFalse(report.errors.contains { $0.code == "local.homepage.url" })
    }

    func testL9MinOSFormat() {
        XCTAssertFalse(codes(TestSupport.validFields()).contains("local.osmin.format"))
        var fields = TestSupport.validFields()
        fields.minOS = "13"
        XCTAssertTrue(codes(fields).contains("local.osmin.format"))
        fields.minOS = "13.0.0"
        XCTAssertFalse(codes(fields).contains("local.osmin.format"))
    }

    func testL10ArchEnum() {
        var fields = TestSupport.validFields()
        fields.arch = "ppc"
        XCTAssertTrue(codes(fields).contains("local.arch.enum"))
    }

    func testL11InstallScopeAndDirectory() {
        var fields = TestSupport.validFields()
        fields.installScope = "system"
        XCTAssertTrue(codes(fields).contains("local.install.scope"))
        fields = TestSupport.validFields()
        fields.installDir = "../evil"
        XCTAssertTrue(codes(fields).contains("local.install.dir"))
        fields.installDir = "/Applications"
        XCTAssertTrue(codes(fields).contains("local.install.dir"))
        fields.installDir = "~/Applications"
        XCTAssertFalse(codes(fields).contains("local.install.dir"))
    }

    func testL12StrategyEnum() {
        var fields = TestSupport.validFields()
        fields.strategy = "disabled"
        XCTAssertTrue(codes(fields).contains("local.strategy.enum"))
    }

    func testMultipleErrorsAreAllReturned() {
        var fields = TestSupport.validFields()
        fields.url = "http://x"
        fields.sha256 = "bad"
        fields.id = "Bad"
        fields.name = ""
        fields.version = ""
        fields.bundleId = ""
        fields.bundleName = ""
        fields.minOS = "13"
        let report = ManifestValidator.validate(fields, home: home)
        XCTAssertGreaterThanOrEqual(report.errors.count, 8)
        XCTAssertEqual(report.errors.count, Set(report.errors.map(\.code)).count, "错误码不应重复")
    }
}
