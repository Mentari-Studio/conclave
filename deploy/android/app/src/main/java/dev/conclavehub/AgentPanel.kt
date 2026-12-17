package dev.conclavehub

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import kotlin.math.roundToInt

@Composable
internal fun AgentPanel(api: Api, nav: Nav, live: Live, ws: Workspace, agentId: String, agents: List<Agent>,
                        modifier: Modifier, close: () -> Unit) {
    var tab by remember(agentId) { mutableStateOf("About") }
    val agent = agents.find { it.id == agentId }
    val name = agent?.name ?: agentId
    val base = "api/agents/${enc(agentId)}"
    Column(modifier.background(Web.surface)) {
        Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            ChatAvatar(api, agentId, name, "agent", agent?.avatar.orEmpty(), 36.dp)
            Box(Modifier.weight(1f)) { Section(name) }
            QuietButton(close, modifier = Modifier.semantics { contentDescription = "Close agent panel" }) { Text("Close") }
        }
        WorkTabs(listOf("About", "Terminal", "Tasks", "Memory", "Skills"), tab) { tab = it }
        key(agentId, tab) {
            if (tab == "Terminal") {
                val session = workData(nav, api, ws.id, agentId, poll = 5000L) {
                    JSONObject(api.get("api/workspaces/${enc(ws.id)}/agents/${enc(agentId)}/session"))
                }
                val runningTasks = workData(nav, api, ws.id, agentId, poll = 5000L) {
                    api.get("api/tasks").rows().filter {
                        it.optString("to") == agentId && it.optString("state") == "running" && !it.str("workerSessionId").isNullOrBlank()
                    }
                }
                var pickedSession by remember(agentId) { mutableStateOf<String?>(null) }
                WorkResult(session) { s ->
                    data class TermOption(val id: String, val label: String, val working: Boolean)
                    val options = buildList {
                        s.str("sessionId")?.let { add(TermOption(it, "Chat", s.optBoolean("working"))) }
                        runningTasks.value.orEmpty().forEach { t ->
                            t.str("workerSessionId")?.let { wid ->
                                add(TermOption(wid, "Task: " + t.optString("title").take(32), true))
                            }
                        }
                    }
                    if (options.isEmpty()) {
                        Column(Modifier.padding(12.dp)) { Meta("$name has no chat session or running task in this workspace. Send them a message and it starts.") }
                    } else {
                        val current = options.find { it.id == pickedSession } ?: options.find { it.working } ?: options.first()
                        Column(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (options.size > 1) {
                                Actions {
                                    options.forEach { opt ->
                                        WorkButton(opt.label, primary = opt.id == current.id) { pickedSession = opt.id }
                                    }
                                }
                            }
                            Meta("${if (current.working) "Working" else "Idle"} · typing here goes straight to ${name}'s terminal")
                        }
                        key(current.id) {
                            TerminalScreen(api, SessionInfo(current.id, name, agent?.cli.orEmpty(), "", current.working, ""),
                                null, nav::signedOut, showHeader = false)
                        }
                    }
                }
            } else Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                when (tab) {
                    "About" -> PanelAbout(api, nav, base, ws, agentId, agents)
                    "Tasks" -> {
                        val tasks = taskData(api, nav, live)
                        WorkResult(tasks) { list ->
                            val mine = list.filter { it.optString("to") == agentId || it.optString("from") == agentId }
                                .sortedByDescending { it.optLong("updatedAt") }.take(50)
                            if (mine.isEmpty()) Meta("No tasks to or from $name yet.")
                            mine.forEach { task ->
                                Strong(task.optString("title"))
                                val from = task.optString("from")
                                val direction = if (from == agentId) "to " + agentName(agents, task.optString("to")) else "from " + agentName(agents, from)
                                val reason = task.optJSONObject("result")?.let { it.optString("status") + ": " + it.optString("summary").take(140) }
                                    ?: task.str("reason")
                                Meta(listOfNotNull(task.str("state"), direction, ago(task.optLong("updatedAt")), reason).joinToString(" · "))
                                HorizontalDivider()
                            }
                        }
                    }
                    "Memory" -> {
                        Section("What it remembers")
                        AgentMemory(api, nav, base, caseName = ws.caseName)
                        Section("About this workspace")
                        AgentMemory(api, nav, base, target = "project", caseName = ws.caseName)
                    }
                    "Skills" -> {
                        val skills = workData(nav, api, base) { api.get("$base/skills").rows() }
                        WorkResult(skills) { list ->
                            if (list.isEmpty()) Meta("$name has no skills yet. It saves them as it learns.")
                            list.forEach { s ->
                                Strong(s.optString("name"))
                                Meta(s.optString("description"))
                                Meta(s.optString("status"))
                                HorizontalDivider()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PanelAbout(api: Api, nav: Nav, base: String, ws: Workspace, id: String, agents: List<Agent>) {
    val agent = workData(nav, api, base) { JSONObject(api.get(base)) }
    val org = workData(nav, api, ws.id) {
        JSONObject(api.get("api/workspaces/${enc(ws.id)}")).optJSONObject("org")?.optJSONObject("nodes") ?: JSONObject()
    }
    val usage = workData(nav, api) { api.get("api/agents/usage").rows() }
    WorkResult(agent) { a ->
        val nodes = org.value
        val parent = nodes?.optJSONObject(id)?.str("reportsTo") ?: "human"
        val cli = a.optString("preferredCli")
        val readings = usage.value.orEmpty().filter { it.optString("source").let { source -> source == cli || source.startsWith("$cli:") } }
        val reports = ws.agents.filter { nodes?.optJSONObject(it)?.str("reportsTo") == id }
        Facts(*agentIdentity(a),
            "Reports to" to (agentName(agents, parent) + if (ws.lead == id) " (workspace lead)" else ""),
            "Leads" to reports.joinToString(", ") { agentName(agents, it) }.ifEmpty { "nobody" },
            "Usage" to readings.joinToString("\n") { u ->
                val pct = u.str("remainingPct")?.toDoubleOrNull()?.roundToInt()
                "${u.optString("label")}: ${pct?.let { "$it% left" } ?: "unknown"}" +
                    (u.optLong("resetsAt").takeIf { it > 0 }?.let { " · resets ${dateTime(it)}" } ?: "")
            }.ifEmpty { "No reading yet" })
        org.error?.let { ErrorBanner(it) }
        usage.error?.let { ErrorBanner(it) }
    }
}
