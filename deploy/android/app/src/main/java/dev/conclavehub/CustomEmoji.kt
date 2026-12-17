package dev.conclavehub

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONArray

internal val CUSTOM_EMOJI_KEY = Regex("""^:([a-z0-9_-]{1,32}):$""")
internal val CUSTOM_EMOJI_IN_TEXT = Regex(""":([a-z0-9_-]{1,32}):""")

private val customEmojiLoads = Semaphore(4)

internal data class CustomEmojiState(
    val api: Api? = null,
    val names: Set<String> = emptySet(),
) {
    fun customNameOf(key: String): String? =
        CUSTOM_EMOJI_KEY.matchEntire(key)?.groupValues?.get(1)?.takeIf { it in names }
}

internal val LocalCustomEmoji = staticCompositionLocalOf { CustomEmojiState() }

internal fun parseCustomEmojiNames(json: String): Set<String> = runCatching {
    JSONArray(json).objects { it.optString("name") }.filter { it.isNotBlank() }.toSet()
}.getOrDefault(emptySet())

@Composable
internal fun rememberCustomEmojiNames(api: Api, revision: Int = 0): Set<String> {
    var names by remember(api.baseUrl) { mutableStateOf(api.customEmojiNames) }
    LaunchedEffect(api.baseUrl, revision) {
        val loaded = try {
            parseCustomEmojiNames(api.get("api/emoji"))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        if (loaded != null) {
            api.customEmojiNames = loaded
            names = loaded
        }
    }
    return names
}

@Composable
internal fun CustomEmojiImage(api: Api, name: String, size: Dp = 20.dp, modifier: Modifier = Modifier) {
    val key = "${api.baseUrl}/api/emoji/$name"
    var bitmap by remember(key) { mutableStateOf<Bitmap?>(api.customEmojis.get(key)) }
    LaunchedEffect(key) {
        if (bitmap == null) {
            try {
                bitmap = customEmojiLoads.withPermit {
                    api.customEmojis.get(key) ?: run {
                        val bytes = api.asset("api/emoji/" + enc(name), 512 * 1024)
                        withContext(Dispatchers.Default) {
                            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                        }?.also { api.customEmojis.put(key, it) }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Keep the shortcode text visible when the image cannot load.
            }
        }
    }
    val current = bitmap
    if (current != null) Image(current.asImageBitmap(), ":$name:", modifier.size(size))
    else Text(":$name:")
}
