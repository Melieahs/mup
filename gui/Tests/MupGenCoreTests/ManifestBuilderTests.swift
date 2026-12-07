import XCTest
@testable import MupGenCore

final class ManifestBuilderTests: XCTestCase {
    func testFixedKeyOrderAndContent() throws {
        var fields = TestSupport.validFields()
        fields.description = "一个用于演示的应用"
        let json = ManifestBuilder.serialize(
            fields: fields,
            origin: .github(repo: "acme/terminal", tag: "v1.2.3", commit: "0123456789abcdef0123456789abcdef01234567"),
            syncedAt: TestSupport.date("2026-12-07T00:00:00Z"),
            convertedAt: TestSupport.date("2026-12-07T01:02:03Z")
        )
        XCTAssertTrue(json.hasSuffix("}\n"))
        XCTAssertEqual(json.filter { $0 == "\n" }.count > 0, true)
        XCTAssertTrue(json.contains("一个用于演示的应用"), "非 ASCII 不应被转义")
        XCTAssertFalse(json.contains("\\u"))

        let order = ["schemaVersion", "id", "name", "version", "description", "homepage", "license", "vendor",
                     "upstream", "os", "artifacts", "update", "uninstall", "provenance"]
        var last = json.startIndex
        for key in order {
            guard let range = json.range(of: "\"" + key + "\":", range: last..<json.endIndex) else {
                XCTFail("missing or out of order key: " + key)
                return
            }
            last = range.upperBound
        }

        let object = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        XCTAssertEqual(object["schemaVersion"] as? Int, 1)
        XCTAssertEqual(object["id"] as? String, "demo-app")
        XCTAssertEqual(object["vendor"] as? String, "com")
        let upstream = object["upstream"] as! [String: Any]
        XCTAssertEqual(upstream["source"] as? String, "github")
        XCTAssertEqual(upstream["commit"] as? String, "0123456789abcdef0123456789abcdef01234567")
        XCTAssertEqual(upstream["syncedAt"] as? String, "2026-12-07T00:00:00.000Z")
        let artifacts = object["artifacts"] as! [[String: Any]]
        XCTAssertEqual(artifacts[0]["type"] as? String, "app")
        XCTAssertEqual(artifacts[0]["format"] as? String, "zip")
        XCTAssertEqual((artifacts[0]["install"] as! [String: Any])["dir"] as? String, "~/Applications")
        XCTAssertEqual((object["uninstall"] as! [String: Any])["bundleIds"] as? [String], ["com.example.demo"])
        XCTAssertEqual((object["provenance"] as! [String: Any])["sourceRepo"] as? String, "github:acme/terminal")
        XCTAssertNil(object["notes"])
    }

    func testEmptyOptionalKeysAreOmitted() throws {
        var fields = TestSupport.validFields()
        fields.description = ""
        fields.homepage = ""
        fields.license = ""
        fields.vendor = ""
        fields.minOS = ""
        fields.sha256 = ""
        fields.size = nil
        let json = ManifestBuilder.serialize(
            fields: fields,
            origin: .localApp(name: "Demo.app"),
            syncedAt: TestSupport.date("2026-12-07T00:00:00Z"),
            convertedAt: TestSupport.date("2026-12-07T00:00:00Z")
        )
        let object = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        XCTAssertNil(object["description"])
        XCTAssertNil(object["homepage"])
        XCTAssertNil(object["license"])
        XCTAssertEqual(object["vendor"] as? String, "com")
        let upstream = object["upstream"] as! [String: Any]
        XCTAssertEqual(upstream["source"] as? String, "local-app")
        XCTAssertEqual(upstream["ref"] as? String, "Demo.app")
        XCTAssertEqual(upstream["url"] as? String, "https://example.com/Demo-1.2.3.zip")
        let os = object["os"] as! [String: Any]
        XCTAssertNil(os["min"])
        XCTAssertEqual((object["artifacts"] as! [[String: Any]])[0]["url"] as? String, "https://example.com/Demo-1.2.3.zip")
        XCTAssertTrue((object["notes"] as? String)?.contains("sha256") == true)
        XCTAssertEqual((object["update"] as! [String: Any])["strategy"] as? String, "managed")
    }

    func testUncheckedNoteAndLocalArchive() throws {
        var fields = TestSupport.validFields()
        fields.format = .tar
        fields.arch = "arm64"
        let json = ManifestBuilder.serialize(
            fields: fields,
            origin: .localApp(name: "Demo.app"),
            syncedAt: TestSupport.date("2026-12-07T00:00:00Z"),
            convertedAt: TestSupport.date("2026-12-07T00:00:00Z"),
            unchecked: true
        )
        let object = try JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        XCTAssertTrue((object["notes"] as? String)?.contains("未经资产检查") == true)
        XCTAssertEqual((object["os"] as! [String: Any])["arch"] as? [String], ["arm64"])
        XCTAssertEqual((object["artifacts"] as! [[String: Any]])[0]["format"] as? String, "tar")
        XCTAssertEqual((object["update"] as! [String: Any])["strategy"] as? String, "managed")
    }

    func testDescriptionIsTruncatedTo200() {
        var fields = TestSupport.validFields()
        fields.description = String(repeating: "x", count: 620)
        let json = ManifestBuilder.serialize(fields: fields, origin: .localApp(name: "Demo.app"))
        let object = try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        XCTAssertEqual((object["description"] as? String)?.count, 200)
    }

    func testDescriptionAt201IsTruncated() {
        var fields = TestSupport.validFields()
        fields.description = String(repeating: "y", count: 201)
        let json = ManifestBuilder.serialize(fields: fields, origin: .localApp(name: "Demo.app"))
        let object = try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        let description = object["description"] as? String
        XCTAssertEqual(description?.count, 200)
        XCTAssertFalse(description?.hasSuffix("y") == true && description?.count == 201)
    }

    func testDescriptionAt200IsKept() {
        var fields = TestSupport.validFields()
        fields.description = String(repeating: "z", count: 200)
        let json = ManifestBuilder.serialize(fields: fields, origin: .localApp(name: "Demo.app"))
        let object = try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
        XCTAssertEqual((object["description"] as? String)?.count, 200)
    }
}
