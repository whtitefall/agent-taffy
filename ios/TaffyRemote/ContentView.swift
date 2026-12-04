import SwiftUI

struct ContentView: View {
    @Environment(ChatModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var input = ""
    @State private var speech = SpeechInput()
    @State private var showPairing = false
    @State private var confirmNew = false
    @FocusState private var inputFocused: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                PetView()
                    .padding(.top, 4)
                messageList
                if let tool = model.toolLine {
                    Text("🔧 \(tool)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                        .padding(.bottom, 4)
                }
                if let err = speech.error {
                    Text(err).font(.caption).foregroundStyle(.red).padding(.horizontal)
                }
                composer
            }
            .toolbar { toolbar }
            .navigationBarTitleDisplayMode(.inline)
        }
        .tint(.pink)
        .sheet(isPresented: $showPairing) { PairingView() }
        .alert("塔菲想要执行操作", isPresented: Binding(
            get: { model.permission != nil },
            set: { _ in }  // 由按钮回答；这一轮结束时 model 会清掉请求
        ), presenting: model.permission) { _ in
            Button("拒绝", role: .cancel) { model.answerPermission(false) }
            Button("允许") { model.answerPermission(true) }
        } message: { req in
            Text(req.detail)
        }
        .confirmationDialog("开始新对话？塔菲会忘掉这次聊的内容。", isPresented: $confirmNew, titleVisibility: .visible) {
            Button("开始新对话", role: .destructive) { model.newConversation() }
        }
        .task {
            if model.pairing == nil { showPairing = true } else { await model.connect() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, !model.busy, model.pairing != nil { Task { await model.connect() } }
        }
        .onChange(of: speech.text) { _, t in
            if speech.listening { input = t }
        }
        .onChange(of: model.connection) { _, c in
            if case .failed(let m) = c, m.contains("配对码") { showPairing = true }
        }
    }

    // MARK: 子视图

    private var messageList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 10) {
                    ForEach(model.messages) { msg in
                        Bubble(message: msg, typing: model.busy && msg.id == model.messages.last?.id)
                            .id(msg.id)
                    }
                }
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: model.messages) { _, msgs in
                if let last = msgs.last { withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo(last.id, anchor: .bottom) } }
            }
        }
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Button {
                Task { await speech.toggle() }
            } label: {
                Image(systemName: speech.listening ? "waveform.circle.fill" : "mic.circle")
                    .font(.system(size: 30))
                    .symbolEffect(.pulse, isActive: speech.listening)
            }
            .disabled(model.busy)
            .accessibilityLabel(speech.listening ? "停止语音输入" : "语音输入")

            TextField("和\(model.name)说点什么…", text: $input, axis: .vertical)
                .lineLimit(1...5)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(.background, in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(.quaternary))
                .focused($inputFocused)
                .submitLabel(.send)
                .onSubmit(submit)

            if model.busy {
                Button("停止") { model.stop() }
                    .buttonStyle(.bordered)
            } else {
                Button("发送", action: submit)
                    .buttonStyle(.borderedProminent)
                    .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.connection != .connected)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                Text(model.name).font(.headline)
                statusText.font(.caption2).foregroundStyle(.secondary)
            }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if model.ttsAvailable {
                Button {
                    model.speakReplies.toggle()
                } label: {
                    Image(systemName: model.speakReplies ? "speaker.wave.2" : "speaker.slash")
                }
                .accessibilityLabel(model.speakReplies ? "关闭朗读" : "打开朗读")
            }
            Menu {
                Button("开始新对话", systemImage: "plus.bubble") { confirmNew = true }
                Button("重新连接", systemImage: "arrow.clockwise") { Task { await model.connect() } }
                Button("重新配对", systemImage: "qrcode.viewfinder") { showPairing = true }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
        }
    }

    private var statusText: Text {
        switch model.connection {
        case .unpaired: return Text("未配对")
        case .connecting: return Text("连接中…")
        case .connected: return Text("● 已连接")
        case .failed(let m): return Text(m)
        }
    }

    private func submit() {
        speech.stop()
        let text = input
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !model.busy else { return }
        input = ""
        model.send(text)
    }
}

private struct Bubble: View {
    let message: ChatMessage
    let typing: Bool

    var body: some View {
        HStack {
            if message.role == .me { Spacer(minLength: 40) }
            Group {
                if message.role == .error {
                    Text(message.text).font(.footnote).foregroundStyle(.red)
                        .frame(maxWidth: .infinity)
                } else {
                    Text(message.text.isEmpty && typing ? "…" : message.text)
                        .textSelection(.enabled)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .foregroundStyle(message.role == .me ? .white : .primary)
                        .background(message.role == .me ? Color.pink.opacity(0.85) : Color(.secondarySystemBackground),
                                    in: RoundedRectangle(cornerRadius: 16))
                }
            }
            if message.role == .taffy { Spacer(minLength: 40) }
        }
    }
}
