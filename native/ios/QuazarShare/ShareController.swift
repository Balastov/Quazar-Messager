import SwiftUI
import UIKit

/// Включён замок — список чатов тоже под ним.
private struct Guarded<Content: View>: View {
    let onCancel: () -> Void
    @ViewBuilder let content: Content
    @State private var open = !Latch.on

    var body: some View { if open { content } else { LatchView(onOpen: ask).overlay(alignment: .topLeading) { Button("Отмена", action: onCancel).padding(20) }.onAppear(perform: ask) } }
    private func ask() { Task { if await Latch.ask("Чтобы выбрать чат") != .no { open = true } } }
}

/// «Поделиться» из другого приложения: выбрать чат и отправить, не открывая Quazar.
final class ShareController: UIViewController {
    private lazy var parcel = Parcel(items: (extensionContext?.inputItems as? [NSExtensionItem]) ?? []) { [weak self] sent in
        if sent { self?.extensionContext?.completeRequest(returningItems: nil) } else { self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let screen = UIHostingController(rootView: Guarded(onCancel: parcel.cancel) { ShareView(parcel: parcel) }.tint(Tone.accentText))
        addChild(screen)
        screen.view.frame = view.bounds
        screen.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(screen.view)
        screen.didMove(toParent: self)
        // Смахнуть карточку посреди отправки — потерять её: закрывают кнопкой.
        isModalInPresentation = true
    }
}
