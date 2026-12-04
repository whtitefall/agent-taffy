import Foundation

/// 电脑端 /api/chat 流里的一行（见 src/remote/server.ts 的 RemoteEvent）
struct RemoteEvent: Decodable {
    let type: String
    let state: String?
    let text: String?
    let detail: String?
    let id: String?
    let tool: String?
    let message: String?
}

struct PetAnimation: Decodable {
    let row: Int
    let durations: [Int]
}

struct PetInfo: Decodable {
    struct Cell: Decodable { let w: Int; let h: Int }
    let name: String
    let cell: Cell
    let animations: [String: PetAnimation]
}

struct RemoteInfo: Decodable {
    let name: String
    let busy: Bool
    let pet: PetInfo?
    let tts: Bool
}

struct ChatMessage: Identifiable, Equatable {
    enum Role { case me, taffy, error }
    let id = UUID()
    let role: Role
    var text: String
}

struct PermissionRequest: Identifiable {
    let id: String
    let tool: String
    let detail: String
}

/// 配对信息：电脑地址 + 配对码。来自二维码里的 http://IP:端口/#token=xxx
struct Pairing: Codable, Equatable {
    var baseURL: URL
    var token: String

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
    }

    /// 解析扫到或粘贴的配对链接
    init?(link: String) {
        let s = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let comps = URLComponents(string: s),
              let scheme = comps.scheme, scheme == "http" || scheme == "https",
              let host = comps.host, !host.isEmpty,
              let fragment = comps.fragment,
              let range = fragment.range(of: "token=") else { return nil }
        let raw = fragment[range.upperBound...].split(separator: "&").first.map(String.init) ?? ""
        let token = raw.removingPercentEncoding ?? raw
        guard !token.isEmpty else { return nil }
        var base = URLComponents()
        base.scheme = scheme
        base.host = host
        base.port = comps.port
        guard let url = base.url else { return nil }
        self.init(baseURL: url, token: token)
    }

    private static let key = "taffy.pairing"

    static func load() -> Pairing? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Pairing.self, from: data)
    }

    func save() {
        UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Pairing.key)
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
    }
}
