import { forgetDrafts } from "../chat/drafts";
import { clearAllTrustedKeys } from "../crypto/trust";
import { forgetAccountKeys } from "../crypto/webcrypto";

/** Стереть с устройства ключи переписки аккаунта, его черновики и проверенные ключи собеседников. */
export async function wipeDeviceKeys(userId: string): Promise<void> {
  await forgetAccountKeys(userId);
  await forgetDrafts(userId);
  clearAllTrustedKeys();
}
