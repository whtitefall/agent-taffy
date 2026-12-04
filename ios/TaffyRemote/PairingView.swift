import SwiftUI
import VisionKit

/// 扫电脑上的配对二维码，或者粘贴配对链接
struct PairingView: View {
    @Environment(ChatModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var invalid = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                Text("电脑上右键托盘里的塔菲 → 勾选\"手机遥控\"，会弹出配对二维码。手机和电脑要连同一个 Wi-Fi。")
                    .font(.callout)
                    .foregroundStyle(.secondary)

                if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                    QRScanner { code in
                        if model.pair(with: code) { dismiss() } else { invalid = true }
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 300)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                } else {
                    Text("这台设备不能扫码，请粘贴链接。")
                        .foregroundStyle(.secondary)
                }

                TextField("或者粘贴配对链接 http://…/#token=…", text: $link)
                    .textFieldStyle(.roundedBorder)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                Button("连接") {
                    if model.pair(with: link) { dismiss() } else { invalid = true }
                }
                .buttonStyle(.borderedProminent)
                .disabled(link.isEmpty)

                if invalid {
                    Text("这不是塔菲的配对链接").foregroundStyle(.red).font(.footnote)
                }
                Spacer()
            }
            .padding()
            .navigationTitle("和电脑配对")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if model.pairing != nil {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                }
            }
        }
    }
}

private struct QRScanner: UIViewControllerRepresentable {
    let onCode: @MainActor (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let vc = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            isHighlightingEnabled: true
        )
        vc.delegate = context.coordinator
        try? vc.startScanning()
        return vc
    }

    func updateUIViewController(_ vc: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ vc: DataScannerViewController, coordinator: Coordinator) {
        vc.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: @MainActor (String) -> Void
        private var done = false
        init(onCode: @escaping @MainActor (String) -> Void) { self.onCode = onCode }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case .barcode(let code) = item, let s = code.payloadStringValue, !done {
                    if Pairing(link: s) != nil { done = true }
                    let handler = onCode
                    Task { @MainActor in handler(s) }
                    return
                }
            }
        }
    }
}
