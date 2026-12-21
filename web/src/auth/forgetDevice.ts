import { useAuthStore } from "../store/auth";
import { wipeDeviceKeys } from "./wipeKeys";

/**
 * Выход с чужого или общего компьютера: кроме сеанса, стираем ключи переписки аккаунта,
 * его черновики и список проверенных ключей собеседников. Если стереть не удалось — не выходим,
 * чтобы человек не ушёл, думая, что ключей здесь больше нет.
 */
export async function logoutAndForgetDevice(userId: string): Promise<void> {
  await wipeDeviceKeys(userId);
  useAuthStore.getState().logout("forget_device");
}
