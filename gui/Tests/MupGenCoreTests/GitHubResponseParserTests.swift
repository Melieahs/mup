import XCTest
@testable import MupGenCore

final class GitHubResponseParserTests: XCTestCase {
    func testParsesReleaseAssets() throws {
        let release = try GitHubResponseParser.parseRelease(Data(TestSupport.releaseJSON().utf8))
        XCTAssertEqual(release.tagName, "v0.17.0")
        XCTAssertEqual(release.assets.count, 2)
        let first = try XCTUnwrap(release.assets.first)
        XCTAssertEqual(first.name, "Terminal-v0.17.0.dmg")
        XCTAssertEqual(first.size, 6136240)
        XCTAssertEqual(first.sha256FromDigest, "ad8d7de35fb38e43184776cac6dfee05ca325caa0b6639a06a55e54e4b026620")
        XCTAssertNil(release.assets[1].digest)
        XCTAssertEqual(release.assets[1].sha256FromDigest, nil)
    }

    func testParsesRepository() throws {
        let repo = try GitHubResponseParser.parseRepo(Data(TestSupport.repoJSON().utf8))
        XCTAssertEqual(repo.fullName, "acme/terminal")
        XCTAssertEqual(repo.defaultBranch, "main")
        XCTAssertEqual(repo.license?.spdxId, "MIT")
        XCTAssertEqual(repo.permissions?.push, true)
        XCTAssertEqual(repo.archived, false)
    }

    func testMalformedResponseIsE14() {
        XCTAssertThrowsError(try GitHubResponseParser.parseRelease(Data("{}".utf8))) { error in
            XCTAssertEqual((error as? GitHubAPIError)?.code, "E14")
        }
        XCTAssertThrowsError(try GitHubResponseParser.parseRepo(Data("not json".utf8))) { error in
            XCTAssertEqual((error as? GitHubAPIError)?.code, "E14")
        }
    }

    func testAssetCandidatesUseDigestWhenPresent() {
        let release = try! GitHubResponseParser.parseRelease(Data(TestSupport.releaseJSON().utf8))
        let candidates = AssetResolver.resolve(assets: release.assets, target: .x86_64)
        XCTAssertEqual(candidates.count, 2)
        XCTAssertEqual(candidates.first?.digest, "sha256:ad8d7de35fb38e43184776cac6dfee05ca325caa0b6639a06a55e54e4b026620")
    }
}
