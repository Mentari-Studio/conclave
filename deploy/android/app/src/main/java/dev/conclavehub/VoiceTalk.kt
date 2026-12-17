package dev.conclavehub

import android.content.Intent
import android.speech.RecognizerIntent
import android.speech.tts.TextToSpeech
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import java.util.Locale

internal const val TALK_MODE_PREF = "chatTalkMode"

internal fun cleanSpeechText(raw: String): String {
    val noFence = raw.replace(Regex("```[\\s\\S]*?```"), " code block ")
    val noInline = noFence.replace(Regex("`([^`]+)`"), "$1")
    val noMd = noInline.replace(Regex("[#*_~>\\[\\]]+"), " ")
    return noMd.replace(Regex("\\s+"), " ").trim().take(1000)
}

internal fun buildSpeechIntent(prompt: String = "Speak message"): Intent {
    return Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
    }
}

internal class TalkSpeakerState(
    private val api: Api,
    private val ttsRef: () -> TextToSpeech?,
    private val isReady: () -> Boolean,
) {
    var enabled by mutableStateOf(api.deviceInt(TALK_MODE_PREF) == 1)
        private set
    private val spoken = LinkedHashSet<String>()

    fun toggle(): Boolean {
        val next = !enabled
        enabled = next
        api.saveDeviceInt(TALK_MODE_PREF, if (next) 1 else 0)
        if (!next) stop()
        return next
    }

    fun speak(rawText: String, messageId: String? = null) {
        if (!enabled) return
        if (messageId != null && !spoken.add(messageId)) return
        if (spoken.size > 150) spoken.clear()
        val text = cleanSpeechText(rawText)
        if (text.isEmpty() || !isReady()) return
        ttsRef()?.speak(text, TextToSpeech.QUEUE_FLUSH, null, messageId ?: "conclavehub-msg")
    }

    fun stop() {
        ttsRef()?.stop()
    }
}

@Composable
internal fun rememberTalkSpeaker(api: Api): TalkSpeakerState {
    val context = LocalContext.current
    var ready by remember { mutableStateOf(false) }
    var engine by remember { mutableStateOf<TextToSpeech?>(null) }

    DisposableEffect(context) {
        val tts = TextToSpeech(context.applicationContext) { status ->
            if (status == TextToSpeech.SUCCESS) {
                engine?.language = Locale.getDefault()
                ready = true
            }
        }
        engine = tts
        onDispose {
            ready = false
            tts.stop()
            tts.shutdown()
            engine = null
        }
    }
    return remember(api) { TalkSpeakerState(api, { engine }, { ready }) }
}
