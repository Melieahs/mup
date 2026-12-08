import XCTest
@testable import MupGenCore

/// 真实 GitHub 检查：默认跳过，需要 `MUP_GEN_LIVE=1 swift test --filter LiveDirectImportTests`。
/// 使用 ~/.mup/credentials.json 中的 token；只读，不写入仓库。
final class LiveDirectImportTests: XCTestCase {
    private static let repo = "Melieahs/mup-personal"
    private static let branch = "main"
    private static let rawBase = "https://raw.githubusercontent.com/" + repo + "/" + branch + "/"

    private func fetch(_ path: String) async throws -> Data {
        let url = try XCTUnwrap(URL(string: Self.rawBase + path))
        let (data, response) = try await URLSession.shared.data(from: url)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        XCTAssertEqual(status, 200, "GET " + path)
        return data
    }

    func testLiveEquivalentManifestIsAlreadyPresent() async throws {
        guard ProcessInfo.processInfo.environment["MUP_GEN_LIVE"] == "1" else {
            throw XCTSkip("设置 MUP_GEN_LIVE=1 才运行真实 GitHub 检查")
        }
        let token = try XCTUnwrap(MupCredentials.gitHubToken(), "需要 ~/.mup/credentials.json 的 github.token")
        let indexData = try await fetch("index.json")
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: indexData) as? [String: Any])
        let packages = try XCTUnwrap(root["packages"] as? [[String: Any]])
        let first = try XCTUnwrap(packages.first)
        let id = try XCTUnwrap(first["id"] as? String)
        let manifestPath = try XCTUnwrap(first["manifest"] as? String)
        let manifestText = String(decoding: try await fetch(manifestPath), as: UTF8.self)
        let version = (try? JSONSerialization.jsonObject(with: Data(manifestText.utf8)) as? [String: Any])?["version"] as? String ?? ""
        let name = (try? JSONSerialization.jsonObject(with: Data(manifestText.utf8)) as? [String: Any])?["name"] as? String ?? id

        let plan = DirectImportPlan(
            owner: "Melieahs",
            repo: "mup-personal",
            branch: Self.branch,
            directory: "manifests",
            id: id,
            name: name,
            version: version,
            manifestJSON: manifestText,
            updateIndex: true
        )
        let dryRun = try await DirectImporter(token: token).dryRun(plan)
        XCTAssertEqual(dryRun.state, .equivalent, "远端 manifest 与本地内容一致时应为 equivalent")
        XCTAssertFalse(dryRun.canImport)
        XCTAssertEqual(dryRun.checks.first { $0.id == "token" }?.passed, true)
        XCTAssertEqual(dryRun.checks.first { $0.id == "push" }?.passed, true)
        let fileSummary = dryRun.files.map { $0.action + ":" + $0.path }.joined(separator: ",")
        print("live dry-run: id=" + id + " state=" + dryRun.state.rawValue + " files=" + fileSummary)
    }

    /// 真实写入一次：`MUP_GEN_LIVE_WRITE=1`。写入后由人工清理（测试不删除远端文件）。
    func testLiveWriteSmokePackage() async throws {
        guard ProcessInfo.processInfo.environment["MUP_GEN_LIVE_WRITE"] == "1" else {
            throw XCTSkip("设置 MUP_GEN_LIVE_WRITE=1 才执行真实写入")
        }
        let token = try XCTUnwrap(MupCredentials.gitHubToken(), "需要 ~/.mup/credentials.json 的 github.token")
        let indexData = try await fetch("index.json")
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: indexData) as? [String: Any])
        let packages = try XCTUnwrap(root["packages"] as? [[String: Any]])
        let first = try XCTUnwrap(packages.first)
        let manifestPath = try XCTUnwrap(first["manifest"] as? String)
        let sourceText = String(decoding: try await fetch(manifestPath), as: UTF8.self)
        var manifest = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(sourceText.utf8)) as? [String: Any])
        let id = "mup-gen-smoke"
        manifest["id"] = id
        manifest["name"] = "mup-gen smoke"
        let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
        let json = String(decoding: data, as: UTF8.self) + "\n"

        let plan = DirectImportPlan(
            owner: "Melieahs",
            repo: "mup-personal",
            branch: Self.branch,
            directory: "manifests",
            id: id,
            name: "mup-gen smoke",
            version: manifest["version"] as? String ?? "0.0.0",
            manifestJSON: json,
            updateIndex: true
        )
        let importer = DirectImporter(token: token)
        let dryRun = try await importer.dryRun(plan, allowOverwrite: true)
        XCTAssertTrue(dryRun.canImport, dryRun.checks.map { $0.title + ":" + String($0.passed) }.joined(separator: ","))
        let result = try await importer.run(dryRun)
        print("live write: commit=" + (result.commitURL?.absoluteString ?? "-") + " files=" + result.files.map { $0.action + ":" + $0.path }.joined(separator: ","))
        XCTAssertNotNil(result.commitURL)
    }
}
