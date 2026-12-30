package net.oxog.phonebox.deskpanel

/**
 * What the panel gives up to save the phone's battery while it is unplugged. Free of Android types so it runs on a plain
 * JVM; [MainActivity] applies it. Plugged in, nothing changes.
 */
object BatteryPolicy {
    /** At this charge or less the screen is no longer held on. */
    const val LOW_PERCENT = 20

    /** The phone's own battery: [plugged] is on any power, also when it is full or held at a charge limit. */
    data class Power(val level: Int, val plugged: Boolean, val charging: Boolean)

    /**
     * Whether the panel keeps the screen on. [offAfterMinutes] is the panel's choice (0 keeps the clock on), [idleMs] the
     * time since the last touch, [attention] a permission request or a running focus timer.
     */
    fun keepScreenOn(power: Power?, offAfterMinutes: Int, idleMs: Long, attention: Boolean): Boolean {
        if (power == null || power.plugged || attention) return true
        if (power.level in 0..LOW_PERCENT) return false
        return offAfterMinutes <= 0 || idleMs < offAfterMinutes * 60_000L
    }

    /** The rate to ask for on battery: the lowest known, and 60 when the phone names only faster ones. */
    fun slowRate(rates: List<Float>): Float = minOf(60f, rates.minOrNull() ?: 60f)
}
