package net.oxog.phonebox.deskpanel

import org.json.JSONObject

/**
 * What the computer tells this phone once while the panel is not in front, such as the end of a long Claude Code turn. Free
 * of Android types so it runs on a plain JVM; [PromptAlertService] shows them.
 */
object Notices {
    /** [key] is what it is about: a newer one takes the older one's place. [at] is on this phone's clock. */
    data class Notice(val id: String, val key: String, val title: String, val text: String, val at: Long)

    /** The notices of one "notices" event; null when it is not one. */
    fun parse(event: String, data: String, now: Long): List<Notice>? {
        if (event != "notices") return null
        return try {
            val root = JSONObject(data)
            val offset = now - root.getLong("now")
            val items = root.getJSONArray("items")
            (0 until items.length()).mapNotNull { i ->
                val o = items.getJSONObject(i)
                val n = Notice(o.optString("id"), o.optString("key"), o.optString("title"), o.optString("text"), o.optLong("at") + offset)
                n.takeIf { it.id.isNotEmpty() && it.key.isNotEmpty() && it.title.isNotBlank() }
            }
        } catch (_: Exception) { null }
    }

    /** Whether this phone is to say it when the computer cannot be reached; null when the event does not tell. */
    fun watch(event: String, data: String): Boolean? = if (event != "notices") null
        else try { JSONObject(data).let { if (it.has("watch")) it.getBoolean("watch") else null } } catch (_: Exception) { null }

    /** Those to show now: not shown before ([seen]), and not from a time the panel was in front ([after]). */
    fun fresh(list: List<Notice>, seen: Set<String>, after: Long): List<Notice> = list.filter { it.id !in seen && it.at > after }
}
