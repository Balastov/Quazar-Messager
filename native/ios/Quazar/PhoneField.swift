import QuazarCore
import SwiftUI
import UIKit

/// Номер телефона с маской. Правила — в ядре (Phone), здесь только курсор: он не должен прыгать, когда правят середину.
struct PhoneField: UIViewRepresentable {
    /// Как в ядре: до 10 цифр без +7 или «+» и номер другой страны.
    let value: String
    let onChange: (String) -> Void
    let onDone: () -> Void

    static func shown(_ value: String) -> String { value.isEmpty || value.hasPrefix("+") ? value : Phone.shared.mask(local: value) }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.keyboardType = .phonePad
        field.textContentType = .telephoneNumber
        field.returnKeyType = .done
        field.font = UIFontMetrics.default.scaledFont(for: Onest.font(18, 500))
        field.adjustsFontForContentSizeCategory = true
        field.textColor = UIColor(Night.text)
        field.attributedPlaceholder = NSAttributedString(string: "+7 (999) 000-00-00", attributes: [.foregroundColor: UIColor(Night.muted).withAlphaComponent(0.6)])
        field.accessibilityLabel = "Номер телефона"
        field.accessibilityIdentifier = "phone"
        field.delegate = context.coordinator
        field.setContentHuggingPriority(.required, for: .vertical)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.parent = self
        let text = Self.shown(value)
        if field.text != text { field.text = text }
    }

    func makeCoordinator() -> Typing { Typing(self) }

    final class Typing: NSObject, UITextFieldDelegate {
        var parent: PhoneField
        init(_ parent: PhoneField) { self.parent = parent }

        func textField(_ field: UITextField, shouldChangeCharactersIn range: NSRange, replacementString typed: String) -> Bool {
            let old = (field.text ?? "") as NSString
            var range = range
            // Стёрли скобку или дефис — человек имел в виду цифру перед ними.
            if typed.isEmpty, range.length == 1 {
                while range.location > 0, !Self.counts(old.character(at: range.location)) { range.location -= 1; range.length += 1 }
            }
            let new = old.replacingCharacters(in: range, with: typed) as NSString
            let after = new.substring(from: range.location + (typed as NSString).length).utf16.filter(Self.counts).count
            let value = Phone.shared.clean(input: new as String)
            let text = PhoneField.shown(value)
            field.text = text
            var caret = (text as NSString).length, left = after
            while left > 0, caret > 0 { caret -= 1; if Self.counts((text as NSString).character(at: caret)) { left -= 1 } }
            if let place = field.position(from: field.beginningOfDocument, offset: caret) { field.selectedTextRange = field.textRange(from: place, to: place) }
            parent.onChange(value)
            return false
        }

        func textFieldShouldReturn(_ field: UITextField) -> Bool {
            parent.onDone()
            return false
        }

        private static func counts(_ c: unichar) -> Bool { (48...57).contains(c) }
    }
}
