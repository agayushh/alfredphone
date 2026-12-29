package net.oxog.phonebox.deskpanel

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** Alfred's own build: its own application id, no way to install apps (never upstream's), and it can look up a caller's name. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class StoreTest {
    private val context: Context = RuntimeEnvironment.getApplication()

    private fun permissions() =
        context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions!!.toList()

    private fun hasUpdateReceiver() = try {
        context.packageManager.getReceiverInfo(ComponentName(context, "net.oxog.phonebox.deskpanel.AppUpdate\$Receiver"), 0)
        true
    } catch (_: PackageManager.NameNotFoundException) { false }

    @Test
    fun cannotUpdateItself() {
        assertFalse(BuildConfig.FROM_PLAY)
        assertEquals("com.agayushh.alfred", context.packageName)
        assertFalse(Manifest.permission.REQUEST_INSTALL_PACKAGES in permissions())
        assertFalse(hasUpdateReceiver())
    }

    @Test
    fun canAskForContacts() {
        assertTrue(Manifest.permission.READ_CONTACTS in permissions())
    }
}
