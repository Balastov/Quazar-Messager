/** «Повторить» в плашке «Нет связи»: сокет и проверка входа пробуют сразу, не дожидаясь паузы. */
export const RECONNECT_EVENT = "quazar-reconnect";

export function requestReconnect(): void {
  window.dispatchEvent(new Event(RECONNECT_EVENT));
}
