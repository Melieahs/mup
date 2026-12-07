import XCTest
@testable import MupGenCore

final class Sha256Tests: XCTestCase {
    func testKnownDigest() {
        XCTAssertEqual(Sha256.hash(data: Data("abc".utf8)), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertEqual(Sha256.hash(data: Data()), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    }

    func testFileDigestMatchesDataDigest() throws {
        let directory = try TestSupport.tempDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("payload.bin")
        let bytes = Data((0..<5000).map { UInt8($0 % 251) })
        try bytes.write(to: file)
        XCTAssertEqual(try Sha256.hash(fileURL: file), Sha256.hash(data: bytes))
    }

    func testValidationRule() {
        XCTAssertTrue(Sha256.isValid(String(repeating: "a", count: 64)))
        XCTAssertFalse(Sha256.isValid(String(repeating: "A", count: 64)))
        XCTAssertFalse(Sha256.isValid(String(repeating: "a", count: 63)))
        XCTAssertFalse(Sha256.isValid(""))
    }

    func testReleaseAssetDigestNormalization() {
        let asset = ReleaseAsset(id: 1, name: "A.dmg", size: 1, downloadURL: URL(string: "https://example.com/A.dmg")!, digest: "sha256:" + String(repeating: "c", count: 64))
        XCTAssertEqual(asset.sha256FromDigest, String(repeating: "c", count: 64))
        let unknown = ReleaseAsset(id: 2, name: "B.dmg", size: 1, downloadURL: URL(string: "https://example.com/B.dmg")!, digest: nil)
        XCTAssertNil(unknown.sha256FromDigest)
    }
}
