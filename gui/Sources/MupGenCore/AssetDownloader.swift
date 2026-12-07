import Foundation

/// 下载 Release 资产。只允许 https；超过上限、SHA 不符或取消都会保留临时文件供重试。
public final class AssetDownloader: NSObject, URLSessionDownloadDelegate, URLSessionTaskDelegate, @unchecked Sendable {
    public typealias ProgressHandler = @Sendable (Double) -> Void

    private let lock = NSLock()
    private let allowedSchemes: Set<String>
    private var continuation: CheckedContinuation<URL, Error>?
    private var session: URLSession?
    private var destination: URL?
    private var expectedSHA256: String?
    private var maxBytes: Int64 = 500 * 1024 * 1024
    private var progressHandler: ProgressHandler?
    private var redirects = 0
    private var finished = false
    private var cancelled = false

    public override init() {
        self.allowedSchemes = ["https"]
        super.init()
    }

    /// 仅用于本地回环测试；生产路径使用 public init（只允许 https）。
    init(allowedSchemes: [String]) {
        self.allowedSchemes = Set(allowedSchemes.map { $0.lowercased() })
        super.init()
    }

    public func download(
        from url: URL,
        to destination: URL,
        expectedSHA256: String?,
        maxBytes: Int64 = 500 * 1024 * 1024,
        progress: ProgressHandler? = nil
    ) async throws -> URL {
        guard let scheme = url.scheme?.lowercased(), allowedSchemes.contains(scheme) else {
            throw MupGenError(code: "E3", message: "只允许 https 资产链接", detail: url.absoluteString)
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 600
        configuration.timeoutIntervalForResource = 600
        configuration.httpMaximumConnectionsPerHost = 1
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData

        lock.lock()
        self.destination = destination
        self.expectedSHA256 = expectedSHA256?.lowercased()
        self.maxBytes = maxBytes
        self.progressHandler = progress
        self.redirects = 0
        self.finished = false
        self.cancelled = false
        lock.unlock()

        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        lock.lock()
        self.session = session
        lock.unlock()

        return try await withCheckedThrowingContinuation { continuation in
            lock.lock()
            self.continuation = continuation
            lock.unlock()
            var request = URLRequest(url: url)
            request.httpMethod = "GET"
            request.timeoutInterval = 600
            request.setValue("mup-gen-app/" + MupGenVersion.current, forHTTPHeaderField: "User-Agent")
            let task = session.downloadTask(with: request)
            task.resume()
        }
    }

    public func cancel() {
        lock.lock()
        cancelled = true
        let session = self.session
        lock.unlock()
        session?.invalidateAndCancel()
        finish(.failure(MupGenError(code: "E19", message: "下载已取消")))
    }

    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        lock.lock()
        redirects += 1
        let count = redirects
        lock.unlock()
        if count > 5 {
            finish(.failure(MupGenError(code: "E19", message: "重定向次数过多", detail: "最多允许 5 次重定向", hint: "请直接使用最终下载链接")))
            completionHandler(nil)
            task.cancel()
            return
        }
        if let scheme = request.url?.scheme?.lowercased(), !allowedSchemes.contains(scheme) {
            finish(.failure(MupGenError(code: "E19", message: "重定向到了不支持的链接", detail: request.url?.absoluteString ?? "")))
            completionHandler(nil)
            task.cancel()
            return
        }
        completionHandler(request)
    }

    public func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        if totalBytesExpectedToWrite > 0, totalBytesExpectedToWrite > maxBytes {
            downloadTask.cancel()
            finish(.failure(MupGenError(code: "E20", message: "资产超过大小上限", detail: ByteCountFormatter.string(fromByteCount: maxBytes, countStyle: .file))))
            return
        }
        if totalBytesWritten > maxBytes {
            downloadTask.cancel()
            finish(.failure(MupGenError(code: "E20", message: "资产超过大小上限", detail: ByteCountFormatter.string(fromByteCount: maxBytes, countStyle: .file))))
            return
        }
        if totalBytesExpectedToWrite > 0 {
            progressHandler?(min(1, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
        }
    }

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        lock.lock()
        let destination = self.destination
        let expected = self.expectedSHA256
        lock.unlock()
        guard let destination else {
            finish(.failure(MupGenError(code: "E19", message: "下载目标丢失")))
            return
        }
        do {
            try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            if FileManager.default.fileExists(atPath: destination.path) {
                try FileManager.default.removeItem(at: destination)
            }
            try FileManager.default.moveItem(at: location, to: destination)
            if let expected {
                let actual = try Sha256.hash(fileURL: destination)
                guard actual == expected else {
                    throw MupGenError.digestMismatch(expected: expected, actual: actual)
                }
            }
            progressHandler?(1)
            finish(.success(destination))
        } catch {
            finish(.failure(error))
        }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let wasCancelled = cancelled
        lock.unlock()
        guard let error else {
            finish(.failure(MupGenError(code: "E19", message: "下载结束但未收到文件", hint: "可重试；失败临时文件保留")))
            return
        }
        if wasCancelled {
            finish(.failure(MupGenError(code: "E19", message: "下载已取消", detail: error.localizedDescription)))
            return
        }
        if (error as NSError).code == NSURLErrorCancelled {
            finish(.failure(MupGenError(code: "E19", message: "下载已取消", detail: "任务被取消")))
            return
        }
        finish(.failure(MupGenError(code: "E19", message: "下载中断", detail: error.localizedDescription, hint: "可重试；失败临时文件保留")))
    }

    private func finish(_ result: Result<URL, Error>) {
        lock.lock()
        if finished {
            lock.unlock()
            return
        }
        finished = true
        let continuation = self.continuation
        self.continuation = nil
        let session = self.session
        self.session = nil
        lock.unlock()
        session?.finishTasksAndInvalidate()
        switch result {
        case .success(let url): continuation?.resume(returning: url)
        case .failure(let error): continuation?.resume(throwing: error)
        }
    }
}
