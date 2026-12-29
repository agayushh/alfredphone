package net.oxog.phonebox.deskpanel

import android.content.Context

/**
 * Alfred never updates itself: the only releases it could fetch are upstream PhoneBox's, which would replace this build.
 * Build and install it with adb (see README). The panel's bridge keeps the calls, and they do nothing.
 */
@Suppress("UNUSED_PARAMETER")
class AppUpdate(context: Context, link: AgentLink) {
    fun start() {}
    fun close() {}

    companion object {
        var onState: ((String) -> Unit)? = null
        fun onPanelResumed() {}
    }
}
