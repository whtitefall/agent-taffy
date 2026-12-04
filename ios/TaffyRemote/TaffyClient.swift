import Foundation

enum ClientError: LocalizedError {
    case unauthorized
    case server(String)

    var errorDescription: String? {
        switch self {
        case .unauthorized: return "配对码不对，请在电脑上重新扫码"
        case .server(let m): return m
        }
    }
}

/// 和电脑端 src/remote/server.ts 对接的 HTTP 客户端
struct TaffyClient {
    let pairing: Pairing

    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        // 电脑端每 15 秒发一个空行保活；这里是两次收到数据之间的最长间隔
        c.timeoutIntervalForRequest = 90
        c.timeoutIntervalForResource = 60 * 60
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    private func request(_ path: String, method: String = "GET", json: [String: Any]? = nil) throws -> URLRequest {
        var req = URLRequest(url: pairing.baseURL.appending(path: path))
        req.httpMethod = method
        req.setValue("Bearer \(pairing.token)", forHTTPHeaderField: "Authorization")
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        return req
    }

    private func check(_ resp: URLResponse, body: Data?) throws {
        guard let http = resp as? HTTPURLResponse else { return }
        if http.statusCode == 401 { throw ClientError.unauthorized }
        guard (200..<300).contains(http.statusCode) else {
            if let body,
               let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
               let msg = obj["error"] as? String {
                throw ClientError.server(msg)
            }
            throw ClientError.server("电脑端返回 HTTP \(http.statusCode)")
        }
    }

    private func send(_ req: URLRequest) async throws -> (Data, HTTPURLResponse?) {
        let (data, resp) = try await Self.session.data(for: req)
        try check(resp, body: data)
        return (data, resp as? HTTPURLResponse)
    }

    func info() async throws -> RemoteInfo {
        let (data, _) = try await send(try request("api/info"))
        return try JSONDecoder().decode(RemoteInfo.self, from: data)
    }

    func petSheet() async throws -> Data {
        try await send(try request("api/pet/sheet")).0
    }

    func cancel() async throws {
        _ = try await send(try request("api/cancel", method: "POST", json: [:]))
    }

    func newConversation() async throws {
        _ = try await send(try request("api/new", method: "POST", json: [:]))
    }

    func answerPermission(id: String, allow: Bool) async throws {
        _ = try await send(try request("api/permission", method: "POST", json: ["id": id, "allow": allow]))
    }

    /// 用电脑上配置的语音朗读；返回 nil 表示电脑端不朗读
    func tts(_ text: String) async throws -> Data? {
        let (data, resp) = try await send(try request("api/tts", method: "POST", json: ["text": text]))
        return resp?.statusCode == 204 || data.isEmpty ? nil : data
    }

    /// 发一句话，逐个返回电脑端推来的事件，直到 done 或 error
    func chat(_ text: String) -> AsyncThrowingStream<RemoteEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let req = try request("api/chat", method: "POST", json: ["text": text])
                    let (bytes, resp) = try await Self.session.bytes(for: req)
                    if let http = resp as? HTTPURLResponse, http.statusCode != 200 {
                        var body = Data()
                        for try await b in bytes { body.append(b) }
                        try check(resp, body: body)
                    }
                    let decoder = JSONDecoder()
                    for try await line in bytes.lines {
                        let trimmed = line.trimmingCharacters(in: .whitespaces)
                        guard !trimmed.isEmpty, let data = trimmed.data(using: .utf8) else { continue }
                        continuation.yield(try decoder.decode(RemoteEvent.self, from: data))
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
