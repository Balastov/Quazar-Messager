import QuazarCore
import SwiftUI

/// Личный звонок — «Двойная звезда»: собеседник и вы на общей орбите, у говорящего вспыхивает зелёная корона.
struct CallScreen: View {
    let desk: Desk
    let now: CallNow

    var body: some View {
        switch now.call.phase {
        case .incoming: IncomingCall(desk: desk, now: now)
        case .ended: EndedCall(desk: desk, now: now)
        default: LiveCall(desk: desk, now: now)
        }
    }
}

private func state(_ call: Call) -> String { call.phase == .outgoing ? (call.ringing ? "Звоним…" : "Вызов…") : "Соединяем…" }

/// 4:07 или 1:02:03.
private func clock(_ seconds: Double) -> String {
    let s = max(0, Int(seconds)), tail = String(format: "%02d", s % 60)
    return s >= 3600 ? "\(s / 3600):\(String(format: "%02d", s / 60 % 60)):\(tail)" : "\(s / 60):\(tail)"
}

/// 14 мин 20 с, 45 с, 1 ч 2 мин.
private func spoken(_ seconds: Double) -> String {
    let s = max(0, Int(seconds)), h = s / 3600, m = s / 60 % 60
    return h > 0 ? "\(h) ч" + (m > 0 ? " \(m) мин" : "") : m > 0 ? "\(m) мин" + (s % 60 > 0 ? " \(s % 60) с" : "") : "\(s) с"
}

private struct LiveCall: View {
    let desk: Desk
    let now: CallNow
    /// Касание убирает кнопки, чтобы не мешали смотреть.
    @State private var bare = false

    var body: some View {
        let call = now.call, films = desk.talking.studio.call?.film, seen = call.seen, hidden = bare && seen
        ZStack {
            if seen {
                Zoomable(onTap: { withAnimation { bare.toggle() } }) { if let track = films?.theirs { CallFilm(track: track, fit: call.peerScreen ? .whole : .near) } }
                    .ignoresSafeArea().opacity(call.lost == nil ? 1 : 0.45).accessibilityElement().accessibilityLabel(call.peerScreen ? "Экран собеседника" : "Видео собеседника")
            }
            VStack(spacing: 0) {
                if !hidden { head }
                ZStack(alignment: .bottomTrailing) {
                    if !seen { DoubleStar(desk: desk, now: now) } else {
                        Color.clear.allowsHitTesting(false)
                        if call.camera, let mine = films?.mine {
                            CallFilm(track: mine, fit: .fill, mirror: films?.mirror == true).background(Tone.surface).frame(width: 108, height: 152).clipShape(.rect(cornerRadius: 20))
                                .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Tone.line) }.overlay(alignment: .bottomTrailing) { FlipButton { desk.talking.calls.flip() } }.padding(12)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                if call.lost != nil { lost } else if let trouble = call.cameraTrouble { Bubbled(text: trouble) }
                if !hidden { controls }
            }
        }
    }

    private var head: some View {
        let call = now.call, speaks = desk.talking.peerLevel > Soul.speaks && call.lost == nil
        return HStack(spacing: 8) {
            RoundButton(symbol: "chevron.down", label: "Свернуть звонок") { desk.talking.show(nil) }.background(call.seen ? Tone.surfaceHigh.opacity(0.85) : .clear, in: .circle)
            // Пока видна картинка, имя и «говорит» живут здесь: звезды на экране нет.
            if call.seen { Text(now.name).onest(15, 600).foregroundStyle(speaks ? Tone.online : Tone.text).lineLimit(1).padding(.horizontal, 14).padding(.vertical, 8).background(Tone.surfaceHigh.opacity(0.85), in: .capsule) }
            Spacer(minLength: 4)
            HStack(spacing: 8) {
                Circle().fill(now.since != nil && call.lost == nil ? Tone.online : Tone.eject).frame(width: 8, height: 8)
                if let since = now.since?.doubleValue { TimelineView(.periodic(from: .now, by: 0.5)) { Text(clock($0.date.timeIntervalSince1970 - since)).onest(15, 600).monospacedDigit() } } else { Text(state(call)).onest(15, 600) }
            }
            .padding(.horizontal, 14).padding(.vertical, 8).background(Tone.surfaceHigh, in: .capsule).accessibilityElement(children: .combine).accessibilityIdentifier("call-state")
        }
        .padding(8)
    }

    private var lost: some View {
        VStack(spacing: 4) {
            TimelineView(.periodic(from: .now, by: 0.5)) { at in Text("Переподключаемся…" + (now.lostUntil.map { " \(max(0, Int($0.doubleValue - at.date.timeIntervalSince1970))) с" } ?? "")).onest(16, 600).foregroundStyle(Tone.eject) }
            if now.call.lost == .me { Text("Пропала связь с интернетом. Ждём, когда сеть вернётся").onest(14).foregroundStyle(Tone.muted).multilineTextAlignment(.center) }
            else if now.call.lost == .peer { Text("У собеседника пропала связь").onest(14).foregroundStyle(Tone.muted) }
        }
        .padding(.horizontal, 18).padding(.vertical, 12).background(Tone.surfaceHigh, in: .rect(cornerRadius: 18)).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Tone.eject.opacity(0.4)) }.padding(.horizontal, 16)
    }

    private var controls: some View {
        let call = now.call, talking = desk.talking
        return HStack(alignment: .top, spacing: 0) {
            DockButton(symbol: call.muted ? "mic.slash.fill" : "mic.fill", title: "Микрофон", label: call.muted ? "Включить микрофон" : "Выключить микрофон", look: call.muted ? .off : .plain) { talking.calls.mute(on: !call.muted) }
            DockButton(symbol: call.camera ? "video.fill" : "video.slash.fill", title: "Камера", label: call.camera ? "Выключить камеру" : "Включить камеру", look: call.camera ? .on : .plain) { talking.filmCall(!call.camera) }
            if UIDevice.current.userInterfaceIdiom == .phone {
                DockButton(symbol: "speaker.wave.2.fill", title: "Динамик", label: talking.loud ? "Выключить динамик" : "Включить динамик", look: talking.loud ? .on : .plain) { talking.speaker(!talking.loud) }
            }
            DockButton(symbol: "bubble.left.and.bubble.right.fill", title: "Чат", label: "Открыть чат", look: .plain) { talking.write() }
            DockButton(symbol: "phone.down.fill", title: "Завершить", label: "Завершить звонок", look: .end) { talking.calls.hangUp() }
        }
        .docked()
    }
}

/// Двойная звезда. Своя камера светится прямо в своей звезде.
private struct DoubleStar: View {
    let desk: Desk
    let now: CallNow

    var body: some View {
        GeometryReader { box in
            let call = now.call, talking = desk.talking, wide = box.size.width, high = box.size.height
            let films = call.camera && call.phase != .outgoing, film = talking.studio.call?.film
            let peer = min(wide * 0.44, high * 0.36, 210), mine = peer * (films ? 0.66 : 0.44), span = min(wide, high * 0.9)
            let away = call.lost == .peer || call.lost == .unknown, speaks = talking.peerLevel > Soul.speaks && call.lost == nil
            let together = now.since != nil && call.lost == nil
            Ellipse().stroke(Tone.ring.opacity(together ? 0.55 : 0.35), style: StrokeStyle(lineWidth: 1.5, dash: together ? [] : [6, 8]))
                .frame(width: min(wide * 0.54, high * 0.48), height: high * 0.84).rotationEffect(.degrees(-14)).position(x: wide / 2, y: high / 2)
            VStack(spacing: 0) {
                Crowned(name: now.name, id: call.peerId, face: now.face, size: peer, level: call.lost == nil ? talking.peerLevel : 0, pictures: desk.pictures)
                Text(now.name).onest(26, 600).multilineTextAlignment(.center).lineLimit(2).padding(.top, peer * 0.16)
                Text(away ? "нет связи" : now.since == nil ? state(call) : speaks ? "говорит" : " ").onest(15).foregroundStyle(speaks ? Tone.online : Tone.muted).padding(.top, 2)
            }
            .padding(.horizontal, 16).frame(maxWidth: .infinity).padding(.top, high * 0.1).opacity(away ? 0.55 : 1)
            VStack(spacing: 8) {
                ZStack {
                    Crowned(name: desk.talks.me.title, id: desk.talks.me.id, face: desk.talks.me.avatarUrl, size: mine, level: call.muted || call.lost != nil ? 0 : talking.myLevel, pictures: desk.pictures)
                    if films, let track = film?.mine { CallFilm(track: track, fit: .fill, mirror: film?.mirror == true).frame(width: mine, height: mine).clipShape(.circle) }
                }
                .overlay(alignment: .topTrailing) { if films { FlipButton { talking.calls.flip() }.offset(x: 14, y: -14) } }
                .overlay(alignment: .bottomTrailing) { if call.muted { Image(systemName: "mic.slash.fill").font(.system(size: 13)).foregroundStyle(Tone.danger).frame(width: 28, height: 28).background(Tone.surface, in: .circle).offset(x: 4, y: 4).accessibilityLabel("Микрофон выключен") } }
                Text("Вы").onest(13).foregroundStyle(Tone.muted)
            }
            .opacity(call.lost == .me ? 0.55 : 1).position(x: wide / 2 + span * 0.24, y: high * (films ? 0.8 : 0.82))
        }
    }
}

/// Кто звонит. Принять и отклонить — кнопками внизу, можно и сразу ответить сообщением.
private struct IncomingCall: View {
    /// Слова — как на сайте (web/src/components/CallOverlay.tsx, QUICK_REPLIES).
    private static let replies = [("Перезвоню через 10 мин", "Не могу говорить, перезвоню через 10 минут"), ("Не могу, напиши", "Не могу говорить, напиши, пожалуйста"), ("На встрече", "Я на встрече, перезвоню позже")]

    let desk: Desk
    let now: CallNow

    var body: some View {
        let talking = desk.talking
        VStack(spacing: 0) {
            GeometryReader { box in
                let star = min(box.size.width * 0.42, box.size.height * 0.36, 190)
                VStack(spacing: 0) {
                    Avatar(name: now.name, id: now.call.peerId, path: now.face, size: star, pictures: desk.pictures).background { Waves() }
                    Text(now.name).onest(28, 600).multilineTextAlignment(.center).lineLimit(2).padding(.top, star * 0.24)
                    Text(now.call.video ? "Входящий видеозвонок" : "Входящий звонок").onest(16).foregroundStyle(Tone.muted).padding(.top, 6)
                }
                .padding(.horizontal, 24).frame(width: box.size.width, height: box.size.height)
            }
            if now.call.video {
                Button { talking.accept(camera: true) } label: { Label("Ответить с камерой", systemImage: "video.fill").onest(15, 600).padding(.horizontal, 20).frame(minHeight: 48).background(Tone.surfaceHigh, in: .capsule).overlay { Capsule().strokeBorder(Tone.online.opacity(0.5)) } }
                    .buttonStyle(.plain).padding(.bottom, 18)
            }
            HStack {
                answer("phone.down.fill", "Отклонить", Tone.end, .white) { talking.calls.hangUp() }
                Spacer()
                answer("phone.fill", "Принять", Tone.online, Tone.onOnline) { talking.accept() }
            }
            .frame(maxWidth: 300).padding(.horizontal, 24)
            Flow(gap: 8) {
                ForEach(Self.replies, id: \.0) { label, text in
                    Button { talking.calls.reply(call: now.call, text: text) } label: { Text(label).onest(14).foregroundStyle(Tone.accentText).padding(.horizontal, 16).frame(minHeight: 44).background(Tone.surface, in: .capsule).overlay { Capsule().strokeBorder(Tone.line) } }
                        .buttonStyle(.plain).accessibilityHint("Отклонить и ответить")
                }
            }
            .frame(maxWidth: 480).padding(.horizontal, 16).padding(.top, 28).padding(.bottom, 20)
        }
    }

    private func answer(_ symbol: String, _ title: String, _ back: Color, _ front: Color, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: symbol).font(.system(size: 27)).foregroundStyle(front).frame(width: 72, height: 72).background(back, in: .circle)
                Text(title).onest(14).foregroundStyle(Tone.muted)
            }
        }
        .buttonStyle(.plain).accessibilityElement(children: .ignore).accessibilityLabel(title).accessibilityAddTraits(.isButton)
    }
}

/// Волны вокруг того, кто звонит.
private struct Waves: View {
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: still)) { at in
            let wave = at.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 2.4) / 2.4
            ZStack { ForEach(0..<3, id: \.self) { i in let step = (wave + Double(i) / 3).truncatingRemainder(dividingBy: 1); Circle().stroke(Tone.ring.opacity(0.5 * (1 - step)), lineWidth: 1.5).scaleEffect(1.04 + 0.6 * step) } }
        }
    }
}

private struct EndedCall: View {
    let desk: Desk
    let now: CallNow

    var body: some View {
        VStack(spacing: 0) {
            Avatar(name: now.name, id: now.call.peerId, path: now.face, size: 112, pictures: desk.pictures)
            Text(now.name).onest(26, 600).multilineTextAlignment(.center).padding(.top, 20)
            Hint(text: [now.call.end, now.talked.map { spoken($0.doubleValue) }].compactMap { $0 }.joined(separator: " · "), center: true).padding(.top, 6).padding(.bottom, 28)
            MainButton(title: "Перезвонить") { desk.talking.calls.dismiss(); desk.talking.dial(now.call.chatId) }
            SecondButton(title: "Написать") { desk.talking.write() }.padding(.top, 10)
        }
        .frame(maxWidth: 400).padding(32).frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .topLeading) { RoundButton(symbol: "xmark", label: "Закрыть") { desk.talking.calls.dismiss() }.padding(8) }
    }
}

/// Полоска над всеми экранами, пока звонок свёрнут.
struct CallCapsule: View {
    let desk: Desk
    let now: CallNow

    var body: some View {
        let call = now.call
        Capsuled(label: "Вернуться к звонку", symbol: "phone.down.fill", end: "Завершить звонок", onOpen: { desk.talking.show(.call) }, onEnd: { desk.talking.calls.hangUp() }) {
            Avatar(name: now.name, id: call.peerId, path: now.face, size: 38, pictures: desk.pictures)
            VStack(alignment: .leading, spacing: 0) {
                Text(now.name).onest(15, 600).foregroundStyle(Tone.text).lineLimit(1)
                Group {
                    if call.phase == .incoming { Text("Входящий звонок").foregroundStyle(Tone.online) }
                    else if call.lost != nil { Text("Переподключаемся…").foregroundStyle(Tone.muted) }
                    else if let since = now.since?.doubleValue { TimelineView(.periodic(from: .now, by: 1)) { Text(clock($0.date.timeIntervalSince1970 - since)).foregroundStyle(Tone.online) } }
                    else { Text(state(call)).foregroundStyle(Tone.muted) }
                }
                .onest(13)
            }
        }
    }
}

/// Журнал звонков. Отсюда же можно позвонить ещё раз.
struct CallsView: View {
    @Bindable var desk: Desk
    @State private var rows: [CallRow]?
    @State private var missed = false
    @State private var error: String?
    @State private var watch: Watch?

    var body: some View {
        let shown = (rows ?? []).filter { !missed || $0.missed }
        List(selection: Binding(get: { desk.open }, set: { if let id = $0 { desk.side = .chats; desk.open = id } })) {
            Picker("Какие звонки", selection: $missed) { Text("Все").tag(false); Text("Пропущенные").tag(true) }.pickerStyle(.segmented).plainRow().padding(.horizontal, 16).padding(.vertical, 8)
            ForEach(days(shown), id: \.0) { day, calls in
                Text(day).onest(14, 600).foregroundStyle(Tone.muted).padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 4).plainRow()
                ForEach(calls, id: \.record.id) { row in CallLine(desk: desk, row: row).tag(row.record.chatId).plainRow() }
            }
        }
        .listStyle(.plain).scrollContentBackground(.hidden).background(Sky()).environment(\.defaultMinListRowHeight, 1)
        .overlay {
            if rows == nil { if let error { Hint(text: error, center: true).padding(24) } else { ProgressView().tint(Tone.accent) } }
            else if shown.isEmpty { Hint(text: missed ? "Пропущенных нет" : "Звонков пока не было. Позвоните кому-нибудь первым: кнопка с трубкой есть в каждом личном чате.", center: true).padding(24) }
        }
        .navigationTitle("Звонки").navigationBarTitleDisplayMode(.inline)
        .refreshable { await refresh() }
        .task { await refresh() }
        .onAppear { watch = desk.talking.calls.watchHistory { now in MainActor.assumeIsolated { rows = now } } }
        .onDisappear { watch?.stop() }
    }

    private func refresh() async { error = await withCheckedContinuation { back in desk.talking.calls.refresh { back.resume(returning: $0) } } }

    private func days(_ rows: [CallRow]) -> [(String, [CallRow])] {
        var all: [(String, [CallRow])] = []
        for row in rows { let day = Dates.day(row.record.startedAt); if all.last?.0 == day { all[all.count - 1].1.append(row) } else { all.append((day, [row])) } }
        return all
    }
}

private struct CallLine: View {
    let desk: Desk
    let row: CallRow

    var body: some View {
        let name = row.person?.title ?? "Удалённый аккаунт"
        HStack(spacing: 14) {
            Avatar(name: name, id: row.person?.id ?? row.record.id, path: row.person?.avatarUrl, size: 48, pictures: desk.pictures)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).onest(16, 600).foregroundStyle(row.missed ? Tone.danger : Tone.text).lineLimit(1)
                HStack(spacing: 6) {
                    Image(systemName: row.missed ? "phone.arrow.down.left" : row.outgoing ? "phone.arrow.up.right" : "phone.arrow.down.left").font(.system(size: 12)).foregroundStyle(row.missed ? Tone.danger : Tone.online)
                    Text(outcome).onest(14).foregroundStyle(Tone.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            Text(Dates.time(row.record.startedAt)).onest(13).foregroundStyle(Tone.muted)
            if row.person != nil { Button("Позвонить: \(name)", systemImage: "phone") { desk.talking.dial(row.record.chatId) }.labelStyle(.iconOnly).buttonStyle(.plain).font(.system(size: 18)).foregroundStyle(Tone.accentText).frame(width: 44, height: 44).contentShape(.rect) }
        }
        .padding(.horizontal, 16).frame(minHeight: 66).contentShape(.rect)
    }

    private var outcome: String {
        let out = row.outgoing
        switch row.record.status {
        case "ended", "active": return (out ? "Исходящий" : "Входящий") + (row.record.seconds.map { ", \(spoken(Double($0.intValue)))" } ?? "")
        case "rejected": return out ? "Отклонили" : "Вы отклонили"
        case "busy": return out ? "Было занято" : "Пропущенный"
        case "missed": return out ? "Не ответили" : "Пропущенный"
        case "ringing": return "Звонит"
        default: return "Не соединилось"
        }
    }
}
