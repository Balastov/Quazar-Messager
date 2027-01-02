import QuazarCore
import SwiftUI

/// Лента снизу вверх. Таблица перевёрнута: новые строки сверху таблицы, то есть внизу экрана, поэтому старая история догружается без прыжков.
struct FeedTable: UIViewRepresentable {
    let model: ChatModel
    let rows: [any FeedRow]
    let complete: Bool
    /// Человек ушёл от последних сообщений.
    @Binding var away: Bool

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> UITableView {
        let table = UITableView(frame: .zero, style: .plain)
        table.transform = CGAffineTransform(scaleX: 1, y: -1)
        table.backgroundColor = .clear
        table.separatorStyle = .none
        table.allowsSelection = false
        table.keyboardDismissMode = .interactive
        table.contentInsetAdjustmentBehavior = .never
        table.contentInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
        table.scrollsToTop = false
        table.showsVerticalScrollIndicator = false
        table.estimatedRowHeight = 64
        table.accessibilityIdentifier = "feed"
        table.register(UITableViewCell.self, forCellReuseIdentifier: "row")
        context.coordinator.attach(table)
        return table
    }

    func updateUIView(_ table: UITableView, context: Context) {
        let feed = context.coordinator
        feed.onAway = { far in if far != away { away = far } }
        feed.complete = complete
        feed.show(rows)
        if let target = model.target { feed.go(to: target) }
    }

    @MainActor
    final class Coordinator: NSObject, UITableViewDelegate {
        private let model: ChatModel
        private weak var table: UITableView?
        private var source: UITableViewDiffableDataSource<Int, String>!
        private var rows: [String: any FeedRow] = [:]
        private var keys: [String] = []
        private var far = false
        var complete = false
        var onAway: (Bool) -> Void = { _ in }

        init(model: ChatModel) { self.model = model }

        func attach(_ table: UITableView) {
            self.table = table
            let model = model
            source = UITableViewDiffableDataSource(tableView: table) { [weak self] table, path, key in
                let cell = table.dequeueReusableCell(withIdentifier: "row", for: path)
                cell.backgroundColor = .clear
                let row = self?.rows[key]
                cell.contentConfiguration = UIHostingConfiguration {
                    // Переворачиваем саму строку: поворот ячейки таблица сбрасывает, когда показывает новую.
                    Group { if let bubble = row as? FeedRowBubble { Bubble(row: bubble, model: model) } else if let day = row as? FeedRowDay { DayMark(text: Dates.day(day.at)) } else if let note = row as? FeedRowNote { DayMark(text: note.text) } }.scaleEffect(x: 1, y: -1).environment(\.openURL, model.desk.links)
                }
                .margins(.all, 0).minSize(width: 0, height: 0)
                return cell
            }
            source.defaultRowAnimation = .fade
            table.delegate = self
            table.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(hold)))
        }

        func show(_ fresh: [any FeedRow]) {
            guard let table else { return }
            let now = fresh.map(\.key)
            // Ядро отдаёт прежние объекты для строк, которые не изменились.
            let changed = fresh.filter { row in rows[row.key].map { $0 as AnyObject !== row as AnyObject } ?? false }.map(\.key)
            guard now != keys || !changed.isEmpty else { return }
            let first = keys.isEmpty
            let atEnd = table.contentOffset.y <= 60 - table.contentInset.top
            let newest = now.first
            let mine = newest != keys.first && (fresh.first as? FeedRowBubble)?.mine == true
            // Читает старое — строка под глазами остаётся на месте, сколько бы ни пришло новых.
            let anchor = atEnd || mine ? nil : table.indexPathsForVisibleRows?.first.flatMap { path in source.itemIdentifier(for: path).map { ($0, table.rectForRow(at: path).minY - table.contentOffset.y) } }
            rows = Dictionary(fresh.map { ($0.key, $0) }) { $1 }
            keys = now
            var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
            snapshot.appendSections([0])
            snapshot.appendItems(now)
            snapshot.reconfigureItems(changed)
            source.apply(snapshot, animatingDifferences: !first && atEnd)
            if let (key, offset) = anchor, let path = source.indexPath(for: key) {
                table.layoutIfNeeded()
                table.contentOffset.y = table.rectForRow(at: path).minY - offset
            } else if !first && (atEnd || mine) && !now.isEmpty {
                table.scrollToRow(at: IndexPath(row: 0, section: 0), at: .top, animated: true)
            }
        }

        func go(to key: String) {
            guard let table, let path = source.indexPath(for: key) else { Task { self.model.target = nil }; return }
            // Перевёрнутая таблица: посередине видно и то, что было рядом.
            table.scrollToRow(at: path, at: path.row == 0 ? .top : .middle, animated: path.row < 60)
            Task {
                self.model.target = nil
                if path.row > 0 { self.model.arrived(key) }
            }
        }

        func scrollViewDidScroll(_ scroll: UIScrollView) {
            let now = scroll.contentOffset.y > scroll.bounds.height
            guard now != far else { return }
            far = now
            Task { self.onAway(now) }
        }

        func tableView(_ table: UITableView, willDisplay cell: UITableViewCell, forRowAt path: IndexPath) {
            if !complete, path.row >= keys.count - 12 { model.talk.loadOlder() }
        }

        @objc private func hold(_ press: UILongPressGestureRecognizer) {
            guard press.state == .began, let table, let path = table.indexPathForRow(at: press.location(in: table)),
                  let key = source.itemIdentifier(for: path), let bubble = rows[key] as? FeedRowBubble,
                  // В чате ученика с отправленным файлом делать нечего, и пустое меню не открываем.
                  model.view?.satellite?.visit != true || bubble.message == nil || bubble.text != nil else { return }
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            model.menu = bubble
        }
    }
}

private struct DayMark: View {
    let text: String

    var body: some View {
        Text(text).onest(13).multilineTextAlignment(.center).foregroundStyle(Tone.muted).padding(.horizontal, 14).padding(.vertical, 5).background(Tone.surfaceHigh, in: .rect(cornerRadius: 15))
            .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.vertical, 12)
    }
}
