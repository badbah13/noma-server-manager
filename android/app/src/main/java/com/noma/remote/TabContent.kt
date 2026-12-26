package com.noma.remote

import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

// ------------------------------------------------------------------ formatting

private fun fmtBytes(bytes: Long?): String {
    if (bytes == null || bytes < 0) return "—"
    if (bytes < 1024) return "$bytes B"
    val kb = bytes / 1024.0
    if (kb < 1024) return String.format(Locale.US, "%.0f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024) return String.format(Locale.US, "%.1f MB", mb)
    return String.format(Locale.US, "%.2f GB", mb / 1024.0)
}

private fun fmtDuration(sec: Long?): String {
    if (sec == null || sec < 0) return "—"
    val d = sec / 86400
    val h = (sec % 86400) / 3600
    val m = (sec % 3600) / 60
    val s = sec % 60
    return when {
        d > 0 -> "${d}d ${h}h"
        h > 0 -> "${h}h ${m}m"
        m > 0 -> "${m}m ${s}s"
        else -> "${s}s"
    }
}

private fun fmtIso(iso: String?): String {
    if (iso.isNullOrEmpty()) return "—"
    return iso.replace("T", " ").take(16)
}

private fun fmtTime(ts: Long): String = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date(ts))

private fun fmtDateTime(ts: Long): String = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(ts))

private fun num(value: Double?, pattern: String = "%.1f"): String =
    if (value == null) "—" else String.format(Locale.US, pattern, value)

// ------------------------------------------------------------------ shared UI

@Composable
fun PageHead(title: String, subtitle: String? = null) {
    val c = LocalColors.current
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(title, color = c.text, fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
        if (subtitle != null) {
            Spacer(Modifier.height(4.dp))
            Text(subtitle, color = c.muted, fontSize = 13.sp, lineHeight = 18.sp)
        }
    }
}

@Composable
fun CardBox(title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    val c = LocalColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = c.surface,
        border = BorderStroke(1.dp, c.border)
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            if (title != null) {
                Text(title, color = c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
            }
            content()
        }
    }
}

@Composable
fun Pill(text: String, color: Color) {
    Surface(shape = RoundedCornerShape(999.dp), color = color.copy(alpha = 0.18f)) {
        Text(
            text,
            color = color,
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 3.dp)
        )
    }
}

@Composable
fun DataRow(label: String, value: String, valueColor: Color? = null) {
    val c = LocalColors.current
    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.Top) {
        Text(label, color = c.muted, fontSize = 13.sp, modifier = Modifier.weight(0.42f))
        Spacer(Modifier.width(8.dp))
        Text(value, color = valueColor ?: c.text, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.weight(0.58f))
    }
}

@Composable
fun StatTile(label: String, value: String, modifier: Modifier = Modifier, valueColor: Color? = null) {
    val c = LocalColors.current
    Surface(modifier = modifier, shape = RoundedCornerShape(10.dp), color = c.surfaceAlt) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
            Text(label, color = c.muted, fontSize = 11.sp)
            Spacer(Modifier.height(2.dp))
            Text(value, color = valueColor ?: c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

@Composable
fun PcOnlyNote(text: String) {
    val c = LocalColors.current
    Surface(modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), color = c.surfaceAlt) {
        Text(text, color = c.muted, fontSize = 12.sp, lineHeight = 17.sp, modifier = Modifier.padding(12.dp))
    }
}

@Composable
fun ErrorLine(message: String?) {
    if (message == null) return
    val c = LocalColors.current
    Surface(modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), color = c.error.copy(alpha = 0.14f)) {
        Text(message, color = c.error, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.padding(12.dp))
    }
}

@Composable
fun EmptyCard(text: String) {
    val c = LocalColors.current
    CardBox {
        Text(text, color = c.muted, fontSize = 13.sp, lineHeight = 19.sp)
    }
}

@Composable
fun LoadingRow(label: String) {
    val c = LocalColors.current
    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(modifier = Modifier.width(20.dp).height(20.dp), strokeWidth = 2.dp, color = c.primary)
        Spacer(Modifier.width(10.dp))
        Text(label, color = c.muted, fontSize = 13.sp)
    }
}

// ------------------------------------------------------------------ servers

@Composable
private fun ServerCard(
    server: ServerInfo,
    busy: Boolean,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onRestart: () -> Unit,
    onOverview: (() -> Unit)? = null
) {
    val c = LocalColors.current
    val running = server.status == "online" || server.status == "starting" || server.status == "stopping"
    CardBox {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusDot(server.status, 11.dp)
            Spacer(Modifier.width(9.dp))
            Text(
                server.name,
                color = c.text,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            Pill(statusText(server.status), statusColor(server.status, c))
        }
        Spacer(Modifier.height(6.dp))
        Text(
            "${serverTypeLabel(server.type)} ${server.version} · port ${server.port}" + if (server.updateAvailable) " · update available" else "",
            color = c.muted,
            fontSize = 12.sp
        )
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val pm = server.playersMax
            StatTile("Players", "${server.playersOnline.size}${if (pm != null && pm > 0) "/$pm" else ""}", Modifier.weight(1f))
            StatTile("RAM", if (server.ramMb != null) "${server.ramMb.roundToInt()} MB" else "—", Modifier.weight(1f))
            StatTile("Uptime", if (server.status == "online" || server.status == "starting") fmtDuration(server.uptimeSeconds) else "—", Modifier.weight(1f))
        }
        if (server.lastError != null) {
            Spacer(Modifier.height(8.dp))
            Text(server.lastError, color = c.error, fontSize = 12.sp, lineHeight = 17.sp)
        }
        if (server.crash != null) {
            Spacer(Modifier.height(8.dp))
            Text("Stopped unexpectedly: ${server.crash}", color = c.error, fontSize = 12.sp, lineHeight = 17.sp)
        }
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (running) {
                Button(
                    onClick = onStop,
                    enabled = !busy,
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp),
                    modifier = Modifier.weight(1f).height(44.dp)
                ) { Text(if (busy) "Working..." else "Stop", fontSize = 14.sp) }
                OutlinedButton(
                    onClick = onRestart,
                    enabled = !busy && server.status == "online",
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp),
                    modifier = Modifier.weight(1f).height(44.dp)
                ) { Text("Restart", fontSize = 14.sp) }
            } else {
                Button(
                    onClick = onStart,
                    enabled = !busy && server.installed && server.status != "installing",
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp),
                    modifier = Modifier.weight(1f).height(44.dp)
                ) { Text(if (busy) "Starting..." else "Start", fontSize = 14.sp) }
            }
        }
        if (onOverview != null) {
            Spacer(Modifier.height(4.dp))
            TextButton(onClick = onOverview, modifier = Modifier.fillMaxWidth().height(40.dp)) {
                Text("Open overview", color = c.primary, fontSize = 13.sp)
            }
        }
    }
}

@Composable
fun DashboardTab(
    servers: List<ServerInfo>,
    loading: Boolean,
    error: String?,
    actionBusyId: String?,
    onStart: (String) -> Unit,
    onStop: (String) -> Unit,
    onRestart: (String) -> Unit,
    onSelectOverview: (String) -> Unit
) {
    PageHead("Dashboard", "Live status of all servers on this computer.")
    ErrorLine(error)
    if (loading && servers.isEmpty()) LoadingRow("Loading servers...")
    if (servers.isEmpty() && !loading) {
        EmptyCard("No servers found on the desktop yet. Create or import a server in Noma on the PC.")
    }
    servers.forEach { server ->
        ServerCard(
            server = server,
            busy = actionBusyId == server.id,
            onStart = { onStart(server.id) },
            onStop = { onStop(server.id) },
            onRestart = { onRestart(server.id) },
            onOverview = if (server.installed) ({ onSelectOverview(server.id) }) else null
        )
    }
    PcOnlyNote("Creating, importing, installing and deleting servers is only on the PC.")
}

@Composable
fun ServersTab(
    servers: List<ServerInfo>,
    loading: Boolean,
    error: String?,
    actionBusyId: String?,
    onStart: (String) -> Unit,
    onStop: (String) -> Unit,
    onRestart: (String) -> Unit,
    onSelectOverview: (String) -> Unit
) {
    PageHead("Servers", "All servers on the desktop. Start, stop and check them from the phone.")
    ErrorLine(error)
    if (loading && servers.isEmpty()) LoadingRow("Loading servers...")
    if (servers.isEmpty() && !loading) EmptyCard("No servers found on the desktop yet.")
    servers.forEach { server ->
        ServerCard(
            server = server,
            busy = actionBusyId == server.id,
            onStart = { onStart(server.id) },
            onStop = { onStop(server.id) },
            onRestart = { onRestart(server.id) },
            onOverview = { onSelectOverview(server.id) }
        )
    }
}

// ------------------------------------------------------------------ Overview

@Composable
fun OverviewTab(
    data: JSONObject?,
    selected: ServerInfo?,
    loading: Boolean,
    error: String?,
    actionBusy: Boolean,
    onStart: () -> Unit,
    onStop: () -> Unit,
    onRestart: () -> Unit
) {
    val c = LocalColors.current
    PageHead("Overview", "Real status of the selected server from the desktop.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Loading overview...")
    if (data == null) return
    val server = data.optJSONObject("server")
    val runtime = data.optJSONObject("runtime")
    val status = runtime?.optString("status", selected?.status ?: "stopped") ?: (selected?.status ?: "stopped")
    val running = status == "online" || status == "starting" || status == "stopping"
    val name = server?.optString("name", selected?.name ?: "Server") ?: (selected?.name ?: "Server")
    val type = server?.optString("type", selected?.type ?: "") ?: ""
    val version = server?.optString("version", selected?.version ?: "") ?: ""
    val port = server?.optInt("port", selected?.port ?: 0) ?: 0
    val installed = server?.optBoolean("installed", selected?.installed ?: false) ?: false
    val eula = server?.optBoolean("eulaAccepted", true) ?: true

    CardBox {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusDot(status, 12.dp)
            Spacer(Modifier.width(9.dp))
            Text(name, color = c.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Pill(statusText(status), statusColor(status, c))
        }
        Spacer(Modifier.height(6.dp))
        Text("${serverTypeLabel(type)} $version · port $port · Java ${server?.optInt("javaMajor", 0)?.takeIf { it > 0 } ?: "?"}", color = c.muted, fontSize = 12.sp)
        if (!eula) {
            Spacer(Modifier.height(8.dp))
            Text("The Minecraft EULA is not accepted. Accept it on the PC before this server can start.", color = c.warn, fontSize = 12.sp, lineHeight = 17.sp)
        }
        if (runtime?.optNullableString("lastError") != null) {
            Spacer(Modifier.height(8.dp))
            Text(runtime.optNullableString("lastError") ?: "", color = c.error, fontSize = 12.sp, lineHeight = 17.sp)
        }
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (running) {
                Button(onClick = onStop, enabled = !actionBusy, shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 10.dp), modifier = Modifier.weight(1f).height(44.dp)) {
                    Text(if (actionBusy) "Working..." else "Stop", fontSize = 14.sp)
                }
                OutlinedButton(onClick = onRestart, enabled = !actionBusy && status == "online", shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 10.dp), modifier = Modifier.weight(1f).height(44.dp)) {
                    Text("Restart", fontSize = 14.sp)
                }
            } else {
                Button(onClick = onStart, enabled = !actionBusy && installed && status != "installing", shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 10.dp), modifier = Modifier.weight(1f).height(44.dp)) {
                    Text(if (actionBusy) "Starting..." else "Start", fontSize = 14.sp)
                }
            }
        }
    }

    val playersArr = runtime?.optJSONArray("playersOnline")
    val players = playersArr?.length() ?: 0
    val maxPlayers = runtime?.optNullableInt("playersMax")
    val ram = runtime?.optNullableDouble("ramMb")
    val limit = server?.optInt("memoryMb", 0) ?: 0
    val cpu = runtime?.optNullableDouble("cpuPercent")
    val tps = runtime?.optNullableDouble("tps")
    CardBox("Live values") {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatTile("Players", "$players${if (maxPlayers != null && maxPlayers > 0) "/$maxPlayers" else ""}", Modifier.weight(1f))
            StatTile("TPS", if (tps != null) String.format(Locale.US, "%.1f", tps) else "—", Modifier.weight(1f))
            StatTile("CPU", if (cpu != null) String.format(Locale.US, "%.1f%%", cpu) else "—", Modifier.weight(1f))
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatTile("RAM", if (ram != null) "${ram.roundToInt()} MB" else "—", Modifier.weight(1f))
            StatTile("Limit", if (limit > 0) "$limit MB" else "—", Modifier.weight(1f))
            StatTile("Uptime", if (running) fmtDuration(runtime?.optNullableLong("uptimeSeconds")) else "—", Modifier.weight(1f))
        }
    }

    val health = data.optJSONObject("health")
    if (health != null) {
        CardBox("Health summary") {
            DataRow("OK checks", "${health.optInt("ok", 0)} of ${health.optInt("total", 0)}", c.success)
            DataRow("Warnings", "${health.optInt("warn", 0)}", if (health.optInt("warn", 0) > 0) c.warn else c.text)
            DataRow("Errors", "${health.optInt("error", 0)}", if (health.optInt("error", 0) > 0) c.error else c.text)
            DataRow("Restarts", "${server?.optInt("restartCount", 0) ?: 0}")
            DataRow("Crashes", "${server?.optInt("crashCount", 0) ?: 0}")
        }
    }

    val activity = data.optJSONArray("activity")
    CardBox("Recent activity") {
        if (activity == null || activity.length() == 0) {
            Text("No activity recorded for this server yet.", color = c.muted, fontSize = 13.sp)
        } else {
            for (i in 0 until activity.length()) {
                val item = activity.optJSONObject(i) ?: continue
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.Top) {
                    Text(fmtIso(item.optString("createdAt", "")), color = c.muted, fontSize = 11.sp, modifier = Modifier.width(96.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(item.optString("message", ""), color = c.text, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.weight(1f))
                }
            }
        }
    }
    PcOnlyNote("Server settings, EULA, updates and crash reports are only on the PC.")
}

// ------------------------------------------------------------------ Console

@Composable
fun ConsoleTab(
    data: JSONObject?,
    selected: ServerInfo?,
    loading: Boolean,
    error: String?,
    onSendCommand: (String, (String?) -> Unit) -> Unit
) {
    val c = LocalColors.current
    var command by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var sendError by remember { mutableStateOf<String?>(null) }
    PageHead("Console", "Real output from the Minecraft server process. Commands go to the Minecraft console only.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Loading console...")
    if (data == null) return
    val running = data.optBoolean("running", false)
    val lines = data.optJSONArray("lines")
    val logScroll = rememberScrollState()
    val lineCount = lines?.length() ?: 0
    val lastLineTs = if (lines != null && lines.length() > 0) lines.optJSONObject(lines.length() - 1)?.optLong("ts", 0) ?: 0L else 0L
    LaunchedEffect(lineCount, lastLineTs) {
        kotlinx.coroutines.delay(150)
        logScroll.scrollTo(logScroll.maxValue)
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Pill(statusText(selected?.status ?: if (running) "online" else "stopped"), statusColor(selected?.status ?: if (running) "online" else "stopped", c))
        Spacer(Modifier.width(8.dp))
        Text("${lines?.length() ?: 0} lines shown", color = c.muted, fontSize = 12.sp)
    }
    if (running) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = command,
                onValueChange = { command = it },
                singleLine = true,
                enabled = !sending,
                placeholder = { Text("Minecraft command, e.g. list", fontSize = 13.sp) },
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = {
                    val cmd = command.trim()
                    if (cmd.isEmpty() || sending) return@Button
                    sending = true
                    sendError = null
                    onSendCommand(cmd) { err ->
                        sending = false
                        sendError = err
                        if (err == null) command = ""
                    }
                },
                enabled = !sending && command.trim().isNotEmpty(),
                shape = RoundedCornerShape(12.dp),
                contentPadding = PaddingValues(horizontal = 14.dp),
                modifier = Modifier.height(52.dp)
            ) { Text(if (sending) "Sending" else "Send", fontSize = 14.sp) }
        }
        ErrorLine(sendError)
    } else {
        PcOnlyNote("The server is offline. Start it to send Minecraft commands. Sending commands from the phone works only while the server is running.")
    }
    Surface(modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp), color = c.surfaceAlt, border = BorderStroke(1.dp, c.border)) {
        Column(modifier = Modifier.fillMaxWidth().height(340.dp).verticalScroll(logScroll).padding(12.dp)) {
            if (lines == null || lines.length() == 0) {
                Text("No console output yet. Start the server on the PC or from Servers to see output.", color = c.muted, fontSize = 13.sp, lineHeight = 18.sp)
            } else {
                val start = maxOf(0, lines.length() - 120)
                for (i in start until lines.length()) {
                    val line = lines.optJSONObject(i) ?: continue
                    val level = line.optString("level", "info")
                    val color = when (level) {
                        "error" -> c.error
                        "warn" -> c.warn
                        "chat" -> c.primary
                        "command" -> c.success
                        else -> c.text
                    }
                    Text(
                        "${fmtTime(line.optLong("ts", 0))}  ${line.optString("text", "")}",
                        color = color,
                        fontSize = 11.sp,
                        lineHeight = 15.sp,
                        fontFamily = FontFamily.Monospace,
                        modifier = Modifier.padding(vertical = 1.dp)
                    )
                }
            }
        }
    }
    if (running) {
        PcOnlyNote("Clearing the console display is only on the PC. Sending commands is done by the desktop service for the selected server.")
    }
}

// ------------------------------------------------------------------ Players

private enum class PlayerDialog { None, Ban, Kick, Give, Inventory, Delete }

@Composable
private fun MiniButton(text: String, color: Color, enabled: Boolean, onClick: () -> Unit) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(9.dp),
        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
        border = BorderStroke(1.dp, color.copy(alpha = if (enabled) 0.6f else 0.25f)),
        modifier = Modifier.height(34.dp)
    ) {
        Text(text, color = if (enabled) color else color.copy(alpha = 0.4f), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
fun PlayersTab(
    data: JSONObject?,
    selected: ServerInfo?,
    loading: Boolean,
    error: String?,
    client: RemoteClient?,
    onReload: () -> Unit
) {
    val c = LocalColors.current
    val handler = remember { Handler(Looper.getMainLooper()) }
    val serverId = selected?.id
    val running = selected?.status == "online" || selected?.status == "starting"
    val anyRunning = running || selected?.status == "stopping"
    var dialog by remember { mutableStateOf(PlayerDialog.None) }
    var dialogPlayer by remember { mutableStateOf("") }
    var reason by remember { mutableStateOf("") }
    var giveItem by remember { mutableStateOf("minecraft:diamond") }
    var giveCount by remember { mutableStateOf("1") }
    var giveTarget by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var inventory by remember { mutableStateOf<JSONObject?>(null) }
    var invRunning by remember { mutableStateOf(false) }
    var invMessage by remember { mutableStateOf<String?>(null) }
    var invLoading by remember { mutableStateOf(false) }
    var editIndex by remember { mutableStateOf<Int?>(null) }
    var editItem by remember { mutableStateOf("") }
    var editCount by remember { mutableStateOf("") }
    var clearIndex by remember { mutableStateOf<Int?>(null) }

    fun post(path: String, body: JSONObject, onDone: (JSONObject) -> Unit) {
        val cl = client
        if (cl == null) {
            actionError = "Not connected to the desktop."
            return
        }
        busy = true
        actionError = null
        Thread {
            val res = cl.post(path, body, 15_000)
            handler.post {
                busy = false
                if (res.error != null || res.json == null) {
                    actionError = res.error ?: "The desktop sent an empty reply."
                } else {
                    onDone(res.json)
                }
            }
        }.start()
    }

    fun runAction(action: String, name: String, extra: JSONObject.() -> Unit = {}) {
        val id = serverId ?: return
        val body = JSONObject().put("action", action).put("name", name)
        body.extra()
        post("/remote/servers/$id/players/action", body) { json ->
            val reply = json.optString("reply", "")
            notice = if (reply.isNotEmpty()) "Server reply: $reply" else json.optString("message", "Command sent: ${json.optString("command", "")}")
            dialog = PlayerDialog.None
            onReload()
        }
    }

    fun loadInventory(name: String) {
        val id = serverId ?: return
        inventory = null
        invMessage = null
        editIndex = null
        clearIndex = null
        invLoading = true
        post("/remote/servers/$id/players/inventory", JSONObject().put("name", name)) { json ->
            invLoading = false
            inventory = json
            invRunning = json.optBoolean("running", false)
        }
    }

    fun editSlot(name: String, index: Int, itemId: String?, count: Int?, clear: Boolean) {
        val id = serverId ?: return
        val body = JSONObject().put("name", name).put("index", index)
        if (clear) body.put("clear", true)
        if (itemId != null) body.put("itemId", itemId)
        if (count != null) body.put("count", count)
        post("/remote/servers/$id/players/inventory/edit", body) { json ->
            invRunning = false
            inventory = JSONObject().put("slots", json.optJSONArray("slots") ?: JSONArray()).put("filePath", inventory?.optString("filePath", "") ?: "")
            invMessage = json.optString("message", "Inventory saved.")
            notice = invMessage
            editIndex = null
            clearIndex = null
            onReload()
        }
    }

    fun deleteData(name: String) {
        val id = serverId ?: return
        post("/remote/servers/$id/players/delete", JSONObject().put("name", name).put("confirm", true)) { json ->
            notice = json.optString("message", "Player data deleted.")
            dialog = PlayerDialog.None
            onReload()
        }
    }

    PageHead("Players", "Kick, ban, unban and give run on the server console. Inventory edits and player data delete change the files on the PC.")
    ErrorLine(error)
    ErrorLine(actionError)
    if (notice != null) {
        Surface(modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), color = c.success.copy(alpha = 0.14f)) {
            Text(notice ?: "", color = c.success, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.padding(12.dp))
        }
    }
    if (loading && data == null) LoadingRow("Reading player files...")
    if (data == null) return
    val online = data.optStringList("online")
    val players = data.optJSONArray("players")
    Row(verticalAlignment = Alignment.CenterVertically) {
        Pill("${online.size} online", if (online.isEmpty()) c.muted else c.success)
        Spacer(Modifier.width(8.dp))
        Text("${players?.length() ?: 0} known players", color = c.muted, fontSize = 12.sp)
    }
    if (!running) {
        PcOnlyNote("The server is offline. You can see known players from the server files. Kick, ban, unban and give need a running server. Inventory edits and player data delete need a stopped server.")
    } else {
        PcOnlyNote("Inventory edits and player data delete need the server stopped. Stop the server first, then open Inventory or Delete data.")
    }
    if (players == null || players.length() == 0) {
        EmptyCard("No known players yet. Players appear here after joining or after being added to the whitelist on the PC.")
    } else {
        for (i in 0 until players.length()) {
            val p = players.optJSONObject(i) ?: continue
            val pname = p.optString("name", "Player")
            val isOnline = p.optBoolean("online", false)
            val isBanned = p.optBoolean("banned", false)
            CardBox {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(pname, color = c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    if (isOnline) Pill("Online", c.success) else Pill("Offline", c.muted)
                }
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (p.optBoolean("op", false)) Pill("OP ${p.optNullableInt("opLevel") ?: ""}".trim(), c.primary)
                    if (p.optBoolean("whitelisted", false)) Pill("Whitelisted", c.success)
                    if (isBanned) Pill("Banned", c.error)
                }
                val lastSeen = p.optNullableString("lastSeen")
                val playtime = p.optNullableLong("playtimeSeconds")
                Spacer(Modifier.height(6.dp))
                Text(
                    "Last seen: ${fmtIso(lastSeen)} · Playtime: ${if (playtime != null) "${playtime / 3600} h" else "—"}",
                    color = c.muted,
                    fontSize = 12.sp
                )
                if (isBanned && p.optNullableString("banReason") != null) {
                    Spacer(Modifier.height(4.dp))
                    Text("Ban reason: ${p.optNullableString("banReason")}", color = c.error, fontSize = 12.sp)
                }
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (!isBanned) {
                        MiniButton("Ban", c.error, running && !busy) {
                            dialogPlayer = pname
                            reason = ""
                            dialog = PlayerDialog.Ban
                        }
                    } else {
                        MiniButton("Unban", c.primary, running && !busy) { runAction("unban", pname) }
                    }
                    if (isOnline) {
                        MiniButton("Kick", c.primary, running && !busy) {
                            dialogPlayer = pname
                            reason = ""
                            dialog = PlayerDialog.Kick
                        }
                    }
                    MiniButton("Give item", c.primary, running && !busy) {
                        dialogPlayer = pname
                        giveItem = "minecraft:diamond"
                        giveCount = "1"
                        giveTarget = pname
                        dialog = PlayerDialog.Give
                    }
                }
                Spacer(Modifier.height(6.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    MiniButton("Inventory", c.primary, !busy) {
                        dialogPlayer = pname
                        dialog = PlayerDialog.Inventory
                        loadInventory(pname)
                    }
                    MiniButton("Delete data", c.error, !busy) {
                        dialogPlayer = pname
                        dialog = PlayerDialog.Delete
                    }
                }
            }
        }
    }

    if (dialog == PlayerDialog.Ban || dialog == PlayerDialog.Kick) {
        val isBan = dialog == PlayerDialog.Ban
        AlertDialog(
            onDismissRequest = { dialog = PlayerDialog.None },
            containerColor = c.surface,
            title = { Text(if (isBan) "Ban $dialogPlayer" else "Kick $dialogPlayer", color = c.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column {
                    Text(
                        "This runs the console command ${if (isBan) "ban" else "kick"} $dialogPlayer${if (reason.trim().isNotEmpty()) " ${reason.trim()}" else ""} on the running server.",
                        color = c.muted,
                        fontSize = 13.sp,
                        lineHeight = 18.sp
                    )
                    Spacer(Modifier.height(10.dp))
                    OutlinedTextField(value = reason, onValueChange = { reason = it.take(100) }, label = { Text("Reason (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                }
            },
            confirmButton = {
                Button(
                    enabled = !busy,
                    onClick = {
                        val text = reason.trim()
                        runAction(if (isBan) "ban" else "kick", dialogPlayer) { if (text.isNotEmpty()) put("reason", text) }
                    }
                ) { Text(if (isBan) "Ban player" else "Kick player", fontSize = 13.sp) }
            },
            dismissButton = { TextButton(onClick = { dialog = PlayerDialog.None }) { Text("Cancel", color = c.muted) } }
        )
    }

    if (dialog == PlayerDialog.Give) {
        val target = giveTarget.trim().ifEmpty { dialogPlayer }
        AlertDialog(
            onDismissRequest = { dialog = PlayerDialog.None },
            containerColor = c.surface,
            title = { Text("Give an item to $dialogPlayer", color = c.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column {
                    OutlinedTextField(value = giveItem, onValueChange = { giveItem = it.take(100) }, label = { Text("Item id") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = giveCount, onValueChange = { giveCount = it.filter { ch -> ch.isDigit() }.take(4) }, label = { Text("Count") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(value = giveTarget, onValueChange = { giveTarget = it.take(16) }, label = { Text("Player name (optional target)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Spacer(Modifier.height(8.dp))
                    Text("Command: give $target ${giveItem.trim().lowercase()} ${giveCount.trim().ifEmpty { "1" }}", color = c.muted, fontSize = 11.sp)
                }
            },
            confirmButton = {
                Button(
                    enabled = !busy && giveItem.trim().isNotEmpty(),
                    onClick = {
                        val item = giveItem.trim()
                        val n = giveCount.trim().toIntOrNull() ?: 1
                        runAction("give", target) {
                            put("item", item)
                            put("count", n)
                        }
                    }
                ) { Text("Give item", fontSize = 13.sp) }
            },
            dismissButton = { TextButton(onClick = { dialog = PlayerDialog.None }) { Text("Cancel", color = c.muted) } }
        )
    }

    if (dialog == PlayerDialog.Inventory) {
        AlertDialog(
            onDismissRequest = { dialog = PlayerDialog.None },
            containerColor = c.surface,
            title = { Text("Inventory of $dialogPlayer", color = c.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column(modifier = Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
                    if (invLoading) {
                        Text("Reading player data file...", color = c.muted, fontSize = 13.sp)
                    } else {
                        if (invRunning) {
                            Text("The server is running. Stop the server first, then you can change the inventory.", color = c.warn, fontSize = 12.sp, lineHeight = 17.sp)
                            Spacer(Modifier.height(6.dp))
                        }
                        if (invMessage != null) {
                            Text(invMessage ?: "", color = c.success, fontSize = 12.sp, lineHeight = 17.sp)
                            Spacer(Modifier.height(6.dp))
                        }
                        val slots = inventory?.optJSONArray("slots")
                        if (slots == null || slots.length() == 0) {
                            Text("This player has no items in the inventory.", color = c.muted, fontSize = 13.sp)
                        } else {
                            for (j in 0 until slots.length()) {
                                val slot = slots.optJSONObject(j) ?: continue
                                val idx = slot.optInt("index", 0)
                                val slotNo = slot.optInt("slot", 0)
                                val itemId = slot.optString("id", "")
                                val count = slot.optInt("count", 0)
                                Surface(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), shape = RoundedCornerShape(10.dp), color = c.surfaceAlt) {
                                    Column(modifier = Modifier.padding(10.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Text("Slot $slotNo", color = c.text, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                            Text("x$count", color = c.muted, fontSize = 12.sp)
                                        }
                                        Text(itemId, color = c.muted, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                                        Spacer(Modifier.height(6.dp))
                                        if (editIndex == idx) {
                                            OutlinedTextField(value = editItem, onValueChange = { editItem = it.take(100) }, label = { Text("Item id") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                                            Spacer(Modifier.height(6.dp))
                                            OutlinedTextField(value = editCount, onValueChange = { editCount = it.filter { ch -> ch.isDigit() }.take(2) }, label = { Text("Count (1 to 64)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                                            Spacer(Modifier.height(6.dp))
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                MiniButton("Save", c.primary, !busy && !invRunning) { editSlot(dialogPlayer, idx, editItem.trim(), editCount.trim().toIntOrNull(), false) }
                                                MiniButton("Cancel", c.muted, !busy) { editIndex = null }
                                            }
                                        } else if (clearIndex == idx) {
                                            Text("Clear this slot? The item is removed. A backup is copied first.", color = c.warn, fontSize = 12.sp, lineHeight = 17.sp)
                                            Spacer(Modifier.height(6.dp))
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                MiniButton("Clear slot", c.error, !busy && !invRunning) { editSlot(dialogPlayer, idx, null, null, true) }
                                                MiniButton("Cancel", c.muted, !busy) { clearIndex = null }
                                            }
                                        } else {
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                MiniButton("Edit", c.primary, !busy && !invRunning) {
                                                    editIndex = idx
                                                    editItem = itemId
                                                    editCount = count.toString()
                                                    clearIndex = null
                                                }
                                                MiniButton("Clear slot", c.error, !busy && !invRunning) {
                                                    clearIndex = idx
                                                    editIndex = null
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { dialog = PlayerDialog.None; editIndex = null; clearIndex = null }) { Text("Close", color = c.primary) } }
        )
    }

    if (dialog == PlayerDialog.Delete) {
        AlertDialog(
            onDismissRequest = { dialog = PlayerDialog.None },
            containerColor = c.surface,
            title = { Text("Delete player data of $dialogPlayer", color = c.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column {
                    Text("This cannot be undone.", color = c.error, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "This deletes the player data, stats and advancements of $dialogPlayer on the PC. A backup copy is saved first in the server folder, and the backup path is shown after the delete.",
                        color = c.muted,
                        fontSize = 13.sp,
                        lineHeight = 18.sp
                    )
                    if (anyRunning) {
                        Spacer(Modifier.height(8.dp))
                        Text("The server is running. Stop the server first. The delete will be refused while the server runs.", color = c.warn, fontSize = 12.sp, lineHeight = 17.sp)
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !busy,
                    colors = ButtonDefaults.buttonColors(containerColor = c.error, contentColor = if (c.isDark) c.text else Color.White),
                    onClick = { deleteData(dialogPlayer) }
                ) { Text("Delete player data", fontSize = 13.sp) }
            },
            dismissButton = { TextButton(onClick = { dialog = PlayerDialog.None }) { Text("Cancel", color = c.muted) } }
        )
    }
}

// ------------------------------------------------------------------ Configuration

@Composable
fun ConfigurationTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Configuration", "Values from server.properties on the desktop.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Reading server.properties...")
    if (data == null) return
    CardBox("server.properties") {
        Text(
            if (data.optBoolean("eulaAccepted", true)) "Minecraft EULA: accepted" else "Minecraft EULA: not accepted",
            color = if (data.optBoolean("eulaAccepted", true)) c.success else c.warn,
            fontSize = 12.sp
        )
        Spacer(Modifier.height(8.dp))
        val entries = data.optJSONArray("entries")
        if (entries == null || entries.length() == 0) {
            Text("No settings were found in server.properties.", color = c.muted, fontSize = 13.sp)
        } else {
            for (i in 0 until entries.length()) {
                val e = entries.optJSONObject(i) ?: continue
                DataRow(e.optString("label", e.optString("key", "")), e.optString("value", "").ifEmpty { "—" })
            }
        }
    }
    PcOnlyNote("Changing configuration files and the whitelist, ops and ban lists is only on the PC.")
}

// ------------------------------------------------------------------ Mods & Plugins

@Composable
fun ContentTab(kind: String, data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    val label = if (kind == "plugins") "Plugins" else "Mods"
    val singular = if (kind == "plugins") "plugins" else "mods"
    PageHead(label, "Installed $singular from the server folder on the desktop.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Reading $singular...")
    if (data == null) return
    val supported = data.optBoolean("supported", false)
    if (!supported) {
        EmptyCard("This server type does not use $singular. Nothing to show here.")
    } else {
        val items = data.optJSONArray("items")
        if (items == null || items.length() == 0) {
            EmptyCard("No $singular are installed in this server folder.")
        } else {
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                CardBox {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(item.optString("name", item.optString("fileName", "Item")), color = c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        if (item.optBoolean("enabled", true)) Pill("Enabled", c.success) else Pill("Disabled", c.muted)
                    }
                    Spacer(Modifier.height(4.dp))
                    Text("Version ${item.optString("version", "—")} · ${fmtBytes(item.optNullableLong("sizeBytes"))}", color = c.muted, fontSize = 12.sp)
                    val desc = item.optNullableString("description")
                    if (desc != null) {
                        Spacer(Modifier.height(4.dp))
                        Text(desc, color = c.muted, fontSize = 12.sp, lineHeight = 17.sp)
                    }
                }
            }
        }
    }
    PcOnlyNote("Installing, enabling, updating and removing $singular is only on the PC.")
}

// ------------------------------------------------------------------ Backups

@Composable
fun BackupsTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Backups", "Backups saved by the desktop service for this server.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Loading backups...")
    if (data == null) return
    val backups = data.optJSONArray("backups")
    if (backups == null || backups.length() == 0) {
        EmptyCard("No backups yet for this server.")
    } else {
        for (i in 0 until backups.length()) {
            val b = backups.optJSONObject(i) ?: continue
            CardBox {
                Text(b.optString("name", "Backup"), color = c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(6.dp))
                DataRow("Created", fmtIso(b.optString("createdAt", "")))
                DataRow("Size", fmtBytes(b.optNullableLong("sizeBytes")))
                DataRow("Minecraft", b.optString("mcVersion", "—"))
                val note = b.optNullableString("note")
                if (note != null) DataRow("Note", note)
            }
        }
    }
    PcOnlyNote("Creating, restoring, downloading and deleting backups is only on the PC.")
}

// ------------------------------------------------------------------ Schedules

@Composable
fun SchedulesTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Schedules", "Scheduled tasks and periodic restarts from the desktop service.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Loading schedules...")
    if (data == null) return
    val every = data.optInt("restartEveryHours", 0)
    CardBox("Periodic restart") {
        Text(if (every > 0) "The server restarts every $every hours." else "Periodic restart is off.", color = c.text, fontSize = 13.sp)
    }
    val tasks = data.optJSONArray("tasks")
    if (tasks == null || tasks.length() == 0) {
        EmptyCard("No scheduled tasks yet for this server.")
    } else {
        for (i in 0 until tasks.length()) {
            val t = tasks.optJSONObject(i) ?: continue
            CardBox {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(t.optString("name", "Task"), color = c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    if (t.optBoolean("enabled", false)) Pill("Enabled", c.success) else Pill("Paused", c.muted)
                }
                Spacer(Modifier.height(6.dp))
                DataRow("Action", t.optString("kind", "—").replaceFirstChar { it.uppercase() })
                DataRow("When", t.optString("humanSchedule", "—"))
                DataRow("Next run", fmtIso(t.optNullableString("nextRunAt")))
                DataRow("Last run", fmtIso(t.optNullableString("lastRunAt")))
                val result = t.optNullableString("lastResult")
                if (result != null) DataRow("Last result", result)
            }
        }
    }
    PcOnlyNote("Creating, editing, pausing and running schedules is only on the PC.")
}

// ------------------------------------------------------------------ Monitoring

@Composable
fun MonitoringTab(data: JSONObject?, selected: ServerInfo?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Monitoring", "Real samples recorded by the desktop service while the server runs.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Loading samples...")
    if (data == null) return
    val runtime = data.optJSONObject("runtime")
    val history = data.optJSONArray("history")
    val latest = data.optJSONObject("latest")
        ?: if (history != null && history.length() > 0) history.optJSONObject(history.length() - 1) else null
    val running = (selected?.status == "online" || selected?.status == "starting")
    if (latest == null) {
        EmptyCard("No samples recorded yet. Start the server on the desktop to collect CPU, RAM and player history.")
    } else {
        CardBox("Latest values") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                StatTile("CPU", num(latest.optNullableDouble("cpuPercent"), "%.1f%%"), Modifier.weight(1f))
                StatTile("RAM", latest.optNullableDouble("ramMb")?.let { "${it.roundToInt()} MB" } ?: "—", Modifier.weight(1f))
                StatTile("Disk", fmtBytes(latest.optNullableDouble("diskMb")?.let { (it * 1024 * 1024).toLong() }), Modifier.weight(1f))
            }
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                StatTile("Players", "${latest.optNullableInt("players") ?: runtime?.optJSONArray("playersOnline")?.length() ?: 0}", Modifier.weight(1f))
                StatTile("TPS", num(latest.optNullableDouble("tps"), "%.1f"), Modifier.weight(1f))
                StatTile("Uptime", if (running) fmtDuration(runtime?.optNullableLong("uptimeSeconds")) else "—", Modifier.weight(1f))
            }
            Spacer(Modifier.height(8.dp))
            DataRow("Restarts (total)", "${data.optInt("restartCount", 0)}")
            DataRow("Crashes (total)", "${data.optInt("crashCount", 0)}")
            DataRow("Last sample", fmtDateTime(latest.optLong("ts", 0)))
        }
    }
    if (history != null && history.length() > 0) {
        CardBox("Recent samples (${history.length()})") {
            for (i in 0 until history.length()) {
                val s = history.optJSONObject(i) ?: continue
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                    Text(fmtTime(s.optLong("ts", 0)), color = c.muted, fontSize = 12.sp, fontFamily = FontFamily.Monospace, modifier = Modifier.width(76.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        "CPU ${num(s.optNullableDouble("cpuPercent"), "%.1f%%")} · RAM ${s.optNullableDouble("ramMb")?.let { "${it.roundToInt()} MB" } ?: "—"} · ${s.optNullableInt("players") ?: 0} players",
                        color = c.text,
                        fontSize = 12.sp
                    )
                }
            }
        }
    }
    PcOnlyNote("Charts, longer time ranges and CSV export are only on the PC.")
}

// ------------------------------------------------------------------ Health

@Composable
fun HealthTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Health & diagnostics", "Real checks from the desktop service for this server.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Running health checks...")
    if (data == null) return
    val checks = data.optJSONArray("checks")
    Text("Checked at ${fmtIso(data.optString("checkedAt", ""))}", color = c.muted, fontSize = 12.sp)
    if (checks == null || checks.length() == 0) {
        EmptyCard("No health checks were returned by the desktop.")
    } else {
        for (i in 0 until checks.length()) {
            val chk = checks.optJSONObject(i) ?: continue
            val level = chk.optString("level", "info")
            val color = when (level) {
                "ok" -> c.success
                "warn" -> c.warn
                "error" -> c.error
                else -> c.muted
            }
            CardBox {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    StatusDot(if (level == "ok") "online" else if (level == "error") "crashed" else if (level == "warn") "starting" else "stopped", 10.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(chk.optString("label", chk.optString("id", "Check")), color = c.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    Pill(level.replaceFirstChar { it.uppercase() }, color)
                }
                Spacer(Modifier.height(5.dp))
                Text(chk.optString("detail", ""), color = c.text, fontSize = 13.sp, lineHeight = 18.sp)
                val hint = chk.optNullableString("hint")
                if (hint != null) {
                    Spacer(Modifier.height(3.dp))
                    Text(hint, color = c.muted, fontSize = 12.sp, lineHeight = 17.sp)
                }
            }
        }
    }
    PcOnlyNote("Running diagnostics, crash reports and EULA acceptance are only on the PC.")
}

// ------------------------------------------------------------------ Files

@Composable
fun FilesTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Files", "Folder listing of the real server folder on the desktop.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Reading server folder...")
    if (data == null) return
    val path = data.optString("path", "")
    val entries = data.optJSONArray("entries")
    CardBox(if (path.isEmpty()) "Server folder" else "Folder: $path") {
        if (entries == null || entries.length() == 0) {
            Text("This folder is empty.", color = c.muted, fontSize = 13.sp)
        } else {
            for (i in 0 until entries.length()) {
                val e = entries.optJSONObject(i) ?: continue
                val isDir = e.optBoolean("isDirectory", false)
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(e.optString("name", ""), color = c.text, fontSize = 13.sp, fontWeight = if (isDir) FontWeight.SemiBold else FontWeight.Normal)
                        Text(
                            if (isDir) "Folder" + (e.optNullableString("modifiedAt")?.let { " · ${fmtIso(it)}" } ?: "") else "${fmtBytes(e.optNullableLong("sizeBytes"))} · ${fmtIso(e.optNullableString("modifiedAt"))}",
                            color = c.muted,
                            fontSize = 11.sp
                        )
                    }
                    if (isDir) Pill("Folder", c.muted)
                }
            }
        }
    }
    PcOnlyNote("Opening folders, editing, uploading, downloading and deleting files is only on the PC.")
}

// ------------------------------------------------------------------ Worlds

@Composable
fun WorldsTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Worlds", "Worlds detected from the real server folder on the desktop.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Looking for worlds...")
    if (data == null) return
    val worlds = data.optJSONArray("worlds")
    if (worlds == null || worlds.length() == 0) {
        EmptyCard("No worlds found. Start the server once on the PC to create the world.")
    } else {
        for (i in 0 until worlds.length()) {
            val w = worlds.optJSONObject(i) ?: continue
            val exists = w.optBoolean("exists", false)
            CardBox {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(w.optString("name", "World"), color = c.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    Pill(w.optString("kind", "world").replaceFirstChar { it.uppercase() }, if (exists) c.success else c.muted)
                }
                Spacer(Modifier.height(6.dp))
                if (exists) {
                    DataRow("Folder", w.optString("folder", "—"))
                    DataRow("Size", fmtBytes(w.optNullableLong("sizeBytes")))
                    DataRow("Last modified", fmtIso(w.optNullableString("lastModified")))
                } else {
                    Text("Not created on disk yet.", color = c.muted, fontSize = 12.sp)
                }
            }
        }
    }
    PcOnlyNote("Renaming, replacing, backing up and deleting worlds is only on the PC.")
}

// ------------------------------------------------------------------ Network & sharing

@Composable
fun NetworkTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("Network & sharing", "Real addresses of the computer that runs the server.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Reading network information...")
    if (data == null) return
    CardBox("Server address") {
        DataRow("LAN address", data.optNullableString("selectedAddress") ?: "No LAN address selected")
        DataRow("Public address", data.optNullableString("publicAddress") ?: "Not detected")
        DataRow("Port", "${data.optInt("port", 0)} (${data.optString("protocol", "TCP")})")
        DataRow(
            "Port check",
            data.optString("portMessage", "—"),
            if (data.optBoolean("portAvailable", false)) c.success else if (data.opt("portAvailable") == null) c.text else c.error
        )
    }
    val lan = data.optJSONArray("lan")
    CardBox("Network interfaces") {
        if (lan == null || lan.length() == 0) {
            Text("No LAN network interfaces were found on the desktop.", color = c.muted, fontSize = 13.sp)
        } else {
            for (i in 0 until lan.length()) {
                val n = lan.optJSONObject(i) ?: continue
                val selected = n.optString("name", "") == data.optNullableString("selectedInterface")
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(n.optString("name", "Interface"), color = c.text, fontSize = 13.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
                        Text(n.optString("addressWithPort", n.optString("address", "")), color = c.muted, fontSize = 12.sp)
                    }
                    if (selected) Pill("Used", c.success)
                }
            }
        }
    }
    PcOnlyNote("Changing the server port, the LAN interface and firewall rules is only on the PC.")
}

// ------------------------------------------------------------------ External access

@Composable
fun ExternalTab(data: JSONObject?, loading: Boolean, error: String?) {
    val c = LocalColors.current
    PageHead("External access", "Real external access status from the desktop.")
    ErrorLine(error)
    if (loading && data == null) LoadingRow("Loading external access...")
    if (data == null) return
    val connected = data.optBoolean("connected", false)
    CardBox("Status") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusDot(if (connected) "online" else "stopped", 11.dp)
            Spacer(Modifier.width(8.dp))
            Text(data.optString("statusLine", if (connected) "Connected" else "Not connected"), color = c.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(6.dp))
        val addr = data.optJSONObject("address")
        DataRow("Player address", addr?.optString("display", "—") ?: "—")
        DataRow("Method", (data.optNullableString("method") ?: "off").replace('_', ' ').replaceFirstChar { it.uppercase() })
        DataRow("Tunnel provider", data.optNullableString("tunnelProvider") ?: "—")
        DataRow("Custom domain", data.optNullableString("customDomain") ?: "None")
        val pub = data.optJSONObject("publicIp")
        DataRow("Public IPv4", pub?.optNullableString("ipv4") ?: "Not detected")
    }
    val addresses = data.optJSONObject("addresses")
    if (addresses != null) {
        CardBox("Addresses") {
            val lan = addresses.optNullableString("lan")
            val pf = addresses.optNullableString("portForwarding")
            val tunnel = addresses.optNullableString("tunnel")
            val relay = addresses.optNullableString("relay")
            val domain = addresses.optNullableString("customDomain")
            if (lan != null) DataRow("LAN", lan)
            if (pf != null) DataRow("Port forwarding", pf)
            if (tunnel != null) DataRow("Tunnel", tunnel)
            if (relay != null) DataRow("Relay", relay)
            if (domain != null) DataRow("Domain", domain)
            if (lan == null && pf == null && tunnel == null && relay == null && domain == null) {
                Text("No player addresses are configured yet.", color = c.muted, fontSize = 13.sp)
            }
        }
    }
    val pf = data.optJSONObject("portForwarding")
    if (pf != null) {
        CardBox("Port forwarding") {
            DataRow("External port", "${pf.optInt("externalPort", 0)} (${pf.optString("protocol", "TCP")})")
            DataRow("Internal target", "${pf.optNullableString("internalIp") ?: "—"}:${pf.optInt("internalPort", 0)}")
            DataRow("Listening now", if (pf.optBoolean("listening", false)) "Yes" else "No", if (pf.optBoolean("listening", false)) c.success else c.warn)
        }
    }
    val rec = data.optJSONObject("recommendation")
    if (rec != null && rec.optString("headline", "").isNotEmpty()) {
        CardBox("Recommendation") {
            Text(rec.optString("headline", ""), color = c.text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(4.dp))
            Text(rec.optString("detail", ""), color = c.muted, fontSize = 12.sp, lineHeight = 17.sp)
        }
    }
    PcOnlyNote("Changing external access, tunnels, port forwarding, firewall rules and testing reachability is only on the PC.")
}

// ------------------------------------------------------------------ Settings

@Composable
fun SettingsTab(data: JSONObject?, host: String, port: Int, loading: Boolean, error: String?, onDisconnect: () -> Unit) {
    val c = LocalColors.current
    PageHead("Settings", "Desktop app information and this phone connection.")
    ErrorLine(error)
    CardBox("This phone connection") {
        DataRow("Desktop", "$host:$port")
        Text(
            "The passcode is not saved on this phone. The phone keeps a temporary session key to reconnect while the desktop service runs.",
            color = c.muted,
            fontSize = 12.sp,
            lineHeight = 17.sp
        )
        Spacer(Modifier.height(6.dp))
        Text(
            "The appearance comes from the PC. Themes and accents applied in Noma on the PC show here.",
            color = c.muted,
            fontSize = 12.sp,
            lineHeight = 17.sp
        )
        Spacer(Modifier.height(10.dp))
        OutlinedButton(onClick = onDisconnect, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth().height(44.dp)) {
            Text("Disconnect", color = c.error, fontSize = 14.sp)
        }
    }
    if (loading && data == null) LoadingRow("Loading desktop settings...")
    if (data == null) return
    CardBox("Desktop app") {
        DataRow("Noma version", data.optString("appVersion", "—"))
        DataRow("Operating system", "${data.optString("platform", "—")} ${data.optString("osRelease", "")}".trim())
        DataRow("CPU cores", "${data.optInt("cpuCount", 0)}")
        DataRow("Memory", "${data.optInt("totalMemoryMb", 0)} MB")
        DataRow("Data folder", data.optString("dataDir", "—"))
        DataRow("Servers", "${data.optInt("serverCount", 0)}")
    }
    CardBox("Remote access") {
        DataRow("Remote access", if (data.optBoolean("remoteEnabled", false)) "On" else "Off", if (data.optBoolean("remoteEnabled", false)) c.success else c.warn)
        DataRow("Phone address", "${data.optNullableString("remoteIp") ?: host}:${data.optInt("remotePort", port)}")
        DataRow("LAN interface", data.optNullableString("lanInterface") ?: "Automatic")
        DataRow("Theme", "${data.optString("theme", "—")} · ${data.optString("accent", "—")}")
    }
    PcOnlyNote("Changing the passcode, turning remote access on or off, and all other desktop settings is only on the PC.")
}
