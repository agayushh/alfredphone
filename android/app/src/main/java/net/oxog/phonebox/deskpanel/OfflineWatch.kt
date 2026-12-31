package net.oxog.phonebox.deskpanel

/**
 * Decides when to say that the computer cannot be reached. Only time during which this phone itself had internet counts, and
 * it is said once until the computer answers again. Free of Android types; [PromptAlertService] asks it. Main thread only.
 */
class OfflineWatch(private val waitMs: Long = WAIT_MS) {
    private var since = 0L
    private var told = false

    /** Counting starts over, when the connection is wanted again. */
    fun restart(now: Long) { since = now; told = false }

    /** The computer said something at [now]; true when the notification that it is away has to go. */
    fun heard(now: Long): Boolean {
        since = maxOf(since, now)
        return told.also { told = false }
    }

    /** An attempt to reach it failed. Since when it has been away, when that is to be said now. */
    fun failed(now: Long, phoneOnline: Boolean): Long? {
        if (!phoneOnline) { since = now; return null }
        if (told || now - since < waitMs) return null
        told = true
        return since
    }

    companion object {
        const val WAIT_MS = 10 * 60_000L
        /** How often a sleeping phone looks whether its connection still lives. */
        const val CHECK_MS = 15 * 60_000L
    }
}
