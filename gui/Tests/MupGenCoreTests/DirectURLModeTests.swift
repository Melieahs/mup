import XCTest
@testable import MupGenCore

/// 直链（下载链接）模式的 manifest 语义：上游标识、homepage 推断与格式推断。
final class DirectURLModeTests: XCTestCase {
    func testInputModeTitleAndSubtitle() {
        XCTAssertEqual(InputMode.directUrl.title, "下载链接")
        XCTAssertFalse(InputMode.directUrl.subtitle.isEmpty)
        XCTAssertEqual(InputMode.allCases.count, 3)
    }

    func testDirectURLOriginDropsQuery() {
        let origin = ManifestOrigin.directUrl(url: "https://downloads.example.com/apps/Demo-1.2.3.dmg?token=abc&t=123")
        XCTAssertEqual(origin.upstreamSource, "direct-url")
        XCTAssertEqual(origin.upstreamRef, "downloads.example.com/apps/Demo-1.2.3.dmg")
        XCTAssertEqual(origin.sourceRepo, "direct-url")
    }

    func testDirectURLOriginKeepsRawWhenUnparsable() {
        let origin = ManifestOrigin.directUrl(url: "not a url")
        XCTAssertEqual(origin.upstreamRef, "not a url")
    }

    func testDirectURLManifestKeepsFullURLAndDropsHomepage() throws {
        var fields = TestSupport.validFields()
        fields.homepage = ""
        fields.format = .dmg
        fields.url = "https://downloads.example.com/apps/Demo-1.2.3.dmg?token=abc"
        let json = ManifestBuilder.serialize(
            fields: fields,
            origin: .directUrl(url: fields.url),
            syncedAt: TestSupport.date("2026-12-09T00:00:00Z"),
            convertedAt: TestSupport.date("2026-12-09T00:00:00Z")
        )
        let object = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        let upstream = object["upstream"] as! [String: Any]
        XCTAssertEqual(upstream["source"] as? String, "direct-url")
        XCTAssertEqual(upstream["url"] as? String, fields.url, "上游 url 保留完整链接与签名参数")
        XCTAssertEqual(upstream["ref"] as? String, "downloads.example.com/apps/Demo-1.2.3.dmg")
        XCTAssertNil(upstream["commit"])
        XCTAssertNil(object["homepage"], "直链没有可推断的主页，字段留空时省略")

        let artifacts = object["artifacts"] as! [[String: Any]]
        XCTAssertEqual(artifacts[0]["format"] as? String, "dmg")
        XCTAssertEqual(artifacts[0]["url"] as? String, fields.url)
        let provenance = object["provenance"] as! [String: Any]
        XCTAssertEqual(provenance["sourceRepo"] as? String, "direct-url")
    }

    func testDirectURLFormatInference() {
        XCTAssertEqual(ArtifactFormat.fromURL("https://x.test/App.dmg"), .dmg)
        XCTAssertEqual(ArtifactFormat.fromURL("https://x.test/App.zip"), .zip)
        XCTAssertEqual(ArtifactFormat.fromURL("https://x.test/App.tar.gz"), .tar)
        XCTAssertEqual(ArtifactFormat.fromURL("https://x.test/App.iso"), .iso)
        XCTAssertEqual(ArtifactFormat.fromURL("https://x.test/App.pkg"), .pkg)
        XCTAssertNil(ArtifactFormat.fromURL("https://x.test/download"))
    }
}
