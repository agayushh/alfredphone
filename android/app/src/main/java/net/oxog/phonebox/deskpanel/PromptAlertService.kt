package net.oxog.phonebox.deskpanel

import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.text.format.DateFormat
import java.util.Date
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * Claude Code's prompts as notifications while the panel is not in front or the screen is off. Off until the owner turns it
 * on (Customise › Prompts). It holds one connection that the computer writes to only when the list of prompts changes, and
 * about once a minute; there is none while the panel is in front, which has its own. It holds no wake lock but for a moment
 * when it has lost the computer: an arriving event wakes the phone by itself. What each notification shows and offers is
 * decided in [PromptAlerts]. The same connection brings the computer's [Notices].
 */
class PromptAlertService : Service() {
    private var stream: AgentStream? = null
    private var link: AgentLink? = null
    private val main = Handler(Looper.getMainLooper())
    /** Builds and closes links and sends answers, off the main thread and one after the other. */
    private val worker = Executors.newSingleThreadExecutor()
    /** Which connection is the current one; what an older one still delivers is dropped. */
    @Volatile private var generation = 0
    /** The last attempt failed: a network that comes back is tried at once instead of after the back-off. */
    @Volatile private var failing = false
    /** The prompts as last told. Main thread only. */
    private var prompts: Map<String, PromptAlerts.Prompt> = emptyMap()
    /** The panel was in front when last looked: what happened until it left was on its screen. */
    private var panelWasInFront = false
    private val offline = OfflineWatch()
    /** When the computer last said anything, on the clock that runs on while the phone sleeps. */
    @Volatile private var aliveAt = 0L
    private var network: ConnectivityManager.NetworkCallback? = null

    /** Another computer was chosen, paired or forgotten: the link read them when it was built. */
    private val pairingChanged = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        main.post { if (stream != null && BridgeClip.pairingChangeNeedsNewLink(key)) { disconnect(); apply() } }
    }

    private val notifications get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = this
        getSharedPreferences(AgentLink.PAIRING_PREFS, Context.MODE_PRIVATE).registerOnSharedPreferenceChangeListener(pairingChanged)
        if (Build.VERSION.SDK_INT >= 24) {
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    main.post { if (failing && stream != null) { disconnect(); apply() } }
                }
            }
            try {
                (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).registerDefaultNetworkCallback(callback)
                network = callback
            } catch (_: Exception) {} // too many callbacks: the back-off alone finds the computer again
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try { goForeground() } catch (e: Exception) { // Android 12+ refuses it from the background
            stopSelf()
            return START_NOT_STICKY
        }
        if (!BridgePrefs.promptAlertsEnabled(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        val id = intent?.data?.schemeSpecificPart
        if (id != null && (intent.action == ALLOW || intent.action == DENY)) tapped(id, intent.action == ALLOW)
        if (intent?.action == CHECK) lookForComputer()
        apply()
        return START_STICKY
    }

    /** Connects or disconnects to match the switch and the panel. Main thread only. */
    private fun apply() {
        if (MainActivity.panelInFront) panelWasInFront = true
        else if (panelWasInFront) {
            panelWasInFront = false
            BridgePrefs.setNoticesAfter(this, System.currentTimeMillis())
        }
        val want = PromptAlerts.wantsConnection(BridgePrefs.promptAlertsEnabled(this), MainActivity.panelInFront)
        if (want && stream == null && link == null) {
            if (!watching) offline.restart(System.currentTimeMillis())
            watching = true
            connect()
            planLook()
        } else if (!want) {
            watching = false
            disconnect()
            notifications.cancel(OFFLINE_TAG, NOTICE) // the panel says it itself
            look()?.let { alarms.cancel(it) }
            show(emptyList()) // the panel shows them itself
        }
    }

    private fun connect() {
        val mine = ++generation
        val app = applicationContext
        run {
            val fresh = try { AgentLink(app) } catch (_: Exception) { null }
            main.post {
                if (fresh == null) return@post
                if (mine != generation) { run { fresh.close() }; return@post }
                link = fresh
                stream = AgentStream(
                    fresh, "/api/alfred/alerts", readTimeoutMs = READ_TIMEOUT_MS,
                    // a laptop asleep for the night is asked every five minutes; a network that comes back starts over at once
                    retryMinMs = 2_000, retryMaxMs = RETRY_MAX_MS, quickRetries = 3, refusedRetryMs = RETRY_MAX_MS,
                    onFailure = { status ->
                        failing = true
                        main.post { if (mine == generation) { if (status == null) unreachable() else reached() } }
                    },
                    rotateOnWifi = false, onAlive = { aliveAt = SystemClock.elapsedRealtime() },
                ) { event, data ->
                    val now = System.currentTimeMillis()
                    if (event == "open") failing = false
                    if (event != "close") main.post { if (mine == generation) reached() }
                    Notices.watch(event, data)?.let { on -> main.post { if (mine == generation && on != BridgePrefs.watchComputer(this)) { BridgePrefs.setWatchComputer(this, on); planLook() } } }
                    PromptAlerts.parse(event, data, now)?.let { list -> main.post { if (mine == generation) show(list) } }
                    Notices.parse(event, data, now)?.let { list -> main.post { if (mine == generation) tell(list) } }
                }.also { it.start() }
            }
        }
    }

    private fun disconnect() {
        generation++
        failing = false
        stream?.stop()
        stream = null
        link?.let { old -> run { old.close() } }
        link = null
    }

    private fun run(work: () -> Unit) {
        try { worker.execute { try { work() } catch (_: Exception) {} } } catch (_: RejectedExecutionException) {}
    }

    // ---------------------------------------------------------------- the computer cannot be reached

    /** [apply] wants the connection: [offline] goes on counting while it is only built again. Main thread only. */
    private var watching = false
    private val alarms get() = getSystemService(Context.ALARM_SERVICE) as AlarmManager

    private fun reached() {
        if (offline.heard(System.currentTimeMillis())) notifications.cancel(OFFLINE_TAG, NOTICE)
    }

    private fun unreachable() {
        if (!BridgePrefs.watchComputer(this)) return
        val since = offline.failed(System.currentTimeMillis(), phoneOnline()) ?: return
        post(Notices.Notice("", OFFLINE_TAG, getString(R.string.offline_title),
            getString(R.string.offline_text, DateFormat.getTimeFormat(this).format(Date(since))), System.currentTimeMillis()))
    }

    /** Internet of this phone's own: a VPN counts as connected without any. */
    private fun phoneOnline(): Boolean {
        if (Build.VERSION.SDK_INT < 23) return true
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        @Suppress("DEPRECATION") // the replacement is a callback that stays registered
        return cm.allNetworks.any { n ->
            cm.getNetworkCapabilities(n)?.let {
                it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) && it.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            } == true
        }
    }

    private fun look(create: Boolean = false): PendingIntent? {
        val intent = Intent(this, PromptAlertService::class.java).setAction(CHECK)
        val flags = (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0) or if (create) PendingIntent.FLAG_UPDATE_CURRENT else PendingIntent.FLAG_NO_CREATE
        return if (Build.VERSION.SDK_INT >= 26) PendingIntent.getForegroundService(this, 1, intent, flags) else PendingIntent.getService(this, 1, intent, flags)
    }

    /**
     * A computer that lost its power says no goodbye, and a sleeping phone does not count the silence: an inexact alarm looks
     * every quarter of an hour, beside the ping that wakes the phone every minute while all is well.
     */
    private fun planLook() {
        if (!watching || !BridgePrefs.watchComputer(this)) { look()?.let { alarms.cancel(it) }; return }
        val at = SystemClock.elapsedRealtime() + OfflineWatch.CHECK_MS
        val pending = look(create = true) ?: return
        if (Build.VERSION.SDK_INT >= 23) alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
        else alarms.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pending)
    }

    private fun lookForComputer() {
        planLook()
        if (!watching || SystemClock.elapsedRealtime() - aliveAt < READ_TIMEOUT_MS) return
        // long enough for one attempt over each way there is; it is let go by itself
        (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PhoneBox:look").acquire(LOOK_MS)
        disconnect() // [apply], which follows, tries anew
    }

    // ---------------------------------------------------------------- the notifications

    /** Posts new prompts and takes back those that are answered or over. */
    private fun show(list: List<PromptAlerts.Prompt>) {
        val next = list.associateBy { it.id }
        (prompts.keys - next.keys).forEach { notifications.cancel(it, PROMPT) }
        next.values.filter { it.id !in prompts }.forEach { post(it) }
        prompts = next
    }

    /** [note] replaces the text after a tap that could not be carried out. */
    private fun post(p: PromptAlerts.Prompt, note: String? = null) {
        val text = PromptAlerts.text(p)
        val n = builder(PROMPT_CHANNEL, getString(R.string.prompts_channel), NotificationManager.IMPORTANCE_HIGH)
            .setContentTitle(PromptAlerts.title(p))
            .setContentText(note ?: text)
            .setStyle(Notification.BigTextStyle().bigText(if (note == null) text else "$note\n\n$text"))
            .setContentIntent(openPanel())
            .setWhen(System.currentTimeMillis()).setShowWhen(true)
            .setOnlyAlertOnce(true)
            .setLocalOnly(true) // not on a watch, which may be unlocked while the phone is not
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(if (Build.VERSION.SDK_INT >= 23) Notification.CATEGORY_REMINDER else Notification.CATEGORY_STATUS)
        val hidden = builder(PROMPT_CHANNEL, getString(R.string.prompts_channel), NotificationManager.IMPORTANCE_HIGH)
            .setContentTitle(PromptAlerts.publicTitle(p)).setContentIntent(openPanel())
        if (PromptAlerts.offersDeny(p)) action(p, false).let { n.addAction(it); hidden.addAction(it) }
        if (PromptAlerts.offersAllow(p)) n.addAction(action(p, true))
        if (Build.VERSION.SDK_INT >= 26) n.setTimeoutAfter((p.expiresAt - System.currentTimeMillis()).coerceAtLeast(1))
        notifications.notify(p.id, PROMPT, n.setPublicVersion(hidden.build()).build())
    }

    /** Shows each notice once. It stays when the connection ends: it is news, not a request that could be over. */
    private fun tell(list: List<Notices.Notice>) {
        val seen = BridgePrefs.noticesSeen(this)
        Notices.fresh(list, seen, BridgePrefs.noticesAfter(this)).forEach { post(it) }
        val ids = list.map { it.id }.toSet()
        if (ids != seen) BridgePrefs.setNoticesSeen(this, ids)
    }

    private fun post(n: Notices.Notice) {
        val name = getString(R.string.notices_channel)
        val hidden = builder(NOTICE_CHANNEL, name, NotificationManager.IMPORTANCE_DEFAULT)
            .setContentTitle(getString(R.string.notices_public)).setContentIntent(openPanel())
        val shown = builder(NOTICE_CHANNEL, name, NotificationManager.IMPORTANCE_DEFAULT)
            .setContentTitle(n.title).setContentText(n.text).setStyle(Notification.BigTextStyle().bigText(n.text))
            .setContentIntent(openPanel()).setAutoCancel(true)
            .setWhen(n.at).setShowWhen(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(hidden.build())
            .setCategory(Notification.CATEGORY_STATUS)
        notifications.notify(n.key, NOTICE, shown.build())
    }

    private fun builder(channel: String, name: String, importance: Int): Notification.Builder {
        val b = if (Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(NotificationChannel(channel, name, importance))
            Notification.Builder(this, channel)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).apply {
                if (importance == NotificationManager.IMPORTANCE_HIGH) setPriority(Notification.PRIORITY_HIGH).setDefaults(Notification.DEFAULT_ALL)
                else setPriority(Notification.PRIORITY_MIN)
            }
        }
        return b.setSmallIcon(R.drawable.ic_tile)
    }

    private fun openPanel(): PendingIntent {
        val immutable = if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        return PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            immutable or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun action(p: PromptAlerts.Prompt, allow: Boolean): Notification.Action {
        // the id is part of the intent's data, so each prompt has buttons of its own
        val intent = Intent(this, PromptAlertService::class.java).setAction(if (allow) ALLOW else DENY).setData(Uri.fromParts("alfred-prompt", p.id, null))
        val immutable = if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0
        val tap = if (Build.VERSION.SDK_INT >= 26) PendingIntent.getForegroundService(this, 0, intent, immutable or PendingIntent.FLAG_UPDATE_CURRENT)
            else PendingIntent.getService(this, 0, intent, immutable or PendingIntent.FLAG_UPDATE_CURRENT)
        @Suppress("DEPRECATION") // the Icon-based builder is API 23, the app installs on 21
        val action = Notification.Action.Builder(R.drawable.ic_tile, getString(if (allow) R.string.prompts_allow else R.string.prompts_deny), tap)
        // Android asks to unlock first; [tapped] checks it again, also for the versions before
        if (allow && Build.VERSION.SDK_INT >= 31) action.setAuthenticationRequired(true)
        return action.build()
    }

    // ---------------------------------------------------------------- a tap on Allow or Deny

    private fun locked() = (getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked

    /** [tries]: Android runs the button while the lock screen it just opened is still going away. */
    private fun tapped(id: String, allow: Boolean, tries: Int = 10) {
        val p = prompts[id]
        when (PromptAlerts.onTap(allow, p, locked(), System.currentTimeMillis())) {
            PromptAlerts.Answer.SEND -> send(p!!, allow)
            PromptAlerts.Answer.UNLOCK_FIRST ->
                if (tries > 0) main.postDelayed({ tapped(id, allow, tries - 1) }, 150) else post(p!!, getString(R.string.prompts_unlock))
            PromptAlerts.Answer.OPEN_APP -> post(p!!, getString(R.string.prompts_open))
            // a process that was just started does not know the prompt yet: the list brings it back if it still waits
            PromptAlerts.Answer.GONE -> notifications.cancel(id, PROMPT)
        }
    }

    private fun send(p: PromptAlerts.Prompt, allow: Boolean) {
        val via = link
        run {
            // the panel came to the front between the notification and the tap: its connection is closed, not its pairing
            val used = via ?: AgentLink(applicationContext)
            val code = try {
                used.request("POST", "/api/approvals/${p.id}?decision=${if (allow) "allow" else "deny"}&via=notification").let { it.body.close(); it.code }
            } finally { if (via == null) used.close() }
            main.post {
                // 404: answered on the computer meanwhile. Anything else never reached it, so the prompt stays.
                if (code < 300 || code == 404) notifications.cancel(p.id, PROMPT)
                else if (p.id in prompts) post(p, getString(R.string.prompts_unreachable))
            }
        }
    }

    private fun goForeground() {
        val n = builder(CONNECTION_CHANNEL, getString(R.string.prompts_connection_channel), NotificationManager.IMPORTANCE_LOW)
            .setContentTitle(getString(R.string.prompts_connection_title)).setContentIntent(openPanel()).setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(CONNECTION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        else startForeground(CONNECTION, n)
    }

    override fun onDestroy() {
        running = null
        getSharedPreferences(AgentLink.PAIRING_PREFS, Context.MODE_PRIVATE).unregisterOnSharedPreferenceChangeListener(pairingChanged)
        watching = false
        look()?.let { alarms.cancel(it) }
        network?.let { try { (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it) } catch (_: Exception) {} }
        disconnect()
        main.removeCallbacksAndMessages(null)
        show(emptyList())
        worker.shutdown()
        super.onDestroy()
    }

    companion object {
        private const val ALLOW = "net.oxog.phonebox.deskpanel.PROMPT_ALLOW"
        private const val DENY = "net.oxog.phonebox.deskpanel.PROMPT_DENY"
        private const val CHECK = "net.oxog.phonebox.deskpanel.LOOK_FOR_COMPUTER"
        private const val OFFLINE_TAG = "offline"
        private const val LOOK_MS = 15_000L
        private const val PROMPT_CHANNEL = "prompts"
        private const val CONNECTION_CHANNEL = "prompts-connection"
        private const val NOTICE_CHANNEL = "notices"
        private const val CONNECTION = 8
        private const val PROMPT = 9
        private const val NOTICE = 10
        /** The computer writes at least once a minute (AlfredRemoteApi.AlertsBeatMs). */
        private const val READ_TIMEOUT_MS = 150_000
        private const val RETRY_MAX_MS = 300_000L

        private var running: PromptAlertService? = null

        /** The panel went to the front or left it. Main thread only. */
        fun panelMoved() { running?.apply() }

        /** Starts or stops the service to match the switch; nothing at all while it was never on. */
        fun sync(context: Context) {
            val app = context.applicationContext
            val intent = Intent(app, PromptAlertService::class.java)
            BridgeEntryPoints.updateBoot(app)
            if (!BridgePrefs.promptAlertsEnabled(app)) {
                if (running != null) app.stopService(intent)
                return
            }
            if (running != null) { panelMoved(); return }
            try {
                if (Build.VERSION.SDK_INT >= 26) app.startForegroundService(intent) else app.startService(intent)
            } catch (_: Exception) {} // Android 12+ refuses a foreground start from the background: the panel's next resume starts it
        }

        /** Whether Android lets the app show notifications at all. */
        fun allowed(context: Context): Boolean = Build.VERSION.SDK_INT < 24 ||
            (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).areNotificationsEnabled()
    }
}
