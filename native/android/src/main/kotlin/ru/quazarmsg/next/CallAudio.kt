package ru.quazarmsg.next

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Куда идёт звук разговора. Подключены наушники — в них, иначе к уху, а в Комнате — вслух: её слушают часами.
 * «Динамик» включает громкую связь.
 * У уха экран гаснет. Всё — на главном потоке.
 */
class CallAudio(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val _speaker = MutableStateFlow(false)
    val speaker: StateFlow<Boolean> = _speaker
    private var running = false
    private var video = false
    private var headset = false
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener {}.build()
    private val ear: PowerManager.WakeLock? = context.getSystemService(PowerManager::class.java)
        .takeIf { it.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK) }
        ?.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "quazar:call")?.apply { setReferenceCounted(false) }
    private var tones: ToneGenerator? = null

    /** Наушники подключили или сняли посреди разговора. */
    private val devices = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>?) = route()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>?) = route()
    }

    fun begin(aloud: Boolean = false) {
        if (running) return
        running = true
        video = false
        _speaker.value = false
        audio.requestAudioFocus(focus)
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        // Сразу после регистрации система перечислит все устройства, и путь выберется.
        audio.registerAudioDeviceCallback(devices, Handler(Looper.getMainLooper()))
        route()
        if (aloud && !headset) speaker(true)
    }

    fun end() {
        if (!running) return
        running = false
        audio.unregisterAudioDeviceCallback(devices)
        if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice()
        else @Suppress("DEPRECATION") { audio.isSpeakerphoneOn = false; if (audio.isBluetoothScoOn) { audio.isBluetoothScoOn = false; audio.stopBluetoothSco() } }
        audio.mode = AudioManager.MODE_NORMAL
        audio.abandonAudioFocusRequest(focus)
        near(false)
    }

    fun speaker(on: Boolean) { _speaker.value = on; route() }

    /** На видео смотрят, а не подносят телефон к уху: без наушников включаем громкую связь, и экран больше не гаснет. */
    fun video(on: Boolean) {
        if (on == video || !running) return
        video = on
        if (on && !headset) _speaker.value = true
        route()
    }

    private fun route() {
        if (!running) return
        val loud = _speaker.value
        if (Build.VERSION.SDK_INT >= 31) {
            val all = audio.availableCommunicationDevices
            fun pick(kinds: List<Int>) = kinds.firstNotNullOfOrNull { kind -> all.firstOrNull { it.type == kind } }
            val worn = pick(HEADSETS)
            headset = worn != null
            // У планшета нет разговорного динамика: остаётся громкий.
            val target = (if (loud) null else worn ?: pick(listOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE))) ?: pick(listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER))
            if (target != null && audio.communicationDevice?.id != target.id) audio.setCommunicationDevice(target)
        } else @Suppress("DEPRECATION") {
            val all = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }
            val bluetooth = AudioDeviceInfo.TYPE_BLUETOOTH_SCO in all && audio.isBluetoothScoAvailableOffCall
            headset = bluetooth || HEADSETS.any { it in all }
            val sco = bluetooth && !loud
            if (sco != audio.isBluetoothScoOn) { if (sco) audio.startBluetoothSco() else audio.stopBluetoothSco(); audio.isBluetoothScoOn = sco }
            audio.isSpeakerphoneOn = loud
        }
        near(!loud && !headset && !video)
    }

    @SuppressLint("WakelockTimeout") // Держим ровно столько, сколько идёт разговор: end() отпускает.
    private fun near(on: Boolean) { val lock = ear ?: return; if (on && !lock.isHeld) lock.acquire() else if (!on && lock.isHeld) lock.release() }

    /** Гудки, пока не ответили. null — тишина. */
    fun tone(kind: Int?, ms: Int = -1) {
        tones?.release()
        // Свободных генераторов может не быть: звонок важнее гудков.
        tones = if (kind == null) null else try { ToneGenerator(AudioManager.STREAM_VOICE_CALL, 70).also { it.startTone(kind, ms) } } catch (_: RuntimeException) { null }
    }

    private companion object {
        val HEADSETS = listOfNotNull(
            if (Build.VERSION.SDK_INT >= 31) AudioDeviceInfo.TYPE_BLE_HEADSET else null, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_HEARING_AID,
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        )
    }
}

/** Рингтон, пока Quazar на экране. В остальное время звонит само уведомление: приложение в фоне система усыпляет. */
class Ringer(private val context: Context) {
    private var player: MediaPlayer? = null
    var ringing = false; private set
    private val vibrator = @Suppress("DEPRECATION") (context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator)
    private val style = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    fun start() {
        if (ringing) return
        ringing = true
        val mode = context.getSystemService(AudioManager::class.java).ringerMode
        if (mode != AudioManager.RINGER_MODE_SILENT && vibrator.hasVibrator()) @Suppress("DEPRECATION") vibrator.vibrate(VibrationEffect.createWaveform(BUZZ, 0), style)
        if (mode != AudioManager.RINGER_MODE_NORMAL) return
        val melody = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE) ?: return
        val fresh = MediaPlayer()
        try {
            fresh.setAudioAttributes(style)
            fresh.setDataSource(context, melody)
            fresh.isLooping = true
            fresh.setOnPreparedListener { if (player === it) it.start() }
            player = fresh
            fresh.prepareAsync()
        } catch (_: Exception) { fresh.release(); player = null } // Мелодию удалили или закрыли от нас: остаются вибрация и экран.
    }

    fun stop() {
        if (!ringing) return
        ringing = false
        player?.release(); player = null
        vibrator.cancel()
    }

    companion object { val BUZZ = longArrayOf(0, 600, 400, 600, 1_400) }
}
