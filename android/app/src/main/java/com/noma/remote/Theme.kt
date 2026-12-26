package com.noma.remote

import android.graphics.Color as AndroidColor
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.Color
import org.json.JSONObject

data class AppColors(
    val isDark: Boolean,
    val accentName: String,
    val background: Color,
    val surface: Color,
    val surfaceAlt: Color,
    val text: Color,
    val muted: Color,
    val primary: Color,
    val onPrimary: Color,
    val border: Color,
    val error: Color,
    val success: Color,
    val warn: Color,
    val scheme: ColorScheme
)

fun accentColor(name: String, dark: Boolean): Color = when (name) {
    "blue" -> if (dark) Color(0xFF74A4F5) else Color(0xFF2E66D0)
    "green" -> if (dark) Color(0xFF83C58F) else Color(0xFF2E7D4F)
    "purple" -> if (dark) Color(0xFFB7A1F2) else Color(0xFF6748C0)
    "red" -> if (dark) Color(0xFFE78787) else Color(0xFFB93A30)
    "teal" -> if (dark) Color(0xFF68C8C0) else Color(0xFF1F7A73)
    "copper" -> if (dark) Color(0xFFD9955B) else Color(0xFF99561A)
    else -> if (dark) Color(0xFFD9955B) else Color(0xFF99561A)
}

private fun schemeFor(
    dark: Boolean,
    primary: Color,
    onPrimary: Color,
    background: Color,
    surface: Color,
    surfaceAlt: Color,
    text: Color,
    muted: Color,
    border: Color,
    error: Color
): ColorScheme = if (dark) {
    darkColorScheme(
        primary = primary,
        onPrimary = onPrimary,
        background = background,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surfaceAlt,
        onSurfaceVariant = muted,
        outline = border,
        error = error,
        onError = Color(0xFF200A08)
    )
} else {
    lightColorScheme(
        primary = primary,
        onPrimary = onPrimary,
        background = background,
        onBackground = text,
        surface = surface,
        onSurface = text,
        surfaceVariant = surfaceAlt,
        onSurfaceVariant = muted,
        outline = border,
        error = error,
        onError = Color.White
    )
}

fun buildColors(dark: Boolean, accent: String): AppColors {
    val primary = accentColor(accent, dark)
    val background = if (dark) Color(0xFF0F1211) else Color(0xFFF4F2EE)
    val surface = if (dark) Color(0xFF191D1C) else Color(0xFFFFFFFF)
    val surfaceAlt = if (dark) Color(0xFF222726) else Color(0xFFEAE7E0)
    val text = if (dark) Color(0xFFEBEFED) else Color(0xFF191C1B)
    val muted = if (dark) Color(0xFF9BA4A1) else Color(0xFF5D6562)
    val border = if (dark) Color(0xFF303735) else Color(0xFFD6D1C8)
    val onPrimary = if (dark) Color(0xFF0E1211) else Color(0xFFFFFFFF)
    val error = if (dark) Color(0xFFF08A80) else Color(0xFFB3261E)
    val success = if (dark) Color(0xFF7FC08A) else Color(0xFF2E7D4F)
    val warn = if (dark) Color(0xFFDCB064) else Color(0xFF8A5E14)
    val scheme = schemeFor(dark, primary, onPrimary, background, surface, surfaceAlt, text, muted, border, error)
    return AppColors(dark, accent, background, surface, surfaceAlt, text, muted, primary, onPrimary, border, error, success, warn, scheme)
}

fun parseHexColor(value: String?, fallback: Color): Color {
    if (value.isNullOrBlank()) return fallback
    val hex = value.trim()
    if (!hex.startsWith("#") || hex.length < 7) return fallback
    return try {
        Color(AndroidColor.parseColor(hex.substring(0, 7)))
    } catch (e: Exception) {
        fallback
    }
}

/** Builds the phone colors from the appearance JSON that the desktop sends. Returns null when the data is missing. */
fun appearanceColors(json: JSONObject?): AppColors? {
    val c = json?.optJSONObject("colors") ?: return null
    val dark = json.optBoolean("dark", true)
    val accent = json.optString("accent", "copper").ifEmpty { "copper" }
    val fallback = buildColors(dark, accent)
    val background = parseHexColor(c.optString("background", ""), fallback.background)
    val surface = parseHexColor(c.optString("surface", ""), fallback.surface)
    val surfaceAlt = parseHexColor(c.optString("surfaceAlt", ""), fallback.surfaceAlt)
    val text = parseHexColor(c.optString("text", ""), fallback.text)
    val muted = parseHexColor(c.optString("muted", ""), fallback.muted)
    val border = parseHexColor(c.optString("border", ""), fallback.border)
    val primary = parseHexColor(c.optString("primary", ""), fallback.primary)
    val onPrimary = parseHexColor(c.optString("onPrimary", ""), fallback.onPrimary)
    val error = parseHexColor(c.optString("error", ""), fallback.error)
    val success = parseHexColor(c.optString("success", ""), fallback.success)
    val warn = parseHexColor(c.optString("warn", ""), fallback.warn)
    val scheme = schemeFor(dark, primary, onPrimary, background, surface, surfaceAlt, text, muted, border, error)
    return AppColors(dark, accent, background, surface, surfaceAlt, text, muted, primary, onPrimary, border, error, success, warn, scheme)
}

val LocalColors = compositionLocalOf { buildColors(true, "copper") }

fun statusColor(status: String, c: AppColors): Color = when (status) {
    "online" -> c.success
    "starting", "stopping" -> c.warn
    "crashed", "install_failed" -> c.error
    "installing" -> c.primary
    else -> c.muted
}

fun statusText(status: String): String = when (status) {
    "online" -> "Running"
    "starting" -> "Starting"
    "stopping" -> "Stopping"
    "stopped" -> "Stopped"
    "crashed" -> "Crashed"
    "installing" -> "Installing"
    "install_failed" -> "Install failed"
    else -> status.replaceFirstChar { it.uppercase() }
}
