import XCTest
@testable import MupGenCore

final class GitHubInputParserTests: XCTestCase {
    func testShorthand() throws {
        let input = try GitHubInputParser.parse("acme/terminal")
        XCTAssertEqual(input.owner, "acme")
        XCTAssertEqual(input.repo, "terminal")
        XCTAssertNil(input.tag)
    }

    func testRepositoryURLAndGitSuffix() throws {
        let input = try GitHubInputParser.parse("https://github.com/acme/terminal.git?tab=readme#top")
        XCTAssertEqual(input.repository, "acme/terminal")
    }

    func testLatestAndTagURLs() throws {
        XCTAssertNil(try GitHubInputParser.parse("https://github.com/acme/terminal/releases/latest").tag)
        XCTAssertEqual(try GitHubInputParser.parse("https://github.com/acme/terminal/releases/tag/v1.2.3").tag, "v1.2.3")
        XCTAssertEqual(try GitHubInputParser.parse("https://github.com/acme/terminal/releases/tags/v1.2.3").tag, "v1.2.3")
        XCTAssertEqual(try GitHubInputParser.parse("https://github.com/acme/terminal/releases").tag, nil)
    }

    func testAssetURL() throws {
        let input = try GitHubInputParser.parse("https://github.com/acme/terminal/releases/download/v1.2.3/Terminal-1.2.3.dmg?download=1")
        XCTAssertEqual(input.tag, "v1.2.3")
        XCTAssertEqual(input.assetName, "Terminal-1.2.3.dmg")
    }

    func testNonGithubAndMalformed() {
        XCTAssertThrowsError(try GitHubInputParser.parse("https://gitlab.com/acme/terminal"))
        XCTAssertThrowsError(try GitHubInputParser.parse("https://github.com/acme"))
        XCTAssertThrowsError(try GitHubInputParser.parse("https://github.com/acme/terminal/tree/main"))
        XCTAssertThrowsError(try GitHubInputParser.parse(""))
        XCTAssertThrowsError(try GitHubInputParser.parse("ftp://github.com/a/b"))
    }

    func testErrorListsAttemptedForms() {
        do {
            _ = try GitHubInputParser.parse("not a repo")
            XCTFail("expected error")
        } catch let error as GitHubInputError {
            XCTAssertTrue(error.errorDescription?.contains("owner/repo") == true)
        } catch {
            XCTFail("unexpected error")
        }
    }
}
