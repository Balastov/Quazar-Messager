/**
 * Quazar Premium включается и выключается без перезахода. О выдаче сервер сообщает событием
 * user_updated (store/chat.ts); если в этот момент связи не было, перечитываем профиль, когда она
 * вернётся. Изменился Premium — обновляем всё, что от него зависит и уже загружено.
 */
import { usersApi } from "../api/users";
import { socket } from "../ws/socket";
import { useAuthStore } from "./auth";
import { usePinnedStore } from "./pinned";
import { useStarsStore } from "./stars";
import { premiumKey } from "../components/premium/trial";

function refreshLimits(userId: string): void {
  if (usePinnedStore.getState().pinned) void usePinnedStore.getState().load().catch(() => {});
  const stars = useStarsStore.getState();
  if (!stars.loaded) return;
  void stars.refreshLimits();
  // Лимиты своих Звёзд считаются по моему Premium.
  for (const star of Object.values(stars.details)) if (star.owner_id === userId) void stars.refreshStar(star.id);
}

export function startPremiumSync(): () => void {
  let last = useAuthStore.getState().user;
  const offAuth = useAuthStore.subscribe(({ user }) => {
    const before = last;
    last = user;
    // Вошли в другой аккаунт — его данные и так загрузятся заново.
    if (user && before?.id === user.id && premiumKey(user) !== premiumKey(before)) refreshLimits(user.id);
  });
  let dropped = false;
  const offStatus = socket.onStatus((open) => {
    if (!open) { dropped = true; return; }
    if (!dropped) return;
    dropped = false;
    void usersApi.me().then((user) => useAuthStore.getState().setUser(user)).catch(() => {});
  });
  return () => { offAuth(); offStatus(); };
}
