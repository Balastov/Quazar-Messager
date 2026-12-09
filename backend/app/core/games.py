"""Во что играет человек (как в Discord): название игры приходит от приложения для компьютера.

Приложение само смотрит запущенные программы: игры Steam узнаёт по номеру запущенной игры
(название — из Steam), остальные — по этому списку и по играм, которые человек добавил сам.
Список программ на сервер не уходит — только название найденной игры, и только если человек
включил «Показывать, во что я играю». Список отдаётся приложению через GET /games/known:
пополнять его можно без выпуска новой версии.

exe — имена файлов программ (без учёта регистра): «.exe» — Windows, без расширения — macOS/Linux.
Сюда — игры вне Steam (Riot, Battle.net, Epic, Lesta и др.) и популярные игры Steam на случай,
если Steam не сообщил номер.
"""

from __future__ import annotations

from datetime import datetime, timezone

from app.core.censor import find_violation

MAX_NAME = 100

KNOWN: list[dict] = [
    {"name": "Dota 2", "exe": ["dota2.exe", "dota2"]},
    {"name": "Counter-Strike 2", "exe": ["cs2.exe", "cs2"]},
    {"name": "Counter-Strike: Global Offensive", "exe": ["csgo.exe"]},
    {"name": "VALORANT", "exe": ["valorant-win64-shipping.exe"]},
    {"name": "League of Legends", "exe": ["league of legends.exe"]},
    {"name": "Fortnite", "exe": ["fortniteclient-win64-shipping.exe"]},
    {"name": "Minecraft", "exe": ["minecraft.windows.exe"]},
    {"name": "Grand Theft Auto V", "exe": ["gta5.exe", "gta5_enhanced.exe"]},
    {"name": "PUBG: BATTLEGROUNDS", "exe": ["tslgame.exe"]},
    {"name": "Apex Legends", "exe": ["r5apex.exe", "r5apex_dx12.exe"]},
    {"name": "Overwatch 2", "exe": ["overwatch.exe"]},
    {"name": "World of Warcraft", "exe": ["wow.exe", "wowclassic.exe", "world of warcraft"]},
    {"name": "Hearthstone", "exe": ["hearthstone.exe", "hearthstone"]},
    {"name": "Diablo IV", "exe": ["diablo iv.exe"]},
    {"name": "Diablo III", "exe": ["diablo iii64.exe"]},
    {"name": "StarCraft II", "exe": ["sc2_x64.exe", "sc2.exe"]},
    {"name": "Call of Duty", "exe": ["cod.exe", "modernwarfare.exe"]},
    {"name": "Battlefield 2042", "exe": ["bf2042.exe"]},
    {"name": "Genshin Impact", "exe": ["genshinimpact.exe", "yuanshen.exe"]},
    {"name": "Honkai: Star Rail", "exe": ["starrail.exe"]},
    {"name": "Zenless Zone Zero", "exe": ["zenlesszonezero.exe"]},
    {"name": "Roblox", "exe": ["robloxplayerbeta.exe", "robloxplayer"]},
    {"name": "Rust", "exe": ["rustclient.exe"]},
    {"name": "Escape from Tarkov", "exe": ["escapefromtarkov.exe"]},
    {"name": "Rocket League", "exe": ["rocketleague.exe"]},
    {"name": "World of Tanks", "exe": ["worldoftanks.exe"]},
    {"name": "World of Warships", "exe": ["worldofwarships64.exe", "worldofwarships.exe"]},
    {"name": "War Thunder", "exe": ["aces.exe"]},
    {"name": "Warframe", "exe": ["warframe.x64.exe"]},
    {"name": "Path of Exile", "exe": ["pathofexile.exe", "pathofexile_x64.exe", "pathofexilesteam.exe"]},
    {"name": "Lost Ark", "exe": ["lostark.exe"]},
    {"name": "Black Desert", "exe": ["blackdesert64.exe"]},
    {"name": "EVE Online", "exe": ["exefile.exe"]},
    {"name": "Star Citizen", "exe": ["starcitizen.exe"]},
    {"name": "Baldur's Gate 3", "exe": ["bg3.exe", "bg3_dx11.exe"]},
    {"name": "Cyberpunk 2077", "exe": ["cyberpunk2077.exe"]},
    {"name": "ELDEN RING", "exe": ["eldenring.exe"]},
    {"name": "The Witcher 3", "exe": ["witcher3.exe"]},
    {"name": "Terraria", "exe": ["terraria.exe"]},
    {"name": "Stardew Valley", "exe": ["stardew valley.exe", "stardewvalley.exe"]},
    {"name": "Among Us", "exe": ["among us.exe"]},
    {"name": "Dead by Daylight", "exe": ["deadbydaylight-win64-shipping.exe"]},
    {"name": "Rainbow Six Siege", "exe": ["rainbowsix.exe", "rainbowsix_vulkan.exe"]},
    {"name": "Lethal Company", "exe": ["lethal company.exe"]},
    {"name": "Valheim", "exe": ["valheim.exe"]},
    {"name": "Phasmophobia", "exe": ["phasmophobia.exe"]},
    {"name": "Sea of Thieves", "exe": ["sotgame.exe"]},
    {"name": "Destiny 2", "exe": ["destiny2.exe"]},
    {"name": "Deep Rock Galactic", "exe": ["fsd-win64-shipping.exe"]},
    {"name": "Palworld", "exe": ["palworld-win64-shipping.exe"]},
    {"name": "HELLDIVERS 2", "exe": ["helldivers2.exe"]},
    {"name": "Team Fortress 2", "exe": ["tf_win64.exe"]},
    {"name": "Garry's Mod", "exe": ["gmod.exe"]},
    {"name": "Left 4 Dead 2", "exe": ["left4dead2.exe"]},
    {"name": "Euro Truck Simulator 2", "exe": ["eurotrucks2.exe"]},
    {"name": "American Truck Simulator", "exe": ["amtrucks.exe"]},
    {"name": "Satisfactory", "exe": ["factorygame-win64-shipping.exe", "factorygamesteam-win64-shipping.exe"]},
    {"name": "Factorio", "exe": ["factorio.exe", "factorio"]},
    {"name": "RimWorld", "exe": ["rimworldwin64.exe"]},
    {"name": "Don't Starve Together", "exe": ["dontstarve_steam_x64.exe"]},
    {"name": "Hollow Knight", "exe": ["hollow_knight.exe"]},
    {"name": "Hades", "exe": ["hades.exe"]},
    {"name": "Hades II", "exe": ["hades2.exe"]},
    {"name": "Sons Of The Forest", "exe": ["sonsoftheforest.exe"]},
    {"name": "The Sims 4", "exe": ["ts4_x64.exe"]},
    {"name": "EA SPORTS FC 25", "exe": ["fc25.exe"]},
    {"name": "EA SPORTS FC 24", "exe": ["fc24.exe"]},
    {"name": "osu!", "exe": ["osu!.exe"]},
    {"name": "Brawlhalla", "exe": ["brawlhalla.exe"]},
    {"name": "Marvel Rivals", "exe": ["marvel-win64-shipping.exe"]},
    {"name": "THE FINALS", "exe": ["discovery.exe"]},
    {"name": "Arma 3", "exe": ["arma3_x64.exe"]},
    {"name": "DayZ", "exe": ["dayz_x64.exe"]},
    {"name": "Squad", "exe": ["squadgame.exe"]},
    {"name": "Hunt: Showdown", "exe": ["huntgame.exe"]},
    {"name": "Monster Hunter Wilds", "exe": ["monsterhunterwilds.exe"]},
    {"name": "Monster Hunter: World", "exe": ["monsterhunterworld.exe"]},
    {"name": "Black Myth: Wukong", "exe": ["b1-win64-shipping.exe"]},
    {"name": "S.T.A.L.K.E.R. 2", "exe": ["stalker2-win64-shipping.exe"]},
]


def clean_name(value: object) -> str | None:
    """Название игры от клиента: строка, без лишних пробелов, не длиннее MAX_NAME и без мата."""
    if not isinstance(value, str):
        return None
    name = " ".join(value.split())[:MAX_NAME]
    if not name or find_violation(name, nickname=False):
        return None
    return name


def clean_since(value: object, now: datetime | None = None) -> str:
    """С какого момента играет: не в будущем и не раньше суток назад — иначе «сейчас»."""
    now = now or datetime.now(timezone.utc)
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        at = None
    if at is None or at.tzinfo is None or at > now or (now - at).total_seconds() > 86_400:
        at = now
    return at.astimezone(timezone.utc).isoformat()
