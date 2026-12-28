type IconProps = { className?: string; size?: number };

function Svg({
  size = 22,
  className,
  children,
}: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {children}
    </svg>
  );
}

export const IconContacts = (p: IconProps) => (
  <Svg {...p}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </Svg>
);

export const IconChat = (p: IconProps) => (
  <Svg {...p}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </Svg>
);

export const IconCalls = (p: IconProps) => (
  <Svg {...p}>
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
  </Svg>
);

export const IconSettings = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </Svg>
);

export const IconSearch = (p: IconProps) => (
  <Svg {...p} size={p.size ?? 18}>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </Svg>
);

export const IconPhone = (p: IconProps) => <IconCalls {...p} />;

export const IconVideo = (p: IconProps) => (
  <Svg {...p}>
    <path d="m23 7-7 5 7 5V7z" />
    <rect x="1" y="5" width="15" height="14" rx="2" />
  </Svg>
);

export const IconMore = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="6" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="18" r="1.2" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconBack = (p: IconProps) => (
  <Svg {...p}>
    <path d="m15 18-6-6 6-6" />
  </Svg>
);

export const IconPlus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Svg>
);

export const IconImage = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="m21 16-5-5-9 9" />
  </Svg>
);

export const IconMic = (p: IconProps) => (
  <Svg {...p}>
    <rect x="9" y="2" width="6" height="11" rx="3" />
    <path d="M5 10a7 7 0 0 0 14 0" />
    <path d="M12 19v3" />
  </Svg>
);

export const IconSend = (p: IconProps) => (
  <Svg {...p}>
    <path d="m22 2-7 20-4-9-9-4 20-7z" />
  </Svg>
);

export const IconSmile = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 14a4.5 4.5 0 0 0 8 0M8.5 9h.01M15.5 9h.01" />
  </Svg>
);

export const IconSticker = (p: IconProps) => (
  <Svg {...p}>
    <path d="M21 12.5V8a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v8a5 5 0 0 0 5 5h4.5" />
    <path d="M21 12.5 12.5 21" />
    <path d="M21 12.5h-4a4.5 4.5 0 0 0-4.5 4.5v4" />
    <path d="M8.5 10h.01M14.5 10h.01" />
    <path d="M8.5 14.5a4.5 4.5 0 0 0 3 1.3" />
  </Svg>
);

/** Панель разметки текста. */
export const IconFormat = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7V4h16v3" />
    <path d="M9 20h6" />
    <path d="M12 4v16" />
  </Svg>
);

export const IconStar = (p: IconProps) => (
  <Svg {...p} size={p.size ?? 16}>
    <path d="m12 3 2.6 5.3L20.5 9l-4.2 4.1L17.4 20 12 17.1 6.6 20l1.1-6.9L3.5 9l5.9-.7L12 3z" />
  </Svg>
);

export const IconLogout = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <path d="m16 17 5-5-5-5" />
    <path d="M21 12H9" />
  </Svg>
);

export const IconAddressBook = (p: IconProps) => (
  <Svg {...p} size={p.size ?? 18}>
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    <path d="M12 7v6" />
    <path d="M9 10h6" />
  </Svg>
);

/** Созвездие: звёзды, соединённые линиями. */
export const IconConstellation = (p: IconProps) => (
  <Svg {...p}>
    <path d="m5 17 5-6 4 3 5-8" />
    <circle cx="5" cy="17" r="1.6" fill="currentColor" />
    <circle cx="10" cy="11" r="1.6" fill="currentColor" />
    <circle cx="14" cy="14" r="1.6" fill="currentColor" />
    <circle cx="19" cy="6" r="1.6" fill="currentColor" />
  </Svg>
);

/** Планета — голосовой канал. */
export const IconPlanet = (p: IconProps) => (
  <Svg {...p} size={p.size ?? 18}>
    <circle cx="12" cy="12" r="5" />
    <path d="M4.5 15.5c-2 1.8-2.6 3.2-1.8 3.9 1.4 1.2 7-1.6 12.4-6.4S22.6 6 21.3 4.6c-.7-.8-2.2-.2-4 1.3" />
  </Svg>
);

/** Спутник — текстовый канал: значок сообщения. */
export const IconSatellite = (p: IconProps) => (
  <Svg {...p} size={p.size ?? 18}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </Svg>
);

export const IconGear = (p: IconProps) => (
  <Svg {...p} size={p.size ?? 18}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </Svg>
);

// --- Управление голосом на Планете (стиль Созвездия: тонкие линии и звёздочки-искорки) ---

/** Четырёхлучевая звёздочка-искорка с центром (cx, cy) и радиусом r. */
function Sparkle({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  const k = r * 0.28;
  return (
    <path
      d={`M${cx} ${cy - r}L${cx + k} ${cy - k}L${cx + r} ${cy}L${cx + k} ${cy + k}L${cx} ${cy + r}L${cx - k} ${cy + k}L${cx - r} ${cy}L${cx - k} ${cy - k}Z`}
      fill="currentColor"
      stroke="none"
    />
  );
}

export const IconStarMic = (p: IconProps) => (
  <Svg {...p}>
    <rect x="8" y="3" width="6.5" height="11" rx="3.25" />
    <path d="M5 11.5a6.25 6.25 0 0 0 12.5 0" />
    <path d="M11.25 17.75V21" />
    <path d="M8.5 21h5.5" />
    <Sparkle cx={19.5} cy={4.5} r={2.3} />
  </Svg>
);

export const IconStarCamera = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="7" width="13" height="10.5" rx="2.5" />
    <path d="M15.5 11l5-3v8.5l-5-3" />
    <Sparkle cx={19.5} cy={4} r={2.3} />
  </Svg>
);

export const IconStarCameraOff = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 7h4a2.5 2.5 0 0 1 2.5 2.5v4.5" />
    <path d="M15.5 11l5-3v8.5l-3.2-1.9" />
    <path d="M5.2 7.3A2.5 2.5 0 0 0 2.5 9.5V15a2.5 2.5 0 0 0 2.5 2.5h8.5a2.5 2.5 0 0 0 1.9-.9" />
    <path d="M3.5 3.5l17 17" />
  </Svg>
);

export const IconStarMicOff = (p: IconProps) => (
  <Svg {...p}>
    <path d="M14.5 9.5V6.25a3.25 3.25 0 0 0-6.2-1.36" />
    <path d="M8 8.5v2.25a3.25 3.25 0 0 0 5.1 2.67" />
    <path d="M5 11.5a6.25 6.25 0 0 0 10.4 4.67" />
    <path d="M17.5 11.5c0 .7-.1 1.4-.33 2" />
    <path d="M11.25 17.75V21" />
    <path d="M8.5 21h5.5" />
    <path d="M3.5 3.5l17 17" />
  </Svg>
);

/** Шумоподавление: «шумная» волна слева становится ровной линией, над ней искорка. */
export const IconNoiseFilter = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2 14c1.2-4 2.3-4 3.5 0s2.3 4 3.5 0 2.3-4 3.5 0" />
    <path d="M12.5 14h9" />
    <Sparkle cx={17.5} cy={7.5} r={3} />
  </Svg>
);

export const IconScreenShare = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
    <path d="M8.5 21h7" />
    <path d="M12 17v4" />
    <path d="M12 13.5V8" />
    <path d="M9.5 10.5L12 8l2.5 2.5" />
    <Sparkle cx={18} cy={7.5} r={1.6} />
  </Svg>
);

export const IconScreenStop = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="4" width="19" height="13" rx="2.5" />
    <path d="M8.5 21h7" />
    <path d="M12 17v4" />
    <path d="M9.5 8l5 5M14.5 8l-5 5" />
  </Svg>
);

/** Устройства: наушники, а между чашками — маленькое созвездие. */
/** Слышу собеседников: наушники с искоркой, как у микрофона. */
export const IconStarHeadphones = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4.5 14.5v-2.5a7 7 0 0 1 14 0v2.5" />
    <rect x="3" y="13.5" width="4.5" height="7.5" rx="2" />
    <rect x="15.5" y="13.5" width="4.5" height="7.5" rx="2" />
    <Sparkle cx={20} cy={4.5} r={2.3} />
  </Svg>
);

/** Не слышу никого: наушники перечёркнуты, как выключенный микрофон. */
export const IconStarHeadphonesOff = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8.2 6.1A7 7 0 0 1 18.5 12v2.5" />
    <path d="M4.5 14.5v-2.5c0-1.6.5-3 1.4-4.2" />
    <rect x="3" y="13.5" width="4.5" height="7.5" rx="2" />
    <path d="M15.5 13.5h2.5a2 2 0 0 1 2 2v2.2M18.4 21h-.9a2 2 0 0 1-2-2v-3.3" />
    <path d="M3.5 3.5l17 17" />
  </Svg>
);

/** Плеер: пауза — две вертикальные палочки. */
export const IconPlayerPause = (p: IconProps) => (
  <Svg {...p}>
    <rect x="6.5" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none" />
    <rect x="13.9" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none" />
  </Svg>
);

/** Плеер: продолжить — треугольник. */
export const IconPlayerPlay = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 5.2v13.6a1 1 0 0 0 1.5.86l10.6-6.8a1 1 0 0 0 0-1.72L9.5 4.34A1 1 0 0 0 8 5.2z" fill="currentColor" stroke="none" />
  </Svg>
);

/** Плеер: завершить — квадрат. */
export const IconPlayerStop = (p: IconProps) => (
  <Svg {...p}>
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
  </Svg>
);

/** К перерыву: «Zzz» — три буквы Z, каждая меньше и выше предыдущей. */
export const IconPlayerBreak = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 13.5h6.5l-6.5 7h6.5" strokeWidth="2" />
    <path d="M12 7.5h4.5l-4.5 5h4.5" strokeWidth="1.9" />
    <path d="M18 3h3l-3 3.5h3" strokeWidth="1.7" />
  </Svg>
);

/** Карандаш: изменить. */
export const IconPencil = (p: IconProps) => (
  <Svg {...p}>
    <path d="M15.5 4.5l4 4L8 20H4v-4L15.5 4.5z" />
    <path d="M13 7l4 4" />
  </Svg>
);

/** Повестка: листок с галочкой и строками. */
export const IconAgenda = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4.5" y="3.5" width="15" height="17" rx="2.5" />
    <path d="M8 9l1.5 1.5L12 8" />
    <path d="M14 9.5h2.5M8 14.5h8.5M8 17.5h5.5" />
  </Svg>
);

/** Крестик: отменить, убрать. */
export const IconCross = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);

/** Настройки звука: микшер — три ползунка, над ним искорка. */
export const IconStarAudioSettings = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 21v-6M5 11V3" />
    <path d="M11 21v-9M11 8V3" />
    <path d="M17 21v-4M17 13V9" />
    <path d="M3 13h4M9 10h4M15 15h4" />
    <Sparkle cx={19.5} cy={4.5} r={2.3} />
  </Svg>
);

/** Фокус заново: стрелка по орбите возвращается к началу, в центре — точка фокуса. */
export const IconFocusRestart = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 12a8 8 0 1 0 2.35-5.65L4 8.7" />
    <path d="M4 4.5v4.2h4.2" />
    <circle cx="12" cy="12" r="3.2" />
    <circle cx="12" cy="12" r="0.9" fill="currentColor" stroke="none" />
  </Svg>
);

/** Позвать: человек и звёздочка-«плюс». */
export const IconStarInvite = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20.5a6.5 6.5 0 0 1 13 0" />
    <Sparkle cx={18.5} cy={10} r={3.6} />
  </Svg>
);

/** Громкость собеседника: динамик и волны по уровню; 0 — перечёркнут, выше 100 % — искорка. */
export const IconStarVolume = ({ volume, ...p }: IconProps & { volume: number }) => (
  <Svg {...p}>
    <path d="M4 9.5h3l4.5-4v13l-4.5-4H4z" />
    {volume === 0 ? (
      <path d="M15.5 9.5l5 5M20.5 9.5l-5 5" />
    ) : (
      <>
        <path d="M15 9.5a3.5 3.5 0 0 1 0 5" />
        {volume >= 0.5 && <path d="M17.5 7a7 7 0 0 1 0 10" />}
        {volume > 1 && <Sparkle cx={20.5} cy={4.5} r={2.3} />}
      </>
    )}
  </Svg>
);

/** «Новый чат»: облачко, как у «Чатов» в меню, с плюсом в правом верхнем углу. */
export const IconNewChat = (p: IconProps) => (
  <Svg {...p}>
    <path d="M13 3H5a2 2 0 0 0-2 2v16l4-4h12a2 2 0 0 0 2-2v-4" />
    <path d="M19 1v6M16 4h6" />
  </Svg>
);

/**
 * Звездочёт: пятиконечная звезда «как в СССР» — гранёная, как кремлёвская:
 * каждый луч разделён по оси на светлую и затенённую половины. Цвет — currentColor,
 * тень — полупрозрачный чёрный, поэтому знак работает в любом цвете и теме.
 */
export const IconSovietStar = ({ size = 22, className }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden>
    <path
      fill="currentColor"
      d="M12 1.5L14.56 9.38H22.84L16.14 14.25L18.7 22.12L12 17.25L5.3 22.12L7.86 14.25L1.16 9.38H9.44Z"
    />
    <path
      fill="#000"
      fillOpacity="0.3"
      d="M12 12.9L12 1.5L14.56 9.38ZM12 12.9L22.84 9.38L16.14 14.25ZM12 12.9L18.7 22.12L12 17.25ZM12 12.9L5.3 22.12L7.86 14.25ZM12 12.9L1.16 9.38L9.44 9.38Z"
    />
  </svg>
);

/** Свернуть звонок в капсулу: стрелки внутрь. */
export const IconMinimize = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 14h6v6" />
    <path d="M20 10h-6V4" />
    <path d="M14 10l7-7" />
    <path d="M3 21l7-7" />
  </Svg>
);

/** Развернуть: стрелки наружу. */
export const IconExpand = (p: IconProps) => (
  <Svg {...p}>
    <path d="M15 3h6v6" />
    <path d="M9 21H3v-6" />
    <path d="M21 3l-7 7" />
    <path d="M3 21l7-7" />
  </Svg>
);

/** Переключить камеру (фронтальная/основная). */
export const IconFlipCamera = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 7h-3l-2-3H9L7 7H4v13h16z" />
    <path d="M9 13a3 3 0 0 1 5.4-1.8" />
    <path d="M15 14a3 3 0 0 1-5.4 1.8" />
    <path d="M14.4 9.6v1.6h-1.6M9.6 17.4v-1.6h1.6" />
  </Svg>
);

/** Картинка в картинке: маленькое окно в углу большого. */
export const IconPip = (p: IconProps) => (
  <Svg {...p}>
    <rect x="2.5" y="4" width="19" height="15" rx="2.5" />
    <rect x="12" y="11" width="7" height="5.5" rx="1.2" />
  </Svg>
);
