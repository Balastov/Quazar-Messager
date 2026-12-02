// Число непрочитанных на значке приложения: macOS — в Dock, Windows — красный кружок поверх значка
// на панели задач (картинку рисует страница: «1»…«9», «9+»), Linux — где оболочка умеет (Unity).
// Без мигания панели задач: только кружок.
const MAX_ICON = 64 * 1024;
const PNG = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

/** Что прислала страница: { count, icon } — проверяем, прежде чем трогать систему. */
function sanitizeBadge(value) {
  const count = Number.isSafeInteger(value?.count) && value.count > 0 ? Math.min(value.count, 100000) : 0;
  const icon = count && typeof value?.icon === 'string' && value.icon.length <= MAX_ICON && PNG.test(value.icon) ? value.icon : null;
  return { count, icon };
}

/** Текст на значке Dock: до 99, дальше «99+». */
function dockText(count) {
  return count ? (count > 99 ? '99+' : String(count)) : '';
}

function applyBadge({ app, window, nativeImage, platform = process.platform }, value) {
  const { count, icon } = sanitizeBadge(value);
  if (platform === 'darwin') {
    app.dock?.setBadge(dockText(count));
  } else if (platform === 'win32') {
    if (!window || window.isDestroyed()) return;
    const image = icon ? nativeImage.createFromDataURL(icon) : null;
    window.setOverlayIcon(image && !image.isEmpty() ? image : null, count ? `Непрочитанных: ${count}` : '');
  } else {
    app.setBadgeCount?.(count);
  }
}

module.exports = { applyBadge, sanitizeBadge, dockText };
