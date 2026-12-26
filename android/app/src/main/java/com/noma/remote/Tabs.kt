package com.noma.remote

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * The desktop sidebar tabs, in the same order and with the same names:
 * Dashboard, Servers, then the selected server tabs, then Settings.
 * shortLabel is the small label under the bottom bar icon.
 */
enum class Tab(val label: String, val shortLabel: String) {
    Dashboard("Dashboard", "Dashboard"),
    Servers("Servers", "Servers"),
    Overview("Overview", "Overview"),
    Console("Console", "Console"),
    Players("Players", "Players"),
    Configuration("Configuration", "Config"),
    Mods("Mods", "Mods"),
    Plugins("Plugins", "Plugins"),
    Backups("Backups", "Backups"),
    Schedules("Schedules", "Schedules"),
    Monitoring("Monitoring", "Monitoring"),
    Health("Health & diagnostics", "Health"),
    Files("Files", "Files"),
    Worlds("Worlds", "Worlds"),
    Network("Network & sharing", "Network"),
    External("External access", "External"),
    Settings("Settings", "Settings");

    val needsServer: Boolean
        get() = this >= Overview && this <= External
}

@Composable
fun TabIcon(tab: Tab, color: Color, size: Dp = 22.dp) {
    Canvas(modifier = Modifier.size(size)) {
        val u = this.size.minDimension / 24f
        val sw = 1.7f * u
        fun ln(x1: Float, y1: Float, x2: Float, y2: Float) =
            drawLine(color, Offset(x1 * u, y1 * u), Offset(x2 * u, y2 * u), strokeWidth = sw, cap = StrokeCap.Round)
        fun box(x: Float, y: Float, w: Float, h: Float) =
            drawRect(color, Offset(x * u, y * u), Size(w * u, h * u), style = Stroke(sw))
        fun circ(cx: Float, cy: Float, r: Float) =
            drawCircle(color, r * u, Offset(cx * u, cy * u), style = Stroke(sw))
        when (tab) {
            Tab.Dashboard -> {
                box(4f, 4f, 6f, 7f); box(14f, 4f, 6f, 4f); box(14f, 11f, 6f, 9f); box(4f, 14f, 6f, 6f)
            }
            Tab.Servers -> {
                box(4f, 5f, 16f, 5f); box(4f, 14f, 16f, 5f)
                ln(7f, 7.5f, 8f, 7.5f); ln(7f, 16.5f, 8f, 16.5f)
            }
            Tab.Overview -> {
                circ(12f, 12f, 8f); ln(12f, 8f, 12f, 12f); ln(12f, 12f, 15f, 14f)
            }
            Tab.Console -> {
                box(4f, 4f, 16f, 16f); ln(8f, 9f, 11f, 12f); ln(11f, 12f, 8f, 15f); ln(13f, 15f, 16f, 15f)
            }
            Tab.Players -> {
                circ(9f, 8f, 3f)
                drawArc(color, startAngle = 190f, sweepAngle = 160f, useCenter = false, topLeft = Offset(3f * u, 11f * u), size = Size(12f * u, 10f * u), style = Stroke(sw))
                ln(17f, 9f, 18f, 9f)
            }
            Tab.Configuration -> {
                ln(4f, 7f, 20f, 7f); ln(4f, 12f, 20f, 12f); ln(4f, 17f, 20f, 17f)
                drawCircle(color, 2.2f * u, Offset(15f * u, 7f * u))
                drawCircle(color, 2.2f * u, Offset(8f * u, 12f * u))
                drawCircle(color, 2.2f * u, Offset(13f * u, 17f * u))
            }
            Tab.Mods -> {
                ln(12f, 4f, 20f, 8.5f); ln(20f, 8.5f, 20f, 15.5f); ln(20f, 15.5f, 12f, 20f)
                ln(12f, 20f, 4f, 15.5f); ln(4f, 15.5f, 4f, 8.5f); ln(4f, 8.5f, 12f, 4f)
                ln(12f, 12f, 20f, 8.5f); ln(12f, 12f, 12f, 20f); ln(12f, 12f, 4f, 8.5f)
            }
            Tab.Plugins -> {
                ln(9f, 4f, 9f, 8f); ln(15f, 4f, 15f, 8f)
                drawArc(color, startAngle = 180f, sweepAngle = 180f, useCenter = false, topLeft = Offset(6f * u, 6f * u), size = Size(12f * u, 8f * u), style = Stroke(sw))
                ln(6f, 8f, 6f, 17f); ln(18f, 8f, 18f, 17f); ln(6f, 17f, 18f, 17f)
            }
            Tab.Backups -> {
                box(4f, 4f, 16f, 4f); ln(6f, 8f, 6f, 20f); ln(18f, 8f, 18f, 20f); ln(6f, 20f, 18f, 20f); ln(10f, 13f, 14f, 13f)
            }
            Tab.Schedules -> {
                circ(12f, 12f, 8f); ln(12f, 7f, 12f, 12f); ln(12f, 12f, 15.5f, 14f)
            }
            Tab.Monitoring -> {
                ln(3f, 12f, 7f, 12f); ln(7f, 12f, 10f, 5f); ln(10f, 5f, 14f, 19f); ln(14f, 19f, 17f, 12f); ln(17f, 12f, 21f, 12f)
            }
            Tab.Health -> {
                ln(12f, 4f, 19f, 7f); ln(19f, 7f, 19f, 12f); ln(19f, 12f, 12f, 20f)
                ln(12f, 4f, 5f, 7f); ln(5f, 7f, 5f, 12f); ln(5f, 12f, 12f, 20f)
                ln(9f, 12f, 11f, 14f); ln(11f, 14f, 15f, 10f)
            }
            Tab.Files -> {
                ln(4f, 7f, 4f, 18f); ln(4f, 18f, 20f, 18f); ln(20f, 18f, 20f, 9f); ln(20f, 9f, 11f, 9f); ln(11f, 9f, 9f, 6f); ln(9f, 6f, 4f, 6f); ln(4f, 6f, 4f, 7f)
            }
            Tab.Worlds -> {
                circ(12f, 12f, 8f); ln(4f, 12f, 20f, 12f)
                drawArc(color, startAngle = 0f, sweepAngle = 360f, useCenter = false, topLeft = Offset(8f * u, 4f * u), size = Size(8f * u, 16f * u), style = Stroke(sw))
            }
            Tab.Network -> {
                box(9f, 4f, 6f, 4f); box(3f, 16f, 6f, 4f); box(15f, 16f, 6f, 4f)
                ln(12f, 8f, 12f, 12f); ln(6f, 16f, 6f, 13f); ln(18f, 16f, 18f, 13f); ln(6f, 13f, 18f, 13f)
            }
            Tab.External -> {
                ln(12f, 4f, 18f, 10f); ln(18f, 10f, 18f, 4f); ln(18f, 10f, 12f, 10f)
                ln(12f, 20f, 5f, 13f); ln(5f, 13f, 5f, 20f); ln(5f, 20f, 12f, 20f)
            }
            Tab.Settings -> {
                circ(12f, 12f, 3.5f); circ(12f, 12f, 8f)
                ln(12f, 2.5f, 12f, 5f); ln(12f, 19f, 12f, 21.5f); ln(2.5f, 12f, 5f, 12f); ln(19f, 12f, 21.5f, 12f)
            }
        }
    }
}

@Composable
fun StatusDot(status: String, size: Dp = 10.dp) {
    val c = LocalColors.current
    Box(modifier = Modifier.size(size).clip(CircleShape).background(statusColor(status, c)))
}

@Composable
fun NomaTopBar(
    selected: ServerInfo?,
    onPickServer: () -> Unit,
    onRefresh: () -> Unit,
    refreshing: Boolean
) {
    val c = LocalColors.current
    Surface(color = c.surface, modifier = Modifier.fillMaxWidth().statusBarsPadding()) {
        Column {
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable(onClick = onPickServer).padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    StatusDot(selected?.status ?: "stopped", 12.dp)
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            selected?.name ?: "Noma Remote",
                            color = c.text,
                            fontSize = 17.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            if (selected != null) {
                                val pm = selected.playersMax
                                val players = if (pm != null && pm > 0) "${selected.playersOnline.size}/$pm players" else "${selected.playersOnline.size} players"
                                "${serverTypeLabel(selected.type)} ${selected.version} · port ${selected.port} · $players"
                            } else {
                                "No server selected"
                            },
                            color = c.muted,
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                TextButton(onClick = onRefresh, enabled = !refreshing) {
                    Text(if (refreshing) "Loading" else "Refresh", color = if (refreshing) c.muted else c.primary, fontSize = 14.sp)
                }
            }
            Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(c.border))
        }
    }
}

@Composable
fun BottomTabBar(current: Tab, onSelect: (Tab) -> Unit) {
    val c = LocalColors.current
    val tabs = Tab.values().toList()
    val state = rememberLazyListState()
    LaunchedEffect(current) {
        state.animateScrollToItem(tabs.indexOf(current).coerceAtLeast(0))
    }
    Surface(color = c.surface, modifier = Modifier.fillMaxWidth().navigationBarsPadding()) {
        Column {
            Box(modifier = Modifier.fillMaxWidth().height(1.dp).background(c.border))
            LazyRow(
                state = state,
                modifier = Modifier.fillMaxWidth().height(72.dp),
                contentPadding = PaddingValues(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                items(tabs, key = { it.name }) { item ->
                    val selected = item == current
                    val bg = if (selected) c.primary.copy(alpha = if (c.isDark) 0.22f else 0.14f) else Color.Transparent
                    Column(
                        modifier = Modifier
                            .padding(horizontal = 2.dp)
                            .width(82.dp)
                            .height(60.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(bg)
                            .clickable { onSelect(item) }
                            .padding(horizontal = 2.dp, vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center
                    ) {
                        TabIcon(item, if (selected) c.primary else c.muted, 22.dp)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            item.shortLabel,
                            fontSize = 10.sp,
                            lineHeight = 11.sp,
                            color = if (selected) c.primary else c.muted,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                            textAlign = TextAlign.Center,
                            maxLines = 2
                        )
                    }
                }
            }
        }
    }
}
