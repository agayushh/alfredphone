package net.oxog.phonebox.deskpanel

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After a restart the clipboard and prompt services would otherwise stay off until the panel is opened, with their switches still on. */
class BridgeBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        ClipboardService.sync(context)
        PromptAlertService.sync(context)
    }
}
