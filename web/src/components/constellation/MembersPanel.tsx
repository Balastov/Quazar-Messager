import { useCallback, useEffect, useMemo, useState } from "react";
import PremiumBadge from "../premium/PremiumBadge";
import { starsApi, type StarDetail, type StarMember, type VoicePresence } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useChatStore } from "../../store/chat";
import { usePresenceStore } from "../../store/presence";
import { presenceTone } from "../../utils/presence";
import UserAvatar from "../UserAvatar";
import { IconBack, IconChat } from "../icons";
import { groupMembers } from "./members";
import { apiError, can, outranks, ROLE_LABEL } from "./rules";
import MessageMenu, { type MenuAction } from "../messages/MessageMenu";
import QuietMarks from "./QuietMarks";
import MyTags, { TagChip, memberColor } from "./MyTags";
import Dialog from "./Dialog";
import { formatWhen } from "../../chat/when";
import g from "./Gaming.module.css";
import w from "./Work.module.css";
import CustomStatusBadge from "../status/CustomStatusBadge";
import GameBadge from "../status/GameBadge";
import { browserTimeZone, effectiveSchedule, memberWorkState } from "../../chat/workhours";

const TIMEOUTS: { minutes: number; label: string }[] = [
  { minutes: 5, label: "5 минут" },
  { minutes: 60, label: "1 час" },
  { minutes: 1440, label: "1 день" },
  { minutes: 10080, label: "1 неделя" },
];
import { placeNouns } from "./words";
import s from "./Constellation.module.css";
import { displayName } from "../../utils/profile";
import PseudonymDialog, { canEditPseudonym } from "./PseudonymDialog";
import { showOpenedChat } from "../../chat/showOpenedChat";
import ProfileLink from "../profile/ProfileLink";
import { usersApi } from "../../api/users";
import { IconSearch } from "../icons";
import { isPartialPhone, matchesMember, phoneQuery } from "./memberSearch";

interface Props {
  detail: StarDetail;
  onClose: () => void;
  /** На телефоне панель на весь экран — со стрелкой «назад». */
  fullscreen?: boolean;
  /** Узкая колонка: только аватары, имя и статус — в подсказке. */
  compact?: boolean;
}

/** Участники Звезды со статусами: кто в сети, кто отошёл, кто где сейчас. */
export default function MembersPanel({ detail, onClose, fullscreen = false, compact = false }: Props) {
  const myId = useAuthStore((st) => st.user?.id);
  const myPhone = useAuthStore((st) => st.user?.phone);
  const byId = usePresenceStore((st) => st.byId);
  const minute = usePresenceStore((st) => st.minute);
  const openDirectChat = useChatStore((st) => st.openDirectChat);
  const [menu, setMenu] = useState<{ member: StarMember; x: number; y: number } | null>(null);
  const [tagsFor, setTagsFor] = useState<StarMember | null>(null);
  const [pseudonymFor, setPseudonymFor] = useState<StarMember | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [typed, setQuery] = useState("");
  // В колонке аватаров поиска не видно — показываем всех.
  const query = compact ? "" : typed;
  // Кого сервер нашёл по полному номеру (только тех, кто не скрыл номер).
  const [byPhone, setByPhone] = useState<{ phone: string; ids: string[] } | null>(null);
  const phone = phoneQuery(query);
  // Другая Звезда — поиск с чистого листа.
  useEffect(() => setQuery(""), [detail.id]);
  useEffect(() => {
    if (!phone) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void usersApi
        .search(phone)
        .then((users) => users.map((u) => u.id))
        .catch(() => [] as string[])
        .then((ids) => {
          // Свой номер сервер в поиске не отдаёт — себя узнаём сами.
          if (myId && myPhone === phone) ids.push(myId);
          if (!cancelled) setByPhone({ phone, ids });
        });
    }, 280);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phone, myId, myPhone]);
  const phoneLookupPending = !!phone && byPhone?.phone !== phone;
  const isAdmin = detail.my_role === "owner" || detail.my_role === "admin";
  const hasTags = (detail.tags ?? []).length > 0;

  const memberActions = (member: StarMember): MenuAction[] => {
    const actions: MenuAction[] = [];
    if (canEditPseudonym(myId, detail.my_role, member)) actions.push({ label: "Изменить псевдоним…", onClick: () => setPseudonymFor(member) });
    if (can(detail, "kick") && outranks(detail.my_role, member.role)) {
      const timedOut = member.timeout_until && Date.parse(member.timeout_until) > Date.now();
      if (timedOut) {
        actions.push({
          label: "Снять тайм-аут",
          onClick: () => void starsApi.timeout(detail.id, member.user.id, null).catch((err) => setError(apiError(err))),
        });
      }
      for (const t of TIMEOUTS) {
        actions.push({
          label: `Тайм-аут: ${t.label}`,
          danger: true,
          onClick: () => void starsApi.timeout(detail.id, member.user.id, t.minutes).catch((err) => setError(apiError(err))),
        });
      }
    }
    if (isAdmin && hasTags) actions.unshift({ label: "Роли…", onClick: () => setTagsFor(member) });
    return actions;
  };

  // Кто на какой Планете / в какой Комнате прямо сейчас.
  const nouns = placeNouns(detail.kind);
  const { whereIs, voiceOf } = useMemo(() => {
    const names = new Map(detail.channels.map((c) => [c.id, c.name]));
    const at = new Map<string, string>();
    const voiceOf = new Map<string, VoicePresence>();
    for (const [channelId, people] of Object.entries(detail.voice ?? {})) {
      for (const p of people) {
        if (p.hidden) continue;
        at.set(p.user_id, names.get(channelId) ?? "");
        voiceOf.set(p.user_id, p);
      }
    }
    return { whereIs: at, voiceOf };
  }, [detail.voice, detail.channels]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- minute: «12 мин назад» пересчитывается
  const groups = useMemo(() => {
    const searching = query.trim();
    const found = byPhone && byPhone.phone === phone ? byPhone.ids : [];
    const members = searching
      ? detail.members.filter((m) => matchesMember(m, searching) || found.includes(m.user.id))
      : detail.members;
    return groupMembers(members, byId, myId, { rooms: whereIs });
  }, [detail.members, byId, myId, minute, query, phone, byPhone, whereIs]);

  const write = (userId: string) => showOpenedChat(() => openDirectChat(userId));

  return (
    <aside className={fullscreen ? s.membersFull : compact ? `${s.membersPanel} ${s.membersCompact}` : s.membersPanel} aria-label="Участники Звезды">
      <div className={s.membersHeader}>
        {fullscreen && (
          <button type="button" className={s.iconBtn} onClick={onClose} aria-label="Назад">
            <IconBack />
          </button>
        )}
        {!compact && <span className={s.membersTitle}>Участники · {detail.member_count}</span>}
        {!fullscreen && (
          <button type="button" className={s.close} onClick={onClose} aria-label="Скрыть участников">
            ✕
          </button>
        )}
      </div>
      {!compact && <div className={s.membersSearch}>
        <IconSearch size={16} />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Ник, имя, псевдоним, телефон"
          aria-label="Поиск участников"
          enterKeyHint="search"
        />
        {query && (
          <button type="button" onClick={() => setQuery("")} aria-label="Очистить поиск">
            ✕
          </button>
        )}
      </div>}
      <div className={s.membersList}>
        {query.trim() && (
          <div className={s.membersSearchHint}>
            {phoneLookupPending
              ? "Ищем по номеру…"
              : groups.length === 0
                ? phone
                  ? "Никого не нашли. Человек мог скрыть номер — попробуйте никнейм или имя"
                  : "Никого не нашли"
                : null}
            {isPartialPhone(query) && (
              <span>Номер вводите целиком — по части номера не ищем</span>
            )}
          </div>
        )}
        {!compact && !query.trim() && <div style={{ padding: "4px 12px 8px" }}>
          <MyTags detail={detail} />
          {detail.members.find(member => member.user.id === myId) && <button type="button" className={s.secondary}
            onClick={() => setPseudonymFor(detail.members.find(member => member.user.id === myId)!)}>Мой псевдоним</button>}
        </div>}
        {error && <div className={s.error} style={{ padding: "0 12px 8px" }}>{error}</div>}
        {groups.map((group) => (
          <section key={group.key} className={s.membersGroup}>
            <h4 className={s.membersGroupTitle} title={compact ? group.title : undefined}>
              {compact ? group.rows.length : `${group.title} — ${group.rows.length}`}
            </h4>
            {group.rows.map(({ member, status, room, text, isMe }) => {
              const tone = presenceTone(status);
              const inVoice = voiceOf.get(member.user.id);
              return (
                <div
                  key={member.user.id}
                  className={`${s.memberRow} ${group.key === "offline" ? s.memberRowOffline : ""}`}
                >
                  <ProfileLink userId={member.user.id} starId={detail.id} hint={member.user}
                    title={compact
                      ? [displayName(member.user) + (isMe ? " (вы)" : ""), text, room !== undefined && `${nouns.inside} «${room}»`,
                          (inVoice?.server_muted || inVoice?.mic_off) && "микрофон выключен",
                          inVoice?.sound_off && "динамики выключены"].filter(Boolean).join(" · ")
                      : undefined}>
                    <UserAvatar
                      username={displayName(member.user)}
                      avatarUrl={member.user.avatar_url}
                      size="sm"
                      userId={member.user.id}
                      presenceOverride={status}
                    />
                  </ProfileLink>
                  {compact && inVoice && <span className={s.quietCorner}><QuietMarks of={inVoice} size={12} /></span>}
                  {!compact && <div className={s.memberMain}>
                    <span className={s.memberName} style={{ color: memberColor(detail, member.user.id) }}>
                      <ProfileLink userId={member.user.id} starId={detail.id} hint={member.user}>
                        {displayName(member.user)}
                      </ProfileLink>
                      {member.user.is_premium && <PremiumBadge size={13} />}
                      {isMe ? " (вы)" : ""}
                      {" "}
                      {inVoice && <QuietMarks of={inVoice} />}
                      {member.role !== "member" && (
                        <>
                          {" "}
                          <span className={s.memberRole}>{ROLE_LABEL[member.role]}</span>
                        </>
                      )}
                    </span>
                    {text && (
                      <span
                        className={`${s.memberStatus} ${
                          tone === "online"
                            ? s.presenceOnline
                            : tone === "away"
                              ? s.presenceAway
                              : tone === "busy"
                                ? s.presenceBusy
                                : ""
                        }`}
                      >
                        {text}
                      </span>
                    )}
                    {!!member.tag_ids?.length && (
                      <span className={g.tagList}>
                        {(detail.tags ?? [])
                          .filter((t) => member.tag_ids!.includes(t.id))
                          .map((t) => (
                            <TagChip key={t.id} tag={t} />
                          ))}
                      </span>
                    )}
                    <CustomStatusBadge userId={member.user.id} className={s.memberCustomStatus} />
                    <GameBadge userId={member.user.id} className={s.memberCustomStatus} />
                    {member.timeout_until && Date.parse(member.timeout_until) > Date.now() && (
                      <span className={s.memberStatus}>⏳ тайм-аут до {formatWhen(member.timeout_until)}</span>
                    )}
                    {(() => {
                      const work = memberWorkState(detail, member);
                      if (!work) return null;
                      const tz = effectiveSchedule(detail.work_hours, member.work_schedule).tz;
                      if (work.working && tz === browserTimeZone()) return null;
                      return (
                        <span className={work.working ? w.workClock : w.offHours} title={tz}>
                          🕒 {work.time}
                          {work.working ? " · местное время" : " · не в рабочее время"}
                        </span>
                      );
                    })()}
                    {room !== undefined && (
                      <span className={s.memberWhere}>
                        {nouns.inside} «{room}»
                      </span>
                    )}
                  </div>}
                  {/* На ПК кнопки всплывают поверх строки и не отнимают ширину у имени и статуса. */}
                  {!compact && !isMe && (
                    <div className={s.memberActions}>
                      {memberActions(member).length > 0 && (
                        <button
                          type="button"
                          className={s.memberWrite}
                          aria-label={`Действия: ${displayName(member.user)}`}
                          title="Модерация и роли"
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setMenu({ member, x: r.right - 220, y: r.bottom + 4 });
                          }}
                        >
                          ⋯
                        </button>
                      )}
                      <button
                        type="button"
                        className={s.memberWrite}
                        onClick={() => void write(member.user.id)}
                        aria-label={`Написать ${displayName(member.user)}`}
                        title="Написать"
                      >
                        <IconChat size={17} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {menu && <MessageMenu at={menu} reaction={null} actions={memberActions(menu.member)} onClose={closeMenu} />}
      {tagsFor && (
        <Dialog title={`Роли: ${displayName(tagsFor.user)}`} onClose={() => setTagsFor(null)}>
          <MemberTags detail={detail} userId={tagsFor.user.id} onError={setError} />
        </Dialog>
      )}
      {pseudonymFor && <PseudonymDialog detail={detail} member={pseudonymFor} onClose={() => setPseudonymFor(null)} />}
    </aside>
  );
}

/** Выдать или снять свои роли участнику (владелец и админы). */
function MemberTags({ detail, userId, onError }: { detail: StarDetail; userId: string; onError: (e: string) => void }) {
  const current = detail.members.find((m) => m.user.id === userId)?.tag_ids ?? [];
  return (
    <div className={g.tagList}>
      {(detail.tags ?? []).map((t) => (
        <TagChip
          key={t.id}
          tag={t}
          active={current.includes(t.id)}
          onClick={() => {
            const call = current.includes(t.id)
              ? starsApi.takeTag(detail.id, userId, t.id)
              : starsApi.giveTag(detail.id, userId, t.id);
            void call.catch((err) => onError(apiError(err)));
          }}
        />
      ))}
    </div>
  );
}
