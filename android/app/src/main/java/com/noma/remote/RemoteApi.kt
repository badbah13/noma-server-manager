package com.noma.remote

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

data class ServerInfo(
    val id: String,
    val name: String,
    val type: String,
    val version: String,
    val port: Int,
    val status: String,
    val installed: Boolean,
    val eulaAccepted: Boolean,
    val playersOnline: List<String>,
    val playersMax: Int?,
    val tps: Double?,
    val ramMb: Double?,
    val cpuPercent: Double?,
    val uptimeSeconds: Long?,
    val memoryMb: Int,
    val latestBackupAt: String?,
    val updateAvailable: Boolean,
    val externalAddress: String?,
    val externalPublic: Boolean,
    val lastError: String?,
    val crash: String?
)

/** Real HTTP client for the desktop LAN remote API. Every call sends the passcode once, then the session token. */
class RemoteClient(
    val host: String,
    val port: Int,
    private val passcode: String? = null,
    private val token: String? = null
) {
    data class Result(val json: JSONObject? = null, val error: String? = null, val authExpired: Boolean = false)

    fun post(path: String, extra: JSONObject = JSONObject(), timeoutMs: Int = 30_000): Result {
        var connection: HttpURLConnection? = null
        return try {
            val url = URL("http://$host:$port$path")
            connection = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5000
                readTimeout = timeoutMs
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
            }
            val body = JSONObject()
            if (!token.isNullOrEmpty()) body.put("token", token)
            else if (passcode != null) body.put("passcode", passcode)
            for (key in extra.keys()) body.put(key, extra.get(key))
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val json = if (text.isNotBlank()) JSONObject(text) else JSONObject()
            if (code in 200..299) {
                Result(json = json)
            } else {
                val err = json.optJSONObject("error")
                val errCode = err?.optString("code", "") ?: ""
                val message = err?.optString("message", "")?.takeIf { it.isNotBlank() }
                Result(
                    error = message ?: "The desktop refused the request (HTTP $code).",
                    authExpired = token != null && errCode == "SESSION_EXPIRED"
                )
            }
        } catch (e: IOException) {
            Result(error = "Cannot reach the desktop at $host:$port. Check the IP, port and Wi-Fi.")
        } catch (e: Exception) {
            Result(error = "Connection failed: ${e.message ?: "unknown error"}")
        } finally {
            connection?.disconnect()
        }
    }
}

fun JSONObject.optNullableDouble(key: String): Double? {
    if (!has(key) || isNull(key)) return null
    val v = optDouble(key, Double.NaN)
    return if (v.isNaN()) null else v
}

fun JSONObject.optNullableLong(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val v = optLong(key, Long.MIN_VALUE)
    return if (v == Long.MIN_VALUE) null else v
}

fun JSONObject.optNullableInt(key: String): Int? {
    if (!has(key) || isNull(key)) return null
    val v = optInt(key, Int.MIN_VALUE)
    return if (v == Int.MIN_VALUE) null else v
}

fun JSONObject.optNullableString(key: String): String? {
    if (!has(key) || isNull(key)) return null
    return optString(key, "").takeIf { it.isNotEmpty() }
}

fun JSONObject.optStringList(key: String): List<String> {
    val arr = optJSONArray(key) ?: return emptyList()
    val out = mutableListOf<String>()
    for (i in 0 until arr.length()) {
        val v = arr.optString(i, "")
        if (v.isNotEmpty()) out.add(v)
    }
    return out
}

fun parseServers(json: JSONObject?): List<ServerInfo> {
    val arr: JSONArray = json?.optJSONArray("servers") ?: return emptyList()
    val out = mutableListOf<ServerInfo>()
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        val ext = o.optJSONObject("externalAccess")
        out.add(
            ServerInfo(
                id = o.optString("id", ""),
                name = o.optString("name", "Server"),
                type = o.optString("type", ""),
                version = o.optString("version", ""),
                port = o.optInt("port", 0),
                status = o.optString("status", "stopped"),
                installed = o.optBoolean("installed", false),
                eulaAccepted = o.optBoolean("eulaAccepted", false),
                playersOnline = o.optStringList("playersOnline"),
                playersMax = o.optNullableInt("playersMax"),
                tps = o.optNullableDouble("tps"),
                ramMb = o.optNullableDouble("ramMb"),
                cpuPercent = o.optNullableDouble("cpuPercent"),
                uptimeSeconds = o.optNullableLong("uptimeSeconds"),
                memoryMb = o.optInt("memoryMb", 0),
                latestBackupAt = o.optNullableString("latestBackupAt"),
                updateAvailable = o.optBoolean("updateAvailable", false),
                externalAddress = ext?.optNullableString("address"),
                externalPublic = ext?.optBoolean("isPublic", false) ?: false,
                lastError = o.optNullableString("lastError"),
                crash = o.optNullableString("crash")
            )
        )
    }
    return out
}

fun serverTypeLabel(type: String): String = when (type) {
    "paper" -> "Paper"
    "purpur" -> "Purpur"
    "vanilla" -> "Vanilla"
    "fabric" -> "Fabric"
    "forge" -> "Forge"
    "neoforge" -> "NeoForge"
    "bedrock" -> "Bedrock"
    else -> type.replaceFirstChar { it.uppercase() }
}
