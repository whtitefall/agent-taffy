import SwiftUI

@main
struct TaffyRemoteApp: App {
    @State private var model = ChatModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environment(model)
        }
    }
}
