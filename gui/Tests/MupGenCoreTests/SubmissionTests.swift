import XCTest
@testable import MupGenCore

private final class StubURLProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (Int, Data))?
    nonisolated(unsafe) private static var records: [(method: String, url: String, body: Data?)] = []
    private static let lock = NSLock()

    static func reset() {
        lock.lock()
        handler = nil
        records = []
        lock.unlock()
    }

    static func clearCaptured() {
        lock.lock()
        records = []
        lock.unlock()
    }

    static func captured() -> [(method: String, url: String, body: Data?)] {
        lock.lock()
        defer { lock.unlock() }
        return records
    }

    private static func record(_ request: URLRequest) {
        let body = bodyData(request)
        lock.lock()
        records.append((request.httpMethod ?? "GET", request.url?.absoluteString ?? "", body))
        lock.unlock()
    }

    private static func bodyData(_ request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = StubURLProtocol.handler else {
            client?.urlProtocol(self, didFailWithError: SubmissionError(code: "E30", message: "no stub handler"))
            return
        }
        StubURLProtocol.record(request)
        do {
            let (status, data) = try handler(request)
            guard let url = request.url,
                  let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil) else {
                client?.urlProtocol(self, didFailWithError: SubmissionError(code: "E30", message: "bad stub response"))
                return
            }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if !data.isEmpty { client?.urlProtocol(self, didLoad: data) }
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

final class SubmissionTests: XCTestCase {
    private func manifest(version: String = "1.2.3", syncedAt: Date = TestSupport.date("2026-12-07T00:00:00Z"), convertedAt: Date = TestSupport.date("2026-12-07T01:00:00Z")) -> String {
        var fields = TestSupport.validFields()
        fields.version = version
        return ManifestBuilder.serialize(
            fields: fields,
            origin: .localApp(name: "Demo.app"),
            syncedAt: syncedAt,
            convertedAt: convertedAt
        )
    }

    private func plan(json: String) -> SubmissionPlan {
        SubmissionPlanner.plan(
            manifestJSON: json,
            id: "demo-app",
            version: "1.2.3",
            sourceRepo: "local-app",
            assetName: "Demo-1.2.3.zip",
            sha256: String(repeating: "a", count: 64)
        )
    }

    private func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    private func data(_ json: String) -> Data { Data(json.utf8) }

    private func handler(contentsStatus: Int, contentsJSON: String? = nil, remoteSHA: String? = nil, branchFree: Bool = true) -> (URLRequest) throws -> (Int, Data) {
        return { request in
            let url = request.url?.absoluteString ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "GET", url.hasSuffix("/user") {
                return (200, self.data("{\"login\":\"tester\"}"))
            }
            if method == "GET", url.contains("/contents/manual/manifests/demo-app.json") {
                if contentsStatus == 200, let json = contentsJSON {
                    let payload: [String: Any] = [
                        "content": Data(json.utf8).base64EncodedString(),
                        "sha": remoteSHA ?? "remote-sha",
                        "encoding": "base64",
                    ]
                    return (200, try JSONSerialization.data(withJSONObject: payload))
                }
                return (contentsStatus, self.data("{}"))
            }
            if method == "GET", url.contains("/git/ref/heads/main") {
                return (200, self.data("{\"object\":{\"sha\":\"main-sha\"}}"))
            }
            if method == "GET", url.contains("/git/ref/heads/manual") {
                return (branchFree ? 404 : 200, self.data("{}"))
            }
            if method == "GET", url.hasSuffix("/repos/Melieahs/mup-packages") {
                let repo = "{\"full_name\":\"Melieahs/mup-packages\",\"html_url\":\"https://github.com/Melieahs/mup-packages\",\"permissions\":{\"push\":true,\"admin\":false}}"
                return (200, self.data(repo))
            }
            if method == "POST", url.hasSuffix("/git/refs") {
                return (201, self.data("{}"))
            }
            if method == "PUT", url.contains("/contents/manual/manifests/demo-app.json") {
                return (200, self.data("{}"))
            }
            if method == "POST", url.hasSuffix("/pulls") {
                return (200, self.data("{\"html_url\":\"https://github.com/Melieahs/mup-packages/pull/7\"}"))
            }
            return (404, self.data("{}"))
        }
    }

    override func setUp() {
        super.setUp()
        StubURLProtocol.reset()
    }

    override func tearDown() {
        StubURLProtocol.reset()
        super.tearDown()
    }

    func testPlanTargetsManualLayout() {
        let json = manifest()
        let plan = plan(json: json)
        XCTAssertEqual(plan.owner, "Melieahs")
        XCTAssertEqual(plan.repo, "mup-packages")
        XCTAssertEqual(plan.baseBranch, "main")
        XCTAssertEqual(plan.branch, "manual/demo-app")
        XCTAssertEqual(plan.path, "manual/manifests/demo-app.json")
        XCTAssertEqual(plan.title, "manual: add demo-app 1.2.3")
        XCTAssertEqual(plan.commitMessage, "manual: add demo-app 1.2.3")
        XCTAssertEqual(Data(base64Encoded: plan.contentBase64), Data(json.utf8))
        XCTAssertTrue(plan.pullRequestBody.contains("demo-app"))
        XCTAssertTrue(plan.pullRequestBody.contains("1.2.3"))
        XCTAssertFalse(plan.pullRequestBody.contains("/Users/"))
        XCTAssertFalse(plan.pullRequestBody.contains("token"))
    }

    func testBranchOverride() {
        let plan = SubmissionPlanner.plan(
            manifestJSON: "{}",
            id: "demo-app",
            version: "1.0",
            sourceRepo: "github:acme/demo",
            assetName: "Demo.dmg",
            sha256: "x",
            branchOverride: "manual/demo-app-202612070000"
        )
        XCTAssertEqual(plan.branch, "manual/demo-app-202612070000")
    }

    func testManifestEquivalenceIgnoresTimestamps() {
        let first = manifest(syncedAt: TestSupport.date("2026-12-07T00:00:00Z"), convertedAt: TestSupport.date("2026-12-07T01:00:00Z"))
        let second = manifest(syncedAt: TestSupport.date("2026-12-08T00:00:00Z"), convertedAt: TestSupport.date("2026-12-08T01:00:00Z"))
        XCTAssertTrue(ManifestEquivalence.equivalent(first, second))
        let changed = manifest(version: "1.2.4", syncedAt: TestSupport.date("2026-12-07T00:00:00Z"), convertedAt: TestSupport.date("2026-12-07T01:00:00Z"))
        XCTAssertFalse(ManifestEquivalence.equivalent(first, changed))
    }

    func testOverwritingPlanIsUpdate() {
        let json = manifest()
        let base = plan(json: json)
        let time = TestSupport.date("2026-12-08T00:00:00Z")
        let update = base.overwriting(oldVersion: "1.2.2", remoteSHA: "remote-sha", timestamp: time)
        XCTAssertTrue(update.isUpdate)
        XCTAssertEqual(update.oldVersion, "1.2.2")
        XCTAssertEqual(update.remoteSHA, "remote-sha")
        XCTAssertEqual(update.title, "manual: update demo-app 1.2.3")
        XCTAssertEqual(update.branch, "manual/demo-app-" + SubmissionPlanner.timestampString(time))
        XCTAssertTrue(update.branch.hasSuffix(SubmissionPlanner.timestampString(time)))
        XCTAssertTrue(update.pullRequestBody.contains("覆盖已有 manifest"))
        XCTAssertTrue(update.pullRequestBody.contains("1.2.2"))
        XCTAssertEqual(update.contentJSON, json)
    }

    func testChecksAndGate() {
        let plan = plan(json: "{}")
        let passed = SubmissionDryRun(plan: plan, checks: [SubmissionCheck(id: "token", title: "token", passed: true, detail: "")], checkedAt: Date())
        XCTAssertTrue(passed.canSubmit)
        let failed = SubmissionDryRun(plan: plan, checks: [SubmissionCheck(id: "token", title: "token", passed: false, detail: "")], checkedAt: Date())
        XCTAssertFalse(failed.canSubmit)
        let equivalent = SubmissionDryRun(plan: plan, checks: [SubmissionCheck(id: "token", title: "token", passed: true, detail: "")], checkedAt: Date(), state: .equivalent)
        XCTAssertFalse(equivalent.canSubmit)
        let conflict = SubmissionDryRun(plan: plan, checks: [SubmissionCheck(id: "token", title: "token", passed: true, detail: "")], checkedAt: Date(), state: .conflict)
        XCTAssertFalse(conflict.canSubmit)
    }

    func testDryRunNewPlan() async throws {
        let plan = plan(json: manifest())
        StubURLProtocol.handler = handler(contentsStatus: 404)
        let submitter = GitHubSubmitter(token: "token", session: makeSession(), baseURL: URL(string: "https://api.github.test")!)
        let dryRun = try await submitter.dryRun(plan)
        XCTAssertEqual(dryRun.state, .new)
        XCTAssertTrue(dryRun.canSubmit)
        XCTAssertEqual(dryRun.plan.branch, "manual/demo-app")
        XCTAssertEqual(StubURLProtocol.captured().filter { $0.method == "GET" }.count, 5)
    }

    func testDryRunEquivalentIsAlreadyPresent() async throws {
        let remote = manifest(syncedAt: TestSupport.date("2026-01-01T00:00:00Z"), convertedAt: TestSupport.date("2026-01-01T01:00:00Z"))
        let plan = plan(json: manifest())
        StubURLProtocol.handler = handler(contentsStatus: 200, contentsJSON: remote, remoteSHA: "remote-sha")
        let submitter = GitHubSubmitter(token: "token", session: makeSession(), baseURL: URL(string: "https://api.github.test")!)
        let dryRun = try await submitter.dryRun(plan)
        XCTAssertEqual(dryRun.state, .equivalent)
        XCTAssertFalse(dryRun.canSubmit)
        let pathCheck = dryRun.checks.first { $0.id == "path" }
        XCTAssertEqual(pathCheck?.passed, true)
        XCTAssertTrue(pathCheck?.detail.contains("等价") == true)
        do {
            _ = try await submitter.submit(dryRun)
            XCTFail("equivalent manifest must not be submitted")
        } catch let error as SubmissionError {
            XCTAssertEqual(error.code, "E36")
        }
    }

    func testDryRunConflictWithoutOverwrite() async throws {
        let remote = manifest(version: "9.9.9")
        let plan = plan(json: manifest())
        StubURLProtocol.handler = handler(contentsStatus: 200, contentsJSON: remote, remoteSHA: "remote-sha")
        let submitter = GitHubSubmitter(token: "token", session: makeSession(), baseURL: URL(string: "https://api.github.test")!)
        let dryRun = try await submitter.dryRun(plan, allowOverwrite: false)
        XCTAssertEqual(dryRun.state, .conflict)
        XCTAssertFalse(dryRun.canSubmit)
        XCTAssertEqual(dryRun.checks.first { $0.id == "path" }?.passed, false)
        do {
            _ = try await submitter.submit(dryRun)
            XCTFail("conflicting manifest must not be submitted")
        } catch let error as SubmissionError {
            XCTAssertEqual(error.code, "E31")
        }
    }

    func testDryRunAllowOverwriteProducesUpdatePlan() async throws {
        let remote = manifest(version: "9.9.9")
        let plan = plan(json: manifest())
        StubURLProtocol.handler = handler(contentsStatus: 200, contentsJSON: remote, remoteSHA: "remote-sha")
        let submitter = GitHubSubmitter(token: "token", session: makeSession(), baseURL: URL(string: "https://api.github.test")!)
        let now = TestSupport.date("2026-12-08T00:00:00Z")
        let dryRun = try await submitter.dryRun(plan, allowOverwrite: true, now: now)
        XCTAssertEqual(dryRun.state, .overwrite)
        XCTAssertTrue(dryRun.canSubmit)
        XCTAssertTrue(dryRun.plan.isUpdate)
        XCTAssertEqual(dryRun.plan.oldVersion, "9.9.9")
        XCTAssertEqual(dryRun.plan.remoteSHA, "remote-sha")
        XCTAssertEqual(dryRun.plan.branch, "manual/demo-app-" + SubmissionPlanner.timestampString(now))
        XCTAssertTrue(dryRun.checks.first { $0.id == "path" }?.detail.contains("将覆盖") == true)
    }

    func testSubmitUpdateSendsRemoteSHA() async throws {
        let remote = manifest(version: "9.9.9")
        let plan = plan(json: manifest())
        StubURLProtocol.handler = handler(contentsStatus: 200, contentsJSON: remote, remoteSHA: "remote-sha-123")
        let submitter = GitHubSubmitter(token: "token", session: makeSession(), baseURL: URL(string: "https://api.github.test")!)
        let now = TestSupport.date("2026-12-08T00:00:00Z")
        let dryRun = try await submitter.dryRun(plan, allowOverwrite: true, now: now)
        StubURLProtocol.clearCaptured()
        StubURLProtocol.handler = handler(contentsStatus: 200, contentsJSON: remote, remoteSHA: "remote-sha-123")
        let url = try await submitter.submit(dryRun)
        XCTAssertEqual(url.absoluteString, "https://github.com/Melieahs/mup-packages/pull/7")
        let put = StubURLProtocol.captured().first { $0.method == "PUT" }
        XCTAssertNotNil(put)
        let body = try JSONSerialization.jsonObject(with: put?.body ?? Data()) as? [String: Any]
        XCTAssertEqual(body?["sha"] as? String, "remote-sha-123")
        XCTAssertEqual(body?["branch"] as? String, dryRun.plan.branch)
        XCTAssertEqual(body?["content"] as? String, dryRun.plan.contentBase64)
        let branch = StubURLProtocol.captured().first { $0.method == "POST" && $0.url.contains("/git/refs") }
        XCTAssertTrue(branch?.url.contains("git/refs") == true)
    }
}

/// 直接导入：一次 commit 写 manifest（+索引），不建分支、不开 PR。
final class DirectImportTests: XCTestCase {
    private func manifest(version: String = "1.2.3", convertedAt: Date = TestSupport.date("2026-12-07T01:00:00Z")) -> String {
        var fields = TestSupport.validFields()
        fields.version = version
        return ManifestBuilder.serialize(
            fields: fields,
            origin: .localApp(name: "Demo.app"),
            syncedAt: TestSupport.date("2026-12-07T00:00:00Z"),
            convertedAt: convertedAt
        )
    }

    private func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    private func importer() -> DirectImporter {
        DirectImporter(token: "token", session: makeSession(), baseURL: URL(string: "https://api.github.test")!)
    }

    private func plan(json: String, directory: String = "manifests", updateIndex: Bool = true, id: String = "demo-app") -> DirectImportPlan {
        DirectImportPlan(
            owner: "Melieahs",
            repo: "mup-personal",
            branch: "main",
            directory: directory,
            id: id,
            name: "Demo",
            version: "1.2.3",
            manifestJSON: json,
            updateIndex: updateIndex
        )
    }

    private func data(_ json: String) -> Data { Data(json.utf8) }

    private func contents(_ json: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "content": Data(json.utf8).base64EncodedString(),
            "sha": "remote-sha",
            "encoding": "base64",
        ])
    }

    private func handler(manifestStatus: Int, remoteManifest: String? = nil, indexStatus: Int = 404, indexJSON: String? = nil) -> (URLRequest) throws -> (Int, Data) {
        return { request in
            let url = request.url?.absoluteString ?? ""
            let method = request.httpMethod ?? "GET"
            if method == "GET", url.hasSuffix("/user") {
                return (200, self.data("{\"login\":\"tester\"}"))
            }
            if method == "GET", url.contains("/contents/manifests/demo-app.json") {
                if manifestStatus == 200, let remoteManifest { return (200, try self.contents(remoteManifest)) }
                return (manifestStatus, self.data("{}"))
            }
            if method == "GET", url.contains("/contents/index.json") {
                if indexStatus == 200, let indexJSON { return (200, try self.contents(indexJSON)) }
                return (indexStatus, self.data("{}"))
            }
            if method == "GET", url.contains("/git/ref/heads/main") {
                return (200, self.data("{\"object\":{\"sha\":\"main-sha\"}}"))
            }
            if method == "GET", url.contains("/git/commits/main-sha") {
                return (200, self.data("{\"tree\":{\"sha\":\"tree-sha\"}}"))
            }
            if method == "GET", url.contains("/repos/Melieahs/") {
                return (200, self.data("{\"full_name\":\"Melieahs/mup-personal\",\"html_url\":\"https://github.com/Melieahs/mup-personal\",\"permissions\":{\"push\":true,\"admin\":false}}"))
            }
            if method == "POST", url.hasSuffix("/git/blobs") {
                return (201, self.data("{\"sha\":\"blob-sha\"}"))
            }
            if method == "POST", url.hasSuffix("/git/trees") {
                return (201, self.data("{\"sha\":\"next-tree\"}"))
            }
            if method == "POST", url.hasSuffix("/git/commits") {
                return (201, self.data("{\"sha\":\"commit-sha\"}"))
            }
            if method == "PATCH", url.contains("/git/refs/heads/main") {
                return (200, self.data("{}"))
            }
            return (404, self.data("{}"))
        }
    }

    override func setUp() {
        super.setUp()
        StubURLProtocol.reset()
    }

    override func tearDown() {
        StubURLProtocol.reset()
        super.tearDown()
    }

    func testIndexPathFollowsManifestDirectory() {
        XCTAssertEqual(DirectImportPlan.indexPath(for: "manifests"), "index.json")
        XCTAssertEqual(DirectImportPlan.indexPath(for: "manifests/"), "index.json")
        XCTAssertEqual(DirectImportPlan.indexPath(for: "sources/demo/manifests"), "sources/demo/index.json")
        XCTAssertEqual(DirectImportPlan.indexPath(for: "other"), "index.json")
    }

    func testPlanNormalizesBranchDirectoryAndPaths() {
        let plan = DirectImportPlan(owner: "  Melieahs ", repo: "mup-personal", branch: " ", directory: "/manifests/", id: "demo-app", name: "Demo", version: "1.2.3", manifestJSON: "{}")
        XCTAssertEqual(plan.owner, "Melieahs")
        XCTAssertEqual(plan.branch, "main")
        XCTAssertEqual(plan.directory, "manifests")
        XCTAssertEqual(plan.manifestPath, "manifests/demo-app.json")
        XCTAssertEqual(plan.indexPath, "index.json")
    }

    func testDryRunNewManifestAndNewIndex() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 404, indexStatus: 404)
        let dryRun = try await importer().dryRun(plan(json: manifest()))
        XCTAssertEqual(dryRun.state, .new)
        XCTAssertTrue(dryRun.canImport)
        XCTAssertTrue(dryRun.checks.allSatisfy(\.passed))
        XCTAssertEqual(dryRun.files.map(\.path), ["manifests/demo-app.json", "index.json"])
        XCTAssertEqual(dryRun.files.map(\.action), ["create", "create"])
        let index = try XCTUnwrap(dryRun.indexJSON)
        let root = try JSONSerialization.jsonObject(with: Data(index.utf8)) as? [String: Any]
        XCTAssertEqual(root?["schemaVersion"] as? Int, 1)
        let packages = root?["packages"] as? [[String: Any]]
        XCTAssertEqual(packages?.count, 1)
        XCTAssertEqual(packages?.first?["id"] as? String, "demo-app")
        XCTAssertEqual(packages?.first?["manifest"] as? String, "manifests/demo-app.json")
    }

    func testDryRunEquivalentManifestNeedsNoImport() async throws {
        StubURLProtocol.handler = handler(
            manifestStatus: 200,
            remoteManifest: manifest(convertedAt: TestSupport.date("2026-12-01T00:00:00Z")),
            indexStatus: 200,
            indexJSON: index(with: [["id": "demo-app", "name": "Demo", "version": "1.2.3", "manifest": "manifests/demo-app.json"]])
        )
        let dryRun = try await importer().dryRun(plan(json: manifest()))
        XCTAssertEqual(dryRun.state, .equivalent)
        XCTAssertFalse(dryRun.canImport)
        XCTAssertEqual(dryRun.files.first { $0.path == "manifests/demo-app.json" }?.action, "unchanged")
    }

    func testDryRunConflictBlocksUntilOverwrite() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 200, remoteManifest: manifest(version: "9.9.9"))
        let importer = self.importer()
        let conflict = try await importer.dryRun(plan(json: manifest()))
        XCTAssertEqual(conflict.state, .conflict)
        XCTAssertFalse(conflict.canImport)

        let overwrite = try await importer.dryRun(plan(json: manifest()), allowOverwrite: true)
        XCTAssertEqual(overwrite.state, .overwrite)
        XCTAssertTrue(overwrite.canImport)
    }

    func testDryRunMergeKeepsExistingIndexEntries() async throws {
        StubURLProtocol.handler = handler(
            manifestStatus: 404,
            indexStatus: 200,
            indexJSON: index(with: [["id": "other-app", "name": "Other", "version": "2.0.0", "manifest": "manifests/other-app.json"]])
        )
        let dryRun = try await importer().dryRun(plan(json: manifest()))
        let index = try XCTUnwrap(dryRun.indexJSON)
        let root = try JSONSerialization.jsonObject(with: Data(index.utf8)) as? [String: Any]
        let packages = root?["packages"] as? [[String: Any]]
        XCTAssertEqual(packages?.compactMap { $0["id"] as? String }, ["demo-app", "other-app"])
        XCTAssertEqual(dryRun.files.first { $0.path == "index.json" }?.action, "update")
    }

    func testRunCommitsManifestAndIndexInOneCommit() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 404, indexStatus: 404)
        let importer = self.importer()
        let dryRun = try await importer.dryRun(plan(json: manifest()))
        StubURLProtocol.clearCaptured()
        let result = try await importer.run(dryRun)
        XCTAssertEqual(result.alreadyPresent, false)
        XCTAssertEqual(result.commitURL?.absoluteString, "https://github.com/Melieahs/mup-personal/commit/commit-sha")

        let captures = StubURLProtocol.captured()
        XCTAssertEqual(captures.filter { $0.method == "POST" && $0.url.hasSuffix("/git/blobs") }.count, 2)
        let tree = try XCTUnwrap(captures.first { $0.method == "POST" && $0.url.hasSuffix("/git/trees") })
        let treeBody = try JSONSerialization.jsonObject(with: tree.body ?? Data()) as? [String: Any]
        XCTAssertEqual(treeBody?["base_tree"] as? String, "tree-sha")
        let entries = treeBody?["tree"] as? [[String: Any]]
        XCTAssertEqual(entries?.compactMap { $0["path"] as? String }, ["manifests/demo-app.json", "index.json"])
        let commit = try XCTUnwrap(captures.first { $0.method == "POST" && $0.url.hasSuffix("/git/commits") })
        let commitBody = try JSONSerialization.jsonObject(with: commit.body ?? Data()) as? [String: Any]
        XCTAssertEqual(commitBody?["message"] as? String, "mup-gen: add demo-app 1.2.3")
        XCTAssertEqual(commitBody?["tree"] as? String, "next-tree")
        XCTAssertEqual(commitBody?["parents"] as? [String], ["main-sha"])
        let patch = try XCTUnwrap(captures.first { $0.method == "PATCH" && $0.url.contains("/git/refs/heads/main") })
        let patchBody = try JSONSerialization.jsonObject(with: patch.body ?? Data()) as? [String: Any]
        XCTAssertEqual(patchBody?["sha"] as? String, "commit-sha")
        XCTAssertEqual(patchBody?["force"] as? Bool, false)
    }

    func testRunWithoutIndexSkipsIndexFile() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 404)
        let importer = self.importer()
        let dryRun = try await importer.dryRun(plan(json: manifest(), updateIndex: false))
        XCTAssertEqual(dryRun.indexJSON, nil)
        StubURLProtocol.clearCaptured()
        _ = try await importer.run(dryRun)
        let captures = StubURLProtocol.captured()
        XCTAssertEqual(captures.filter { $0.method == "POST" && $0.url.hasSuffix("/git/blobs") }.count, 1)
        let tree = try XCTUnwrap(captures.first { $0.method == "POST" && $0.url.hasSuffix("/git/trees") })
        let treeBody = try JSONSerialization.jsonObject(with: tree.body ?? Data()) as? [String: Any]
        XCTAssertEqual((treeBody?["tree"] as? [[String: Any]])?.count, 1)
    }

    func testRunOnConflictThrowsE31() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 200, remoteManifest: manifest(version: "9.9.9"))
        let importer = self.importer()
        let dryRun = try await importer.dryRun(plan(json: manifest()))
        do {
            _ = try await importer.run(dryRun)
            XCTFail("应抛 E31")
        } catch let error as DirectImportError {
            XCTAssertEqual(error.code, "E31")
        }
    }

    func testRunOnEquivalentReturnsAlreadyPresent() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 200, remoteManifest: manifest(), indexStatus: 200, indexJSON: index(with: []))
        let importer = self.importer()
        let dryRun = try await importer.dryRun(plan(json: manifest()))
        StubURLProtocol.clearCaptured()
        let result = try await importer.run(dryRun)
        XCTAssertEqual(result.alreadyPresent, true)
        XCTAssertNil(result.commitURL)
        XCTAssertTrue(StubURLProtocol.captured().isEmpty)
    }

    func testRunBlocksWhenChecksFail() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 404)
        let importer = self.importer()
        let dryRun = try await importer.dryRun(plan(json: manifest()))
        var failed = dryRun.checks
        failed[0] = SubmissionCheck(id: "token", title: "token 有效", passed: false, detail: "无效")
        let blocked = DirectImportDryRun(plan: dryRun.plan, checks: failed, state: .new, files: dryRun.files, indexJSON: dryRun.indexJSON)
        do {
            _ = try await importer.run(blocked)
            XCTFail("应抛 E30")
        } catch let error as DirectImportError {
            XCTAssertEqual(error.code, "E30")
        }
    }

    // MARK: - 源包管理（列表 / 删除）

    func testListPackagesFiltersJSONFiles() async throws {
        let files: [[String: Any]] = [
            ["name": "demo-app.json", "path": "manifests/demo-app.json", "sha": "sha1", "size": 100, "type": "file"],
            ["name": "readme.txt", "path": "manifests/readme.txt", "sha": "sha2", "size": 10, "type": "file"],
            ["name": "nested", "path": "manifests/nested", "sha": "sha3", "size": 0, "type": "dir"],
        ]
        let payload = try JSONSerialization.data(withJSONObject: files)
        StubURLProtocol.handler = { request in
            let url = request.url?.absoluteString ?? ""
            if url.contains("/contents/manifests?ref=main") {
                return (200, payload)
            }
            return (404, Data("{}".utf8))
        }
        let packages = try await importer().listPackages(owner: "Melieahs", repo: "mup-personal")
        XCTAssertEqual(packages.map(\.id), ["demo-app"])
        XCTAssertEqual(packages.first?.path, "manifests/demo-app.json")
        XCTAssertEqual(packages.first?.sha, "sha1")
    }

    func testListPackagesReturnsEmptyWhenDirectoryMissing() async throws {
        StubURLProtocol.handler = { _ in (404, Data("{}".utf8)) }
        let packages = try await importer().listPackages(owner: "Melieahs", repo: "mup-personal")
        XCTAssertTrue(packages.isEmpty)
    }

    func testDeleteDryRunRemovesIndexEntry() async throws {
        StubURLProtocol.handler = handler(
            manifestStatus: 200,
            remoteManifest: manifest(),
            indexStatus: 200,
            indexJSON: index(with: [
                ["id": "demo-app", "name": "Demo", "version": "1.2.3", "manifest": "manifests/demo-app.json"],
                ["id": "other-app", "name": "Other", "version": "2.0.0", "manifest": "manifests/other-app.json"],
            ])
        )
        let plan = SourceDeletePlan(owner: "Melieahs", repo: "mup-personal", branch: "main", directory: "manifests", id: "demo-app")
        let dryRun = try await importer().deleteDryRun(plan)
        XCTAssertTrue(dryRun.canDelete)
        XCTAssertEqual(dryRun.manifestSHA, "remote-sha")
        XCTAssertEqual(dryRun.indexPath, "index.json")
        let json = try XCTUnwrap(dryRun.indexJSON)
        let root = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
        XCTAssertEqual((root?["packages"] as? [[String: Any]])?.compactMap { $0["id"] as? String }, ["other-app"])
        XCTAssertEqual(dryRun.files.map(\.path), ["manifests/demo-app.json", "index.json"])
    }

    func testDeleteDryRunWithoutIndexEntrySkipsIndex() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 200, remoteManifest: manifest(), indexStatus: 404)
        let plan = SourceDeletePlan(owner: "Melieahs", repo: "mup-personal", branch: "main", directory: "manifests", id: "demo-app")
        let dryRun = try await importer().deleteDryRun(plan)
        XCTAssertNil(dryRun.indexPath)
        XCTAssertNil(dryRun.indexJSON)
        XCTAssertEqual(dryRun.files.map(\.path), ["manifests/demo-app.json"])
    }

    func testDeleteDryRunMissingPackageThrowsE34() async throws {
        StubURLProtocol.handler = handler(manifestStatus: 404)
        let plan = SourceDeletePlan(owner: "Melieahs", repo: "mup-personal", branch: "main", directory: "manifests", id: "demo-app")
        do {
            _ = try await importer().deleteDryRun(plan)
            XCTFail("应抛 E34")
        } catch let error as DirectImportError {
            XCTAssertEqual(error.code, "E34")
        }
    }

    func testDeleteCommitsRemovalWithNullTreeEntry() async throws {
        StubURLProtocol.handler = handler(
            manifestStatus: 200,
            remoteManifest: manifest(),
            indexStatus: 200,
            indexJSON: index(with: [
                ["id": "demo-app", "name": "Demo", "version": "1.2.3", "manifest": "manifests/demo-app.json"],
            ])
        )
        let importer = self.importer()
        let plan = SourceDeletePlan(owner: "Melieahs", repo: "mup-personal", branch: "main", directory: "manifests", id: "demo-app")
        let dryRun = try await importer.deleteDryRun(plan)
        StubURLProtocol.clearCaptured()
        let result = try await importer.delete(dryRun)
        XCTAssertEqual(result.commitURL?.absoluteString, "https://github.com/Melieahs/mup-personal/commit/commit-sha")
        XCTAssertEqual(result.removedPaths, ["manifests/demo-app.json", "index.json"])

        let captures = StubURLProtocol.captured()
        let tree = try XCTUnwrap(captures.first { $0.method == "POST" && $0.url.hasSuffix("/git/trees") })
        let treeBody = try JSONSerialization.jsonObject(with: tree.body ?? Data()) as? [String: Any]
        let entries = treeBody?["tree"] as? [[String: Any]]
        XCTAssertEqual(entries?.compactMap { $0["path"] as? String }, ["manifests/demo-app.json", "index.json"])
        XCTAssertTrue(entries?.first?["sha"] is NSNull)

        let commit = try XCTUnwrap(captures.first { $0.method == "POST" && $0.url.hasSuffix("/git/commits") })
        let commitBody = try JSONSerialization.jsonObject(with: commit.body ?? Data()) as? [String: Any]
        XCTAssertEqual(commitBody?["message"] as? String, "mup-gen: remove demo-app")

        let patch = try XCTUnwrap(captures.first { $0.method == "PATCH" && $0.url.contains("/git/refs/heads/main") })
        let patchBody = try JSONSerialization.jsonObject(with: patch.body ?? Data()) as? [String: Any]
        XCTAssertEqual(patchBody?["sha"] as? String, "commit-sha")
    }

    private func index(with packages: [[String: Any]]) -> String {
        let root: [String: Any] = ["schemaVersion": 1, "packages": packages]
        let data = try! JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys])
        return String(data: data, encoding: .utf8)!
    }
}
