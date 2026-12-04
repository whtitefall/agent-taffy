import AVFoundation
import Observation
import UIKit

@MainActor
@Observable
final class ChatModel {
    enum Connection: Equatable {
        case unpaired, connecting, connected, failed(String)
    }

    var pairing: Pairing? = Pairing.load()
    var connection: Connection = .unpaired
    var name = "塔菲"
    var messages: [ChatMessage] = []
    var busy = false
    var toolLine: String?
    var permission: PermissionRequest?

    // 宠物动画
    var petInfo: PetInfo?
    var petSheet: CGImage?
    var petState = "idle"
    var petThen: String?

    // 朗读
    var ttsAvailable = false
    var speakReplies = UserDefaults.standard.object(forKey: "taffy.speak") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(speakReplies, forKey: "taffy.speak")
            if !speakReplies { player?.stop() }
        }
    }
    @ObservationIgnored private var player: AVAudioPlayer?

    private var client: TaffyClient? { pairing.map(TaffyClient.init) }

    // MARK: 配对和连接

    func pair(with link: String) -> Bool {
        guard let p = Pairing(link: link) else { return false }
        p.save()
        pairing = p
        petSheet = nil
        petInfo = nil
        Task { await connect() }
        return true
    }

    func unpair() {
        Pairing.clear()
        pairing = nil
        connection = .unpaired
    }

    func connect() async {
        guard let client else {
            connection = .unpaired
            return
        }
        connection = .connecting
        do {
            let info = try await client.info()
            name = info.name
            ttsAvailable = info.tts
            connection = .connected
            if messages.isEmpty {
                messages.append(ChatMessage(role: .taffy, text: "哼哼，本小姐在电脑上等着呢，有什么吩咐？"))
            }
            if petSheet == nil, let pet = info.pet {
                await loadPet(pet, client: client)
            }
        } catch ClientError.unauthorized {
            connection = .failed(ClientError.unauthorized.localizedDescription)
        } catch {
            connection = .failed("连不上电脑：\(error.localizedDescription)")
        }
    }

    private func loadPet(_ pet: PetInfo, client: TaffyClient) async {
        guard let data = try? await client.petSheet(), let img = UIImage(data: data)?.cgImage else { return }
        petInfo = pet
        petSheet = img
        setPet("waving", then: "idle")
    }

    func setPet(_ state: String, then: String? = nil) {
        guard petInfo?.animations[state] != nil else { return }
        petState = state
        petThen = then
    }

    // MARK: 聊天

    func send(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !busy, let client else { return }
        player?.stop()
        messages.append(ChatMessage(role: .me, text: text))
        messages.append(ChatMessage(role: .taffy, text: ""))
        let replyIndex = messages.count - 1
        busy = true
        toolLine = nil

        Task {
            var finished = false
            do {
                for try await ev in client.chat(text) {
                    finished = handle(ev, replyIndex: replyIndex) || finished
                }
                if !finished { throw ClientError.server("连接断开了") }
            } catch {
                if case ClientError.unauthorized = error {
                    connection = .failed(error.localizedDescription)
                }
                appendError(error.localizedDescription)
                setPet("failed", then: "idle")
            }
            if messages.indices.contains(replyIndex), messages[replyIndex].role == .taffy, messages[replyIndex].text.isEmpty {
                messages.remove(at: replyIndex)
            }
            busy = false
            toolLine = nil
            permission = nil
        }
    }

    /// 返回 true 表示这一轮结束
    private func handle(_ ev: RemoteEvent, replyIndex: Int) -> Bool {
        switch ev.type {
        case "state":
            if let s = ev.state { setPet(s) }
        case "delta":
            if let t = ev.text, messages.indices.contains(replyIndex) { messages[replyIndex].text += t }
        case "tool":
            toolLine = ev.detail
        case "permission":
            if let id = ev.id {
                permission = PermissionRequest(id: id, tool: ev.tool ?? "", detail: ev.detail ?? ev.tool ?? "")
            }
        case "done":
            if messages.indices.contains(replyIndex) {
                if messages[replyIndex].text.isEmpty, let t = ev.text { messages[replyIndex].text = t }
                speak(messages[replyIndex].text)
            }
            setPet("jumping", then: "idle")
            return true
        case "error":
            appendError(ev.message ?? "出错了")
            setPet("failed", then: "idle")
            return true
        default:
            break
        }
        return false
    }

    private func appendError(_ text: String) {
        messages.append(ChatMessage(role: .error, text: text))
    }

    func stop() {
        player?.stop()
        guard let client else { return }
        Task { try? await client.cancel() }
    }

    func answerPermission(_ allow: Bool) {
        guard let req = permission, let client else { return }
        permission = nil
        Task { try? await client.answerPermission(id: req.id, allow: allow) }
    }

    func newConversation() {
        guard let client else { return }
        player?.stop()
        Task {
            do {
                try await client.newConversation()
                messages = [ChatMessage(role: .taffy, text: "新的一天，新的冒险！主人想让本小姐做什么？")]
                setPet("waving", then: "idle")
            } catch {
                messages.append(ChatMessage(role: .error, text: error.localizedDescription))
            }
        }
    }

    // MARK: 朗读

    private func speak(_ text: String) {
        guard speakReplies, ttsAvailable, !text.isEmpty, let client else { return }
        Task {
            guard let data = try? await client.tts(text) else { return }
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
            try? AVAudioSession.sharedInstance().setActive(true)
            player = try? AVAudioPlayer(data: data)
            player?.play()
        }
    }
}
