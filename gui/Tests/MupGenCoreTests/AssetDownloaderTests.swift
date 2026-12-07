import XCTest
import Darwin
@testable import MupGenCore

/// 最小回环 HTTP 服务：用于验证 302 重定向上限，不引入第三方依赖。
private final class LoopbackServer: @unchecked Sendable {
    let port: UInt16
    private let redirects: Int
    private let delay: TimeInterval
    private let listenFD: Int32
    private let queue = DispatchQueue(label: "mup-gen.loopback", attributes: .concurrent)
    private var stopped = false

    init(redirects: Int, delay: TimeInterval = 0) throws {
        self.redirects = redirects
        self.delay = delay
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw MupGenError(code: "E19", message: "socket failed") }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(0)
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let bound = withUnsafePointer(to: &addr) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddrPointer in
                bind(fd, sockaddrPointer, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0, listen(fd, 8) == 0 else {
            close(fd)
            throw MupGenError(code: "E19", message: "bind/listen failed")
        }

        var actual = sockaddr_in()
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let named = withUnsafeMutablePointer(to: &actual) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddrPointer in
                getsockname(fd, sockaddrPointer, &length)
            }
        }
        guard named == 0 else {
            close(fd)
            throw MupGenError(code: "E19", message: "getsockname failed")
        }
        self.listenFD = fd
        self.port = UInt16(bigEndian: actual.sin_port)
        queue.async { [weak self] in self?.acceptLoop() }
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        close(listenFD)
    }

    deinit { stop() }

    private func acceptLoop() {
        while !stopped {
            var clientAddress = sockaddr()
            var length = socklen_t(MemoryLayout<sockaddr>.size)
            let client = accept(listenFD, &clientAddress, &length)
            if client < 0 { return }
            queue.async { [weak self] in self?.handle(client) }
        }
    }

    private func handle(_ client: Int32) {
        defer { close(client) }
        var buffer = [UInt8](repeating: 0, count: 4096)
        let received = recv(client, &buffer, buffer.count, 0)
        guard received > 0,
              let text = String(bytes: buffer[0..<received], encoding: .utf8),
              let line = text.split(separator: "\r\n").first else { return }
        let parts = line.split(separator: " ")
        guard parts.count >= 2 else { return }
        let path = String(parts[1])
        let number = Int(path.dropFirst()) ?? 0
        if delay > 0 { Thread.sleep(forTimeInterval: delay) }

        var status = "200 OK"
        var headers = ""
        var body = Data("ok".utf8)
        if number < redirects {
            status = "302 Found"
            headers = "Location: http://127.0.0.1:\(port)/\(number + 1)\r\n"
            body = Data()
        }
        var response = "HTTP/1.1 " + status + "\r\n"
        response += headers
        response += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        response.withCString { pointer in
            _ = send(client, pointer, strlen(pointer), 0)
        }
        if !body.isEmpty {
            body.withUnsafeBytes { raw in
                _ = send(client, raw.baseAddress, raw.count, 0)
            }
        }
    }
}

final class AssetDownloaderTests: XCTestCase {
    private func destination() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("mup-gen-download-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent("asset.bin")
    }

    func testFiveRedirectsSucceed() async throws {
        let server = try LoopbackServer(redirects: 5)
        defer { server.stop() }
        let target = try destination()
        defer { try? FileManager.default.removeItem(at: target.deletingLastPathComponent()) }
        let downloader = AssetDownloader(allowedSchemes: ["http"])
        let url = URL(string: "http://127.0.0.1:\(server.port)/0")!
        let result = try await downloader.download(from: url, to: target, expectedSHA256: nil)
        XCTAssertEqual(result, target)
        XCTAssertEqual(try String(contentsOf: target, encoding: .utf8), "ok")
    }

    func testRedirectLimitFinishesWithE19() async throws {
        let server = try LoopbackServer(redirects: 6)
        defer { server.stop() }
        let target = try destination()
        defer { try? FileManager.default.removeItem(at: target.deletingLastPathComponent()) }
        let downloader = AssetDownloader(allowedSchemes: ["http"])
        let url = URL(string: "http://127.0.0.1:\(server.port)/0")!
        let finished = expectation(description: "download finished instead of hanging")
        Task {
            do {
                _ = try await downloader.download(from: url, to: target, expectedSHA256: nil)
                XCTFail("expected redirect limit failure")
            } catch let error as MupGenError {
                XCTAssertEqual(error.code, "E19")
            } catch {
                XCTFail("unexpected error: \(error)")
            }
            finished.fulfill()
        }
        await fulfillment(of: [finished], timeout: 10)
    }
}
