/** Внешние входы: Яндекс ID и Битрикс24 компании. Адреса на сервере — /auth/<провайдер>/…. */
export type OAuthProvider = "yandex" | "bitrix24";
export const OAUTH_PROVIDERS: OAuthProvider[] = ["yandex", "bitrix24"];
export const PROVIDER_TITLES: Record<OAuthProvider, string> = { yandex: "Яндекс ID", bitrix24: "Битрикс24" };
