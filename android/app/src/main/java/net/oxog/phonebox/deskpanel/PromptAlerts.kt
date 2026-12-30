package net.oxog.phonebox.deskpanel

import org.json.JSONObject

/**
 * What the notifications for Claude Code's prompts may show and do ([PromptAlertService]). Free of Android types so it runs
 * on a plain JVM. A prompt is only ever answered by the owner's tap: nothing here answers one.
 */
object PromptAlerts {
    /** A request longer than this, in characters or lines, is read in the app: a notification would cut it. */
    const val MAX_SHOWN = 300
    const val MAX_LINES = 6

    /** One waiting prompt, as GET /api/alfred/alerts tells it. [whole] is false when the computer sent only its beginning. */
    data class Prompt(
        val id: String, val kind: String, val reply: Boolean, val project: String, val machine: String?, val tool: String,
        val detail: String, val whole: Boolean, val highRisk: Boolean, val expiresAt: Long,
    ) {
        val permission get() = kind == "permission"
    }

    /** The prompts of one "prompts" event, with [Prompt.expiresAt] on this phone's clock ([now]); null when it is not one. */
    fun parse(event: String, data: String, now: Long): List<Prompt>? {
        if (event != "prompts") return null
        return try {
            val root = JSONObject(data)
            val offset = now - root.getLong("now")
            val items = root.getJSONArray("items")
            (0 until items.length()).mapNotNull { i ->
                val o = items.getJSONObject(i)
                val id = o.optString("id")
                // the id goes into a request path: anything but the agent's own form is no prompt of its
                if (!Regex("[A-Za-z0-9_-]{1,64}").matches(id)) return@mapNotNull null
                Prompt(id, o.optString("kind"), o.optBoolean("reply"), o.optString("project"),
                    if (o.isNull("machine")) null else o.optString("machine").ifEmpty { null },
                    o.optString("tool"), o.optString("detail"), o.optBoolean("whole"),
                    // a prompt that does not say is a high-risk one
                    o.optBoolean("highRisk", true), o.optLong("expiresAt") + offset)
            }
        } catch (_: Exception) { null }
    }

    /** Whether the notification shows all of the request. */
    fun shownWhole(p: Prompt): Boolean = p.whole && p.detail.length <= MAX_SHOWN && p.detail.count { it == '\n' } < MAX_LINES

    /** Allow is offered only for an ordinary request that can be read right there. */
    fun offersAllow(p: Prompt): Boolean = p.permission && !p.highRisk && p.detail.isNotBlank() && shownWhole(p)

    fun offersDeny(p: Prompt): Boolean = p.permission

    enum class Answer { SEND, UNLOCK_FIRST, OPEN_APP, GONE }

    /**
     * What a tap on a notification's button does. [p] is the prompt as it is known now, null when it is not waiting any
     * more; [locked] is whether the keyguard shows. Denying is safe on a locked phone, allowing is not.
     */
    fun onTap(allow: Boolean, p: Prompt?, locked: Boolean, now: Long): Answer = when {
        p == null || p.expiresAt <= now -> Answer.GONE
        !allow -> if (offersDeny(p)) Answer.SEND else Answer.OPEN_APP
        !offersAllow(p) -> Answer.OPEN_APP
        locked -> Answer.UNLOCK_FIRST
        else -> Answer.SEND
    }

    /** The notification's title: what is asked and where. */
    fun title(p: Prompt): String = when {
        p.reply -> "Claude finished"
        !p.permission -> "Claude has a question"
        p.highRisk -> "High risk: ${p.tool}"
        else -> p.tool
    } + (if (p.project.isNotBlank()) " · ${p.project}" else "") + (p.machine?.let { " · $it" } ?: "")

    /** Its text. A request it cannot show whole is not begun: half a command reads like all of one. */
    fun text(p: Prompt): String = when {
        p.reply -> "Open Alfred to reply."
        !p.permission -> "Open Alfred to answer."
        p.highRisk -> "Open Alfred to read the whole request."
        !shownWhole(p) || p.detail.isBlank() -> "Too long to show here. Open Alfred to read it."
        else -> p.detail
    }

    /** What a notification says instead on a locked phone that hides its contents: never the request or the project. */
    fun publicTitle(p: Prompt): String = if (p.permission) "Claude Code asks for permission" else "Claude Code is waiting for you"

    /** The connection runs only while the panel, which has its own, is not in front. */
    fun wantsConnection(switchOn: Boolean, panelInFront: Boolean): Boolean = switchOn && !panelInFront
}
