package ru.quazarmsg.core.ios

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ru.quazarmsg.core.api.ClientInfo
import ru.quazarmsg.core.chat.Courier
import ru.quazarmsg.core.crypto.PlatformCrypto

/** Ядро расширения «Поделиться»: тот же вход и те же чаты, но без живого соединения и без записи в общее хранилище. */
class ShareCore(server: String, client: ClientInfo, crypto: PlatformCrypto, storeDir: String, key: StoreKey) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val screens = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val courier = Courier(darwinEngine(), server, client, DeviceStore(storeDir, crypto, key), crypto, scope)

    /** Без Talks — почему отправить отсюда нельзя. */
    fun open(done: (Talks?, String?) -> Unit) { screens.launch {
        try { done(Talks(withContext(Dispatchers.Default) { courier.open() }, scope, screens), null) }
        catch (e: CancellationException) { throw e } catch (e: Exception) { done(null, e.message ?: "Не получилось открыть чаты") }
    } }
}
