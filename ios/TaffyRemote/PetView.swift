import SwiftUI

/// 按电脑端发来的动画表播放 spritesheet（素材只从电脑读取，不打包进 App）
struct PetView: View {
    @Environment(ChatModel.self) private var model
    @State private var frame = 0

    var body: some View {
        Group {
            if let sheet = model.petSheet, let info = model.petInfo,
               let anim = info.animations[model.petState],
               let cg = sheet.cropping(to: CGRect(x: frame * info.cell.w, y: anim.row * info.cell.h,
                                                  width: info.cell.w, height: info.cell.h)) {
                Image(decorative: cg, scale: 1)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
            }
        }
        .frame(height: 130)
        .task(id: "\(model.petState)|\(model.petThen ?? "")|\(model.petSheet != nil)") {
            frame = 0
            await play()
        }
    }

    private func play() async {
        while !Task.isCancelled {
            guard let anim = model.petInfo?.animations[model.petState], !anim.durations.isEmpty else { return }
            let ms = anim.durations[min(frame, anim.durations.count - 1)]
            try? await Task.sleep(for: .milliseconds(ms))
            if Task.isCancelled { return }
            if frame + 1 >= anim.durations.count {
                if let then = model.petThen {
                    model.setPet(then)
                    return
                }
                frame = 0
            } else {
                frame += 1
            }
        }
    }
}
