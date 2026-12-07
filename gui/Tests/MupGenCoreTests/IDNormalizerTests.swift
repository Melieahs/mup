import XCTest
@testable import MupGenCore

final class IDNormalizerTests: XCTestCase {
    func testBasicNormalization() {
        XCTAssertEqual(IDNormalizer.normalize("Demo App"), "demo-app")
        XCTAssertEqual(IDNormalizer.normalize("My_App+Plus"), "my_app-plus")
        XCTAssertEqual(IDNormalizer.normalize("  Hello.app  "), "hello.app")
        XCTAssertEqual(IDNormalizer.normalize(".hidden"), "hidden")
        XCTAssertEqual(IDNormalizer.normalize("---"), "")
        XCTAssertEqual(IDNormalizer.normalize("微信"), "")
    }

    func testLeadingSymbolGetsPrefix() {
        XCTAssertEqual(IDNormalizer.normalize("_private"), "p-_private")
        XCTAssertEqual(IDNormalizer.normalize("+plus"), "plus")
    }

    func testIdIsTruncatedWithHash() {
        let base = String(repeating: "a", count: 80)
        let id = IDNormalizer.normalize(base)
        XCTAssertEqual(id.count, 64)
        XCTAssertTrue(id.hasPrefix(String(repeating: "a", count: 55) + "-"))
        XCTAssertTrue(IDNormalizer.isValid(id))
    }

    func testGithubAndAppIds() {
        XCTAssertEqual(IDNormalizer.githubId(owner: "Acme", repo: "Terminal"), "acme-terminal")
        XCTAssertEqual(IDNormalizer.appId(appURL: URL(fileURLWithPath: "/Applications/Firefox.app")), "firefox")
        XCTAssertEqual(IDNormalizer.appId(appURL: URL(fileURLWithPath: "/tmp/A B.app")), "a-b")
    }

    func testValidity() {
        XCTAssertTrue(IDNormalizer.isValid("a"))
        XCTAssertTrue(IDNormalizer.isValid("a.b_c-d"))
        XCTAssertFalse(IDNormalizer.isValid(".abc"))
        XCTAssertFalse(IDNormalizer.isValid("Abc"))
        XCTAssertFalse(IDNormalizer.isValid(""))
    }
}
