import XCTest
@testable import MupGenCore

final class AssetResolverTests: XCTestCase {
    private func asset(_ id: Int64, _ name: String, size: Int64 = 100) -> ReleaseAsset {
        ReleaseAsset(id: id, name: name, size: size, downloadURL: URL(string: "https://example.com/" + name)!, digest: "sha256:" + String(repeating: "b", count: 64))
    }

    func testSelectsMatchingArchitecture() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App-arm64.dmg"),
            asset(2, "App-x86_64.dmg"),
            asset(3, "App-universal.dmg"),
        ], target: .x86_64)
        XCTAssertEqual(candidates.first?.name, "App-universal.dmg")
        XCTAssertTrue(candidates.first?.eligibility.isEligible == true)
        let arm = candidates.first { $0.name == "App-arm64.dmg" }
        XCTAssertEqual(arm?.eligibility, .architectureMismatch(expected: .x86_64, found: .arm64))
    }

    func testPkgIsIneligibleWhenOtherFormatsExist() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App.pkg"),
            asset(2, "App.dmg"),
        ], target: .x86_64)
        XCTAssertEqual(candidates.first(where: { $0.eligibility.isEligible })?.name, "App.dmg")
        XCTAssertEqual(candidates.first(where: { $0.name == "App.pkg" })?.eligibility, .pkgUnsupported)
    }

    func testAllPkgHasNoEligibleCandidate() {
        let candidates = AssetResolver.resolve(assets: [asset(1, "App.pkg")], target: .x86_64)
        XCTAssertNil(AssetResolver.best(in: candidates))
    }

    func testScoreTieUsesSizeThenId() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App.dmg", size: 10),
            asset(2, "App.dmg", size: 20),
            asset(3, "App.dmg", size: 20),
        ], target: .x86_64)
        XCTAssertEqual(candidates.first?.id, 3)
        XCTAssertEqual(candidates.dropFirst().first?.id, 2)
    }

    func testUniversalTargetRequiresUniversalAsset() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App-arm64.zip"),
            asset(2, "App-universal.zip"),
        ], target: .universal)
        XCTAssertEqual(candidates.first(where: { $0.eligibility.isEligible })?.name, "App-universal.zip")
    }

    func testExcludedAuxiliaryAssets() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App.dmg.sha256"),
            asset(2, "notes.txt"),
            asset(3, "App.dmg"),
        ], target: .x86_64)
        XCTAssertEqual(candidates.first(where: { $0.eligibility.isEligible })?.name, "App.dmg")
        XCTAssertEqual(candidates.first { $0.name == "notes.txt" }?.eligibility, .unsupportedFormat)
    }

    func testPlatformSpecificAssetsAreExcluded() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App-windows-x64.zip"),
            asset(2, "App-linux-x86_64.tar.gz"),
            asset(3, "App-osx32.dmg"),
            asset(4, "App-macOS-universal.dmg"),
            asset(5, "App.zip"),
        ], target: .x86_64)
        XCTAssertEqual(candidates.first { $0.name == "App-windows-x64.zip" }?.eligibility, .unsupportedPlatform)
        XCTAssertEqual(candidates.first { $0.name == "App-linux-x86_64.tar.gz" }?.eligibility, .unsupportedPlatform)
        XCTAssertEqual(candidates.first { $0.name == "App-osx32.dmg" }?.eligibility, .unsupportedPlatform)
        XCTAssertEqual(AssetResolver.best(in: candidates)?.name, "App-macOS-universal.dmg")
        XCTAssertEqual(candidates.first { $0.name == "App.zip" }?.eligibility, .eligible)
    }

    func testMacPlatformTokenDoesNotExclude() {
        let candidates = AssetResolver.resolve(assets: [
            asset(1, "App-macos-x86_64.dmg"),
            asset(2, "App-mac-arm64.dmg"),
        ], target: .x86_64)
        XCTAssertEqual(AssetResolver.best(in: candidates)?.name, "App-macos-x86_64.dmg")
        XCTAssertTrue(candidates.allSatisfy { $0.eligibility != .unsupportedPlatform })
    }

    func testFormatDetection() {
        XCTAssertEqual(AssetResolver.format(for: "A.tar.gz"), .tar)
        XCTAssertEqual(AssetResolver.format(for: "A.tgz"), .tar)
        XCTAssertEqual(AssetResolver.format(for: "A.DMG"), .dmg)
        XCTAssertEqual(AssetResolver.format(for: "A.pkg"), .pkg)
        XCTAssertEqual(AssetResolver.format(for: "A.iso"), .iso)
        XCTAssertEqual(AssetResolver.format(for: "A.exe"), .unknown)
    }
}
