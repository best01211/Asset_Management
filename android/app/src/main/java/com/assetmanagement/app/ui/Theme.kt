package com.assetmanagement.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import java.text.NumberFormat
import java.util.Locale

// The web's purple palette (src/app/globals.css).
object Palette {
    val Brand = Color(0xFF7544B5)
    val BrandDeep = Color(0xFF54296F)
    val BrandDeeper = Color(0xFF48235F)
    val Accent = Color(0xFFEDE7F6)
    val Background = Color(0xFFFAF9F7)
    val Surface = Color.White
    val SurfaceMuted = Color(0xFFF5F2F7)
    val Border = Color(0xFFE5E2EA)
    val Divider = Color(0xFFF0EDF3)
    val Text = Color(0xFF21182C)
    val Text2 = Color(0xFF746A7D)
    val Text3 = Color(0xFF948B9C)
    val Positive = Color(0xFF247A5A)
    val PositiveBg = Color(0xFFE3F1EA)
    val Negative = Color(0xFFC65359)
    val Warning = Color(0xFFA46A27)
    val WarningBg = Color(0xFFFBEFDF)
    val WarningText = Color(0xFF7B4E19)
    /** Korean market convention: a gain is red, a loss blue. */
    val Gain = Color(0xFFD23F3F)
    val Loss = Color(0xFF2F6BD9)
}

private val colors = lightColorScheme(
    primary = Palette.Brand,
    onPrimary = Color.White,
    primaryContainer = Palette.Accent,
    onPrimaryContainer = Palette.Brand,
    secondary = Palette.BrandDeep,
    background = Palette.Background,
    onBackground = Palette.Text,
    surface = Palette.Surface,
    onSurface = Palette.Text,
    surfaceVariant = Palette.SurfaceMuted,
    onSurfaceVariant = Palette.Text2,
    outline = Palette.Border,
    outlineVariant = Palette.Divider,
    error = Palette.Negative,
)

private val type = Typography(
    headlineMedium = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.6).sp),
    titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.3).sp),
    bodyLarge = TextStyle(fontSize = 15.sp),
    bodyMedium = TextStyle(fontSize = 14.sp),
    bodySmall = TextStyle(fontSize = 12.5.sp, color = Palette.Text2),
    labelSmall = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.SemiBold),
)

@Composable
fun AssetTheme(content: @Composable () -> Unit) = MaterialTheme(colorScheme = colors, typography = type, content = content)

private val number = NumberFormat.getNumberInstance(Locale.KOREA)

/** ₩12,000 */
fun won(amount: Long): String = "₩" + number.format(amount)
fun won(amount: String): String = amount.toLongOrNull()?.let(::won) ?: amount
/** +₩12,000 / -₩12,000 */
fun signedWon(amount: Long): String = (if (amount > 0) "+" else if (amount < 0) "-" else "") + won(kotlin.math.abs(amount))
/** 12,000원 (amount without the ₩ sign, for sentences) */
fun wonText(amount: Long): String = number.format(amount) + "원"
