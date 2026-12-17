package dev.conclavehub

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.LocalTonalElevationEnabled
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Text
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class ThemePalette(
    val background: Color,
    val surface: Color,
    val surface2: Color,
    val border: Color,
    val borderStrong: Color,
    val text: Color,
    val muted: Color,
    val accent: Color,
    val accentHover: Color,
    val accentInk: Color,
    val brandInk: Color,
    val ok: Color,
    val working: Color,
    val error: Color,
    val errorFill: Color,
    val errorStroke: Color,
    val errorInk: Color,
    val successFill: Color,
    val successStroke: Color,
    val successInk: Color,
    val warnFill: Color,
    val warnInk: Color,
    val avatarBg: Color,
)

private val LightPalette = ThemePalette(
    background = Color.White,
    surface = Color.White,
    surface2 = Color(0xFFF6F8F9),
    border = Color(0xFFDFE6E9),
    borderStrong = Color(0xFFC6D3D8),
    text = Color(0xFF1F2937),
    muted = Color(0xFF6B7280),
    accent = Color(0xFF0B7480),
    accentHover = Color(0xFF095F69),
    accentInk = Color.White,
    brandInk = Color(0xFF9A6307),
    ok = Color(0xFF1F8A5B),
    working = Color(0xFF2F80C0),
    error = Color(0xFFD24B4E),
    errorFill = Color(0xFFFDE8EC),
    errorStroke = Color(0xFFF5B5C4),
    errorInk = Color(0xFFAD3336),
    successFill = Color(0xFFE3F4EE),
    successStroke = Color(0xFF9FD8C3),
    successInk = Color(0xFF126C46),
    warnFill = Color(0xFFFFF6E0),
    warnInk = Color(0xFF8A5A00),
    avatarBg = Color(0xFFEFF4F5),
)

private val DarkPalette = ThemePalette(
    background = Color(0xFF13252A),
    surface = Color(0xFF13252A),
    surface2 = Color(0xFF182E34),
    border = Color(0xFF2A454C),
    borderStrong = Color(0xFF36545C),
    text = Color(0xFFE3ECEE),
    muted = Color(0xFF8EA2A8),
    accent = Color(0xFF22A6B4),
    accentHover = Color(0xFF2BB3C0),
    accentInk = Color(0xFF0B1A1D),
    brandInk = Color(0xFFF0B44C),
    ok = Color(0xFF3DB887),
    working = Color(0xFF4A9BE0),
    error = Color(0xFFE5696C),
    errorFill = Color(0xFF3D1D22),
    errorStroke = Color(0xFF7A3540),
    errorInk = Color(0xFFFF9A9C),
    successFill = Color(0xFF173A2D),
    successStroke = Color(0xFF2A6B52),
    successInk = Color(0xFF6FD3A6),
    warnFill = Color(0xFF3A3016),
    warnInk = Color(0xFFF0C674),
    avatarBg = Color(0xFFDFE6E9),
)

internal object Web {
    internal var dark by mutableStateOf(false)
    private val palette: ThemePalette get() = if (dark) DarkPalette else LightPalette

    val background: Color get() = palette.background
    val surface: Color get() = palette.surface
    val surface2: Color get() = palette.surface2
    val border: Color get() = palette.border
    val borderStrong: Color get() = palette.borderStrong
    val text: Color get() = palette.text
    val muted: Color get() = palette.muted
    val accent: Color get() = palette.accent
    val accentHover: Color get() = palette.accentHover
    val accentInk: Color get() = palette.accentInk
    val brand = Color(0xFFF0B44C)
    val brandInk: Color get() = palette.brandInk
    val ok: Color get() = palette.ok
    val working: Color get() = palette.working
    val error: Color get() = palette.error
    val chrome = Color(0xFF0E2A30)
    val side = Color(0xFF15393F)
    val sideText = Color.White.copy(alpha = .64f)
    val errorFill: Color get() = palette.errorFill
    val errorStroke: Color get() = palette.errorStroke
    val errorInk: Color get() = palette.errorInk
    val successFill: Color get() = palette.successFill
    val successStroke: Color get() = palette.successStroke
    val successInk: Color get() = palette.successInk
    val warnFill: Color get() = palette.warnFill
    val warnInk: Color get() = palette.warnInk
    val avatarBg: Color get() = palette.avatarBg
    val control = RoundedCornerShape(4.dp)
    val row = RoundedCornerShape(6.dp)
    val panel = RoundedCornerShape(8.dp)
    val headerHeight = 44.dp
    val railWidth = 65.dp
    val desktop = 761.dp
    val buttonHeight = 40.dp
    val smallButtonHeight = 36.dp
    val rowHeight = 32.dp
    val fieldHeight = 40.dp
    val selectHeight = 44.dp
    val fieldInset = 12.dp
    val fieldGap = 6.dp
    val stroke = 1.dp
    val sans = FontFamily(
        Font(R.font.open_sans_regular, FontWeight.Normal),
        Font(R.font.open_sans_semibold, FontWeight.SemiBold),
        Font(R.font.open_sans_bold, FontWeight.Bold),
    )
    val mono = FontFamily(Font(R.font.jetbrains_mono_regular))
}

internal fun resolveDarkTheme(mode: String?, systemDark: Boolean): Boolean = when (mode) {
    "dark" -> true
    "system" -> systemDark
    else -> false
}

internal fun webText(size: Int, weight: FontWeight = FontWeight.Normal, line: Int = size + 4) =
    TextStyle(fontFamily = Web.sans, fontSize = size.sp, fontWeight = weight, lineHeight = line.sp)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConclaveHubTheme(themeMode: String? = "light", content: @Composable () -> Unit) {
    val isDark = resolveDarkTheme(themeMode, isSystemInDarkTheme())
    Web.dark = isDark
    val colors = if (isDark) darkColorScheme(
        primary = Web.accent, onPrimary = Web.accentInk, primaryContainer = Web.surface2,
        onPrimaryContainer = Web.text, secondary = Web.accent, onSecondary = Web.accentInk,
        secondaryContainer = Web.surface2, onSecondaryContainer = Web.text,
        background = Web.background, onBackground = Web.text, surface = Web.surface, onSurface = Web.text,
        surfaceVariant = Web.surface2, onSurfaceVariant = Web.muted,
        surfaceContainer = Web.surface, surfaceContainerHigh = Web.surface2,
        outline = Web.borderStrong, outlineVariant = Web.border, error = Web.errorInk,
        errorContainer = Web.errorFill, onErrorContainer = Web.errorInk,
    ) else lightColorScheme(
        primary = Web.accent, onPrimary = Web.accentInk, primaryContainer = Web.surface2,
        onPrimaryContainer = Web.text, secondary = Web.accent, onSecondary = Web.accentInk,
        secondaryContainer = Web.surface2, onSecondaryContainer = Web.text,
        background = Web.background, onBackground = Web.text, surface = Web.surface, onSurface = Web.text,
        surfaceVariant = Web.surface2, onSurfaceVariant = Web.muted,
        surfaceContainer = Web.surface, surfaceContainerHigh = Web.surface,
        outline = Web.borderStrong, outlineVariant = Web.border, error = Web.errorInk,
        errorContainer = Web.errorFill, onErrorContainer = Web.errorInk,
    )
    MaterialTheme(
        colorScheme = colors,
        typography = Typography(
            displayLarge = webText(32, FontWeight.Bold),
            displayMedium = webText(28, FontWeight.SemiBold),
            displaySmall = webText(26, FontWeight.Bold),
            headlineLarge = webText(26, FontWeight.Bold, 36),
            headlineMedium = webText(24, FontWeight.Bold, 32),
            headlineSmall = webText(22, FontWeight.Bold, 30),
            titleLarge = webText(18, FontWeight.Bold, 25),
            titleMedium = webText(16, FontWeight.Bold, 22),
            titleSmall = webText(14, FontWeight.Bold, 20),
            bodyLarge = webText(15, line = 23),
            bodyMedium = webText(14, line = 20),
            bodySmall = webText(13, line = 18),
            labelLarge = webText(14, FontWeight.SemiBold, 20),
            labelMedium = webText(12, line = 17),
            labelSmall = webText(11, line = 16),
        ),
        shapes = Shapes(extraSmall = Web.control, small = Web.control, medium = Web.panel,
            large = Web.panel, extraLarge = Web.panel),
    ) {
        CompositionLocalProvider(
            LocalMinimumInteractiveComponentSize provides 0.dp,
            LocalRippleConfiguration provides null,
            LocalTonalElevationEnabled provides false,
            content = content,
        )
    }
}

@Composable
internal fun Page(title: String, lead: String = "", action: @Composable (() -> Unit)? = null, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier.widthIn(max = 880.dp).fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            if (action == null && lead.isEmpty()) Text(title, style = MaterialTheme.typography.headlineLarge)
            else WorkPageHeading(title, lead) { action?.invoke() }
            content()
        }
    }
}
