import SwiftUI
import UIKit

/// «Поделиться» из другого приложения: выбрать чат и отправить, не открывая Quazar.
final class ShareController: UIViewController {
    private lazy var parcel = Parcel(items: (extensionContext?.inputItems as? [NSExtensionItem]) ?? []) { [weak self] sent in
        if sent { self?.extensionContext?.completeRequest(returningItems: nil) } else { self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let screen = UIHostingController(rootView: ShareView(parcel: parcel).tint(Tone.accentText))
        addChild(screen)
        screen.view.frame = view.bounds
        screen.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(screen.view)
        screen.didMove(toParent: self)
        // Смахнуть карточку посреди отправки — потерять её: закрывают кнопкой.
        isModalInPresentation = true
    }
}
