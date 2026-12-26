package com.noma.remote

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.delay
import org.json.JSONObject

enum class Screen { Checking, Connect, Main }

/** Tab moves to the next input box instead of typing a tab character. */
private fun Modifier.tabToNextField(focusManager: FocusManager): Modifier = this.onKeyEvent { event ->
    if (event.type == KeyEventType.KeyDown && event.key == Key.Tab) {
        focusManager.moveFocus(FocusDirection.Next)
        true
    } else {
        false
    }
}

private fun pageRequest(tab: Tab, serverId: String?): Pair<String, JSONObject>? = when (tab) {
    Tab.Dashboard, Tab.Servers -> null
    Tab.Settings -> "/remote/settings" to JSONObject()
    Tab.Players -> if (serverId == null) null else "/remote/servers/$serverId/players" to JSONObject()
    else -> {
        val id = serverId ?: return null
        when (tab) {
            Tab.Overview -> "/remote/servers/$id/overview" to JSONObject()
            Tab.Console -> "/remote/servers/$id/console" to JSONObject().put("limit", 150)
            Tab.Players -> "/remote/servers/$id/players" to JSONObject()
            Tab.Configuration -> "/remote/servers/$id/config" to JSONObject()
            Tab.Mods -> "/remote/servers/$id/content" to JSONObject().put("kind", "mods")
            Tab.Plugins -> "/remote/servers/$id/content" to JSONObject().put("kind", "plugins")
            Tab.Backups -> "/remote/servers/$id/backups" to JSONObject()
            Tab.Schedules -> "/remote/servers/$id/schedules" to JSONObject()
            Tab.Monitoring -> "/remote/servers/$id/monitoring" to JSONObject().put("rangeMs", 3600000)
            Tab.Health -> "/remote/servers/$id/health" to JSONObject()
            Tab.Files -> "/remote/servers/$id/files" to JSONObject()
            Tab.Worlds -> "/remote/servers/$id/worlds" to JSONObject()
            Tab.Network -> "/remote/servers/$id/network" to JSONObject()
            Tab.External -> "/remote/servers/$id/external" to JSONObject()
            else -> null
        }
    }
}

@Composable
fun MainScreen() {
    val context = LocalContext.current
    val prefs = remember { context.getSharedPreferences("noma_remote", Context.MODE_PRIVATE) }
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    val systemDark = isSystemInDarkTheme()
    val savedAppearance = remember { prefs.getString("appearance", null)?.let { runCatching { JSONObject(it) }.getOrNull() } }
    var appearance by remember { mutableStateOf(savedAppearance) }
    val appearanceDark = appearance?.optBoolean("dark", systemDark) ?: systemDark
    var accent by remember { mutableStateOf(prefs.getString("accent", null) ?: "copper") }
    val colors = remember(appearance, appearanceDark, accent) { appearanceColors(appearance) ?: buildColors(appearanceDark, accent) }

    // Keep the phone status bar and navigation bar icons readable in the current theme.
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        val apply = {
            val controller = WindowCompat.getInsetsController(window, view)
            controller.isAppearanceLightStatusBars = !colors.isDark
            controller.isAppearanceLightNavigationBars = !colors.isDark
        }
        // Apply now and again after the view is attached, so a fresh start in light mode is correct.
        apply()
        view.post { apply() }
    }

    var screen by remember { mutableStateOf(Screen.Connect) }
    var host by remember { mutableStateOf("") }
    var portText by remember { mutableStateOf("8765") }
    var passcode by remember { mutableStateOf("") }
    var rememberMe by remember { mutableStateOf(prefs.getBoolean("remember_me", true)) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    var client by remember { mutableStateOf<RemoteClient?>(null) }
    var servers by remember { mutableStateOf(listOf<ServerInfo>()) }
    var selectedId by remember { mutableStateOf<String?>(null) }
    var tab by remember { mutableStateOf(Tab.Dashboard) }
    var pickerOpen by remember { mutableStateOf(false) }

    var pageData by remember { mutableStateOf<JSONObject?>(null) }
    var pageError by remember { mutableStateOf<String?>(null) }
    var pageLoading by remember { mutableStateOf(false) }
    var reloadKey by remember { mutableStateOf(0) }
    var currentLoadKey by remember { mutableStateOf("") }
    var actionBusyId by remember { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var pollBusy by remember { mutableStateOf(false) }

    val selected: ServerInfo? = servers.firstOrNull { it.id == selectedId } ?: servers.firstOrNull()

    fun disconnect(message: String?) {
        client = null
        servers = emptyList()
        selectedId = null
        pageData = null
        pageError = null
        passcode = ""
        tab = Tab.Dashboard
        prefs.edit().remove("token").apply()
        error = message
        screen = Screen.Connect
    }

    fun applyServers(list: List<ServerInfo>) {
        servers = list
        val current = selectedId
        if (current == null || list.none { it.id == current }) {
            val saved = prefs.getString("selected", null)
            val next = list.firstOrNull { it.id == saved }?.id ?: list.firstOrNull()?.id
            selectedId = next
            if (next != null) prefs.edit().putString("selected", next).apply()
        }
    }

    fun selectServer(id: String) {
        selectedId = id
        prefs.edit().putString("selected", id).apply()
    }

    // The phone follows the PC theme. Keep the last appearance for offline use and the connect screen.
    fun applyAppearance(json: JSONObject?) {
        if (json == null || json.optJSONObject("colors") == null) return
        appearance = json
        prefs.edit().putString("appearance", json.toString()).apply()
    }

    fun loadAppearance() {
        val c = client ?: return
        Thread {
            val res = c.post("/remote/appearance", JSONObject(), 8000)
            mainHandler.post {
                if (res.error == null && res.json != null) applyAppearance(res.json)
            }
        }.start()
    }

    fun refreshServers(silent: Boolean) {
        val c = client ?: return
        if (screen != Screen.Main || pollBusy) return
        pollBusy = true
        Thread {
            val res = c.post("/remote/verify")
            mainHandler.post {
                pollBusy = false
                if (screen != Screen.Main) return@post
                if (res.authExpired) {
                    disconnect(res.error ?: "The saved connection expired. Enter the passcode again.")
                    return@post
                }
                if (res.error == null && res.json != null) {
                    applyServers(parseServers(res.json))
                }
            }
        }.start()
    }

    fun runAction(id: String, action: String) {
        val c = client ?: return
        if (actionBusyId != null) return
        actionBusyId = id
        actionError = null
        Thread {
            val res = c.post("/remote/servers/$id/$action", JSONObject(), 120_000)
            mainHandler.post {
                actionBusyId = null
                if (screen != Screen.Main) return@post
                if (res.authExpired) {
                    disconnect(res.error ?: "The saved connection expired. Enter the passcode again.")
                    return@post
                }
                if (res.error != null) {
                    actionError = res.error
                } else {
                    res.json?.let { applyServers(parseServers(it)) }
                    reloadKey++
                }
            }
        }.start()
    }

    fun sendCommand(serverId: String, command: String, onDone: (String?) -> Unit) {
        val c = client ?: return
        Thread {
            val res = c.post("/remote/servers/$serverId/command", JSONObject().put("command", command))
            mainHandler.post {
                if (screen != Screen.Main) {
                    onDone("Connection closed.")
                    return@post
                }
                if (res.authExpired) {
                    disconnect(res.error ?: "The saved connection expired. Enter the passcode again.")
                    onDone("Connection expired.")
                    return@post
                }
                if (res.error != null) {
                    onDone(res.error)
                } else {
                    reloadKey++
                    onDone(null)
                }
            }
        }.start()
    }

    fun connect() {
        if (busy) return
        val ip = host.trim()
        val portNumber = portText.trim().toIntOrNull()
        val code = passcode.trim()
        error = null
        if (ip.isEmpty()) {
            error = "Enter the desktop IP address shown in Noma on the PC."
            return
        }
        if (ip.contains("://") || ip.contains(" ") || ip.contains("/")) {
            error = "Enter only the IP address, for example 192.168.1.10."
            return
        }
        if (portNumber == null || portNumber < 1 || portNumber > 65535) {
            error = "Enter a port between 1 and 65535."
            return
        }
        if (!Regex("^[0-9]{6}$").matches(code)) {
            error = "Enter the 6-digit passcode from the desktop Remote control settings."
            return
        }
        busy = true
        val candidate = RemoteClient(ip, portNumber, code, null)
        Thread {
            val res = candidate.post("/remote/verify")
            mainHandler.post {
                busy = false
                if (res.error == null && res.json != null) {
                    val token = res.json.optString("token", "")
                    if (token.isEmpty()) {
                        error = "The desktop did not return a session key."
                        return@post
                    }
                    client = RemoteClient(ip, portNumber, null, token)
                    accent = res.json.optString("accent", accent).ifEmpty { "copper" }
                    val editor = prefs.edit()
                        .putString("host", ip)
                        .putString("port", portNumber.toString())
                        .putString("accent", accent)
                        .putBoolean("remember_me", rememberMe)
                    // Keep the session key only when "Remember me" is ticked. The passcode is never saved.
                    if (rememberMe) editor.putString("token", token) else editor.remove("token")
                    editor.apply()
                    passcode = ""
                    error = null
                    applyServers(parseServers(res.json))
                    tab = Tab.Dashboard
                    screen = Screen.Main
                    loadAppearance()
                } else {
                    error = res.error ?: "Connection failed."
                }
            }
        }.start()
    }

    // Reconnect to the saved desktop on open. Only the session key is saved, never the passcode.
    LaunchedEffect(Unit) {
        val savedHost = prefs.getString("host", "") ?: ""
        val savedPort = prefs.getString("port", "8765") ?: "8765"
        val savedToken = prefs.getString("token", "") ?: ""
        host = savedHost
        portText = savedPort
        if (!rememberMe) prefs.edit().remove("token").apply()
        if (rememberMe && savedToken.isNotEmpty() && savedHost.isNotEmpty()) {
            screen = Screen.Checking
            val portNumber = savedPort.toIntOrNull() ?: 8765
            val c = RemoteClient(savedHost, portNumber, null, savedToken)
            Thread {
                val res = c.post("/remote/session")
                mainHandler.post {
                    if (res.error == null && res.json != null) {
                        client = c
                        accent = res.json.optString("accent", accent).ifEmpty { "copper" }
                        prefs.edit().putString("accent", accent).apply()
                        applyServers(parseServers(res.json))
                        screen = Screen.Main
                        loadAppearance()
                    } else {
                        prefs.edit().remove("token").apply()
                        screen = Screen.Connect
                        error = if (res.authExpired) {
                            "The saved connection expired. Enter the passcode to reconnect."
                        } else {
                            res.error ?: "Could not reconnect to the saved desktop."
                        }
                    }
                }
            }.start()
        }
    }

    // Load the current tab data from the desktop.
    LaunchedEffect(tab, selectedId, reloadKey, screen) {
        if (screen != Screen.Main) return@LaunchedEffect
        val c = client ?: return@LaunchedEffect
        val req = pageRequest(tab, selected?.id)
        if (req == null) {
            pageData = null
            pageError = null
            pageLoading = false
            currentLoadKey = "none"
            return@LaunchedEffect
        }
        val key = "${tab.name}|${selected?.id}|$reloadKey"
        currentLoadKey = key
        pageData = null
        pageError = null
        pageLoading = true
        Thread {
            val res = c.post(req.first, req.second)
            mainHandler.post {
                if (currentLoadKey != key || screen != Screen.Main) return@post
                pageLoading = false
                if (res.authExpired) {
                    disconnect(res.error ?: "The saved connection expired. Enter the passcode again.")
                } else if (res.error != null) {
                    pageError = res.error
                } else {
                    pageData = res.json
                }
            }
        }.start()
    }

    // Refresh the server list in the background while connected.
    LaunchedEffect(screen) {
        while (screen == Screen.Main) {
            delay(3000)
            refreshServers(true)
        }
    }

    // Follow the PC theme: read it again when the app comes back to the foreground.
    val lifecycleOwner = LocalLifecycleOwner.current
    var foregroundTick by remember { mutableStateOf(0) }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) foregroundTick++
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(foregroundTick, screen) {
        if (screen == Screen.Main && foregroundTick > 0) loadAppearance()
    }

    // Check the PC theme every few seconds while connected.
    LaunchedEffect(screen) {
        while (screen == Screen.Main) {
            delay(4000)
            loadAppearance()
        }
    }

    CompositionLocalProvider(LocalColors provides colors) {
        MaterialTheme(colorScheme = colors.scheme) {
            Surface(modifier = Modifier.fillMaxSize(), color = colors.background) {
                when (screen) {
                    Screen.Checking -> CheckingScreen()
                    Screen.Connect -> ConnectScreen(
                        ip = host,
                        onIp = { host = it },
                        port = portText,
                        onPort = { portText = it.filter { ch -> ch.isDigit() }.take(5) },
                        passcode = passcode,
                        onPasscode = { passcode = it.filter { ch -> ch.isDigit() }.take(6) },
                        rememberMe = rememberMe,
                        onRememberMe = {
                            rememberMe = it
                            prefs.edit().putBoolean("remember_me", it).apply()
                            if (!it) prefs.edit().remove("token").apply()
                        },
                        busy = busy,
                        error = error,
                        onConnect = { connect() }
                    )
                    Screen.Main -> {
                        Column(modifier = Modifier.fillMaxSize().background(colors.background)) {
                            NomaTopBar(
                                selected = selected,
                                onPickServer = { pickerOpen = true },
                                onRefresh = {
                                    reloadKey++
                                    refreshServers(false)
                                },
                                refreshing = pageLoading
                            )
                            val scrollState = rememberScrollState()
                            LaunchedEffect(tab, selectedId) { scrollState.scrollTo(0) }
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .weight(1f)
                                    .verticalScroll(scrollState)
                                    .padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                if (tab.needsServer && selected == null) {
                                    PageHead(tab.label)
                                    EmptyCard("No server selected. Create a server in Noma on the PC, then tap Refresh.")
                                } else {
                                    when (tab) {
                                        Tab.Dashboard -> DashboardTab(
                                            servers = servers,
                                            loading = pageLoading,
                                            error = actionError ?: pageError,
                                            actionBusyId = actionBusyId,
                                            onStart = { id -> runAction(id, "start") },
                                            onStop = { id -> runAction(id, "stop") },
                                            onRestart = { id -> runAction(id, "restart") },
                                            onSelectOverview = { id ->
                                                selectServer(id)
                                                tab = Tab.Overview
                                            }
                                        )
                                        Tab.Servers -> ServersTab(
                                            servers = servers,
                                            loading = pageLoading,
                                            error = actionError ?: pageError,
                                            actionBusyId = actionBusyId,
                                            onStart = { id -> runAction(id, "start") },
                                            onStop = { id -> runAction(id, "stop") },
                                            onRestart = { id -> runAction(id, "restart") },
                                            onSelectOverview = { id ->
                                                selectServer(id)
                                                tab = Tab.Overview
                                            }
                                        )
                                        Tab.Overview -> OverviewTab(
                                            data = pageData,
                                            selected = selected,
                                            loading = pageLoading,
                                            error = actionError ?: pageError,
                                            actionBusy = actionBusyId != null,
                                            onStart = { selected?.let { runAction(it.id, "start") } },
                                            onStop = { selected?.let { runAction(it.id, "stop") } },
                                            onRestart = { selected?.let { runAction(it.id, "restart") } }
                                        )
                                        Tab.Console -> ConsoleTab(
                                            data = pageData,
                                            selected = selected,
                                            loading = pageLoading,
                                            error = pageError,
                                            onSendCommand = { command, done ->
                                                selected?.let { sendCommand(it.id, command, done) } ?: done("No server selected.")
                                            }
                                        )
                                        Tab.Players -> PlayersTab(
                                            data = pageData,
                                            selected = selected,
                                            loading = pageLoading,
                                            error = pageError,
                                            client = client,
                                            onReload = { reloadKey++ }
                                        )
                                        Tab.Configuration -> ConfigurationTab(pageData, pageLoading, pageError)
                                        Tab.Mods -> ContentTab("mods", pageData, pageLoading, pageError)
                                        Tab.Plugins -> ContentTab("plugins", pageData, pageLoading, pageError)
                                        Tab.Backups -> BackupsTab(pageData, pageLoading, pageError)
                                        Tab.Schedules -> SchedulesTab(pageData, pageLoading, pageError)
                                        Tab.Monitoring -> MonitoringTab(pageData, selected, pageLoading, pageError)
                                        Tab.Health -> HealthTab(pageData, pageLoading, pageError)
                                        Tab.Files -> FilesTab(pageData, pageLoading, pageError)
                                        Tab.Worlds -> WorldsTab(pageData, pageLoading, pageError)
                                        Tab.Network -> NetworkTab(pageData, pageLoading, pageError)
                                        Tab.External -> ExternalTab(pageData, pageLoading, pageError)
                                        Tab.Settings -> SettingsTab(
                                            data = pageData,
                                            host = client?.host ?: host,
                                            port = client?.port ?: (portText.toIntOrNull() ?: 8765),
                                            loading = pageLoading,
                                            error = pageError,
                                            onDisconnect = { disconnect(null) }
                                        )
                                    }
                                }
                            }
                            BottomTabBar(current = tab, onSelect = { tab = it })
                        }

                        if (pickerOpen) {
                            AlertDialog(
                                onDismissRequest = { pickerOpen = false },
                                containerColor = colors.surface,
                                title = { Text("Choose a server", color = colors.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold) },
                                text = {
                                    Column(modifier = Modifier.fillMaxWidth()) {
                                        if (servers.isEmpty()) {
                                            Text("No servers found on the desktop.", color = colors.muted, fontSize = 13.sp)
                                        } else {
                                            servers.forEach { s ->
                                                Row(
                                                    modifier = Modifier
                                                        .fillMaxWidth()
                                                        .clip(RoundedCornerShape(10.dp))
                                                        .clickable {
                                                            selectServer(s.id)
                                                            pickerOpen = false
                                                        }
                                                        .padding(vertical = 10.dp, horizontal = 6.dp),
                                                    verticalAlignment = Alignment.CenterVertically
                                                ) {
                                                    StatusDot(s.status, 11.dp)
                                                    Spacer(Modifier.width(10.dp))
                                                    Column(modifier = Modifier.weight(1f)) {
                                                        Text(s.name, color = colors.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                                                        Text("${statusText(s.status)} · port ${s.port}", color = colors.muted, fontSize = 12.sp)
                                                    }
                                                    if (s.id == selectedId) {
                                                        Spacer(Modifier.width(8.dp))
                                                        Pill("Selected", colors.primary)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                },
                                confirmButton = {
                                    TextButton(onClick = { pickerOpen = false }) {
                                        Text("Close", color = colors.primary)
                                    }
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CheckingScreen() {
    val c = LocalColors.current
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        CircularProgressIndicator(color = c.primary)
        Spacer(Modifier.height(16.dp))
        Text("Reconnecting to the saved desktop...", color = c.text, fontSize = 15.sp, textAlign = TextAlign.Center)
    }
}

@Composable
private fun ConnectScreen(
    ip: String,
    onIp: (String) -> Unit,
    port: String,
    onPort: (String) -> Unit,
    passcode: String,
    onPasscode: (String) -> Unit,
    rememberMe: Boolean,
    onRememberMe: (Boolean) -> Unit,
    busy: Boolean,
    error: String?,
    onConnect: () -> Unit
) {
    val c = LocalColors.current
    val focusManager = LocalFocusManager.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .imePadding()
            .padding(horizontal = 24.dp, vertical = 32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Box(
            modifier = Modifier
                .width(56.dp)
                .height(56.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(c.primary),
            contentAlignment = Alignment.Center
        ) {
            Text("N", color = c.onPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(14.dp))
        Text("Noma Remote", color = c.text, fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(6.dp))
        Text(
            "Control your Minecraft servers from this phone on the same Wi-Fi.",
            color = c.muted,
            fontSize = 14.sp,
            lineHeight = 20.sp,
            textAlign = TextAlign.Center
        )
        Spacer(Modifier.height(28.dp))

        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            color = c.surface,
            border = androidx.compose.foundation.BorderStroke(1.dp, c.border)
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = ip,
                    onValueChange = onIp,
                    label = { Text("Desktop IP address") },
                    placeholder = { Text("192.168.1.10") },
                    singleLine = true,
                    enabled = !busy,
                    shape = RoundedCornerShape(12.dp),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Next) }),
                    modifier = Modifier.fillMaxWidth().tabToNextField(focusManager)
                )
                OutlinedTextField(
                    value = port,
                    onValueChange = onPort,
                    label = { Text("Port") },
                    singleLine = true,
                    enabled = !busy,
                    shape = RoundedCornerShape(12.dp),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focusManager.moveFocus(FocusDirection.Next) }),
                    modifier = Modifier.fillMaxWidth().tabToNextField(focusManager)
                )
                OutlinedTextField(
                    value = passcode,
                    onValueChange = onPasscode,
                    label = { Text("Passcode") },
                    singleLine = true,
                    enabled = !busy,
                    shape = RoundedCornerShape(12.dp),
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { onConnect() }),
                    modifier = Modifier.fillMaxWidth().tabToNextField(focusManager)
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(enabled = !busy) { onRememberMe(!rememberMe) }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Checkbox(
                        checked = rememberMe,
                        onCheckedChange = { onRememberMe(it) },
                        enabled = !busy,
                        colors = CheckboxDefaults.colors(
                            checkedColor = c.primary,
                            checkmarkColor = c.onPrimary,
                            uncheckedColor = c.muted
                        )
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("Remember me", color = c.text, fontSize = 15.sp)
                }
                if (error != null) {
                    Spacer(Modifier.height(2.dp))
                    Text(error, color = c.error, fontSize = 13.sp, lineHeight = 18.sp)
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        Button(
            onClick = onConnect,
            enabled = !busy,
            shape = RoundedCornerShape(14.dp),
            contentPadding = PaddingValues(vertical = 14.dp),
            modifier = Modifier.fillMaxWidth().height(52.dp)
        ) {
            Text(if (busy) "Connecting..." else "Connect", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(18.dp))
        Text(
            "The desktop IP, port and passcode are in Noma on the PC under Settings, Remote control. Both devices must be on the same Wi-Fi.",
            color = c.muted,
            fontSize = 12.sp,
            lineHeight = 17.sp,
            textAlign = TextAlign.Center
        )
    }
}
