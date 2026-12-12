package dev.taskdesk.mobile.vault

import android.app.Application
import dev.taskdesk.mobile.Pairing
import dev.taskdesk.mobile.api.Api
import dev.taskdesk.mobile.api.json
import dev.taskdesk.mobile.secure.Auth
import dev.taskdesk.mobile.secure.Cancelled
import dev.taskdesk.mobile.secure.Crypto
import dev.taskdesk.mobile.secure.GuardKey
import dev.taskdesk.mobile.secure.LoginsKey
import dev.taskdesk.mobile.secure.SealPurpose
import dev.taskdesk.mobile.secure.SecretStore
import dev.taskdesk.mobile.secure.Signed
import dev.taskdesk.mobile.tr
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** One request that waits for the person's approval, for the popup and a task's card (ios PendingApproval). */
sealed class Pending(val id: String, val taskId: String?) {
    class Mac(val g: MacGrant) : Pending("m:" + g.id, g.taskId)
    class Login(val g: LoginGrant, val page: LoginsPage) : Pending("l:" + g.id, g.taskId)
    class Connector(val g: VaultGrant, val page: VaultPage) : Pending("c:" + g.id, g.taskId)
    class Sms(val r: SmsRequest) : Pending("s:" + r.id, r.taskId)

    val path: String get() = when (this) {
        is Mac -> "/api/vault/mac/${g.id}"
        is Login -> "/api/vault/logins/${g.id}"
        is Connector -> "/api/vault/grants/${g.id}"
        is Sms -> "/api/vault/sms/${r.id}"
    }
    val title: String get() = when (this) {
        is Mac -> tr("Your computer?")
        is Login -> when (g.kind) { "change" -> tr("Change in 1Password?"); "card" -> tr("Pay on {sites}?", "sites" to g.sites.joinToString(", ")); "secret" -> tr("Use {sites}?", "sites" to g.sites.joinToString(", ")); else -> tr("Login for {sites}?", "sites" to g.sites.joinToString(", ")) }
        is Connector -> tr("Protected account?")
        is Sms -> tr("SMS code for {site}?", "site" to r.site)
    }
}

/**
 * The state of the Protected pages and the approval popup (ios VaultView, MacView, WebLoginsSections, SMSSections,
 * ApprovalCenter): GET /api/vault every few seconds while the app is in front, and the actions behind their buttons.
 */
class VaultModel(private val app: Application, private val scope: CoroutineScope, private val pairing: MutableStateFlow<Pairing?>) {
    val page = MutableStateFlow<VaultPage?>(null)
    val mac = MutableStateFlow<MacPage?>(null)
    val error = MutableStateFlow<String?>(null)
    val busy = MutableStateFlow<String?>(null)
    val note = MutableStateFlow<Note?>(null)
    /** The code of a pairing in progress (both screens show it). */
    val pairCode = MutableStateFlow<String?>(null)
    /** Paired: the computer's logins key and the code, until the person says the computer showed that code. */
    val confirmLogins = MutableStateFlow<Pair<String, String>?>(null)
    private val prefs = app.getSharedPreferences("protected", 0)
    /** How long one approval of the computer lasts (this phone's setting, minutes; 0 = every time). */
    val window = MutableStateFlow(prefs.getInt("macWindow", 120).takeIf { w -> Signed.windows.any { it.first == w } } ?: 120)
    /** The popup: requests put off with Later, and the last decision for a moment. */
    val later = MutableStateFlow<Set<String>>(emptySet())
    val result = MutableStateFlow<Pair<String, Note>?>(null)
    /** A request a task's card or a push asked to bring to the front. */
    val front = MutableStateFlow<String?>(null)
    /** Settings shows the Protected or Your computer page (they read /api/mac too, and more often). */
    var onPage = false
    private var poller: Job? = null
    private var triedAdd = false

    private val api: Api? get() = pairing.value?.let(::Api)

    /** The Mac guard key's public half, when this phone has one (to tell whether the computer's paired phone is this one). */
    val myGuardKey = MutableStateFlow(GuardKey.existingPublicKey())

    fun start() {
        if (poller?.isActive == true) return
        poller = scope.launch {
            while (isActive) {
                load(quiet = true)
                delay(if (onPage) 3_000 else 6_000)
            }
        }
    }

    fun stop() { poller?.cancel(); poller = null }

    fun addMacLoginsLater(k: String) { scope.launch { addMacLogins(k) } }

    fun setWindow(m: Int) { window.value = m; prefs.edit().putInt("macWindow", m).apply() }

    /** The Mac's logins key the last pairing's code covered, kept on this phone (never taken from the server later). */
    private var pairedLoginsKey: String?
        get() = prefs.getString("pairedLoginsKey", null)
        set(v) { prefs.edit().apply { if (v == null) remove("pairedLoginsKey") else putString("pairedLoginsKey", v) }.apply() }

    suspend fun load(quiet: Boolean = false) {
        val a = api ?: return
        try {
            val text = a.call("/api/vault?platform=android")
            val p = json.decodeFromString(VaultPage.serializer(), text)
            p.logins?.let { l ->
                ItemVaults.add(app, l.person, l.vaults.filter { it.tier == "item" }.map { it.slug } + l.listTokens.orEmpty().keys + l.grants.flatMap { it.itemTokens.orEmpty().keys })
            }
            page.value = p
            if (onPage) mac.value = runCatching { json.decodeFromString(MacPage.serializer(), a.call("/api/mac")) }.getOrNull() ?: mac.value
            error.value = null
            myGuardKey.value = GuardKey.existingPublicKey()
            val ids = pending().map { it.id }.toSet()
            later.value = later.value intersect ids
            // Paired, but the computer's logins key is not added yet: ask once per visit.
            val g = p.mac
            val k = pairedLoginsKey
            if (onPage && !triedAdd && busy.value == null && confirmLogins.value == null && g != null && pairedHere(g) && k != null && g.loginsMac != k && p.logins?.macToAdd != null) {
                triedAdd = true
                scope.launch { addMacLogins(k) }
            }
        } catch (e: Exception) {
            if (!quiet) error.value = e.message
        }
    }

    fun refresh() { scope.launch { load() } }
    fun openPage(on: Boolean) { onPage = on; if (on) { triedAdd = false; refresh() } }

    /** Every open request, oldest kind first (the popup shows the first one not put off). */
    fun pending(p: VaultPage? = page.value): List<Pending> {
        p ?: return emptyList()
        return buildList {
            // Only the paired phone can sign a grant the computer takes: others would only see it fail.
            p.mac?.takeIf(::pairedHere)?.grants.orEmpty().filter { it.state == "pending" }.forEach { add(Pending.Mac(it)) }
            p.logins?.let { l -> l.grants.filter { it.state == "pending" }.forEach { add(Pending.Login(it, l)) } }
            // A connector's sign-in lives on the phone that added it: another phone of the person could only fail.
            p.grants.filter { g -> g.state == "pending" && p.accounts.any { it.id == g.account && hasSignIn(it) } }
                .forEach { add(Pending.Connector(it, p)) }
            p.sms.filter { it.state == "pending" }.forEach { add(Pending.Sms(it)) }
        }
    }

    fun putOff(id: String) { later.value = later.value + id }
    fun show(id: String) { later.value = later.value - id; front.value = id }
    /** A notification's request (its bare id): in front of the popup once it is loaded. */
    fun showGrant(grant: String) {
        // A computer asking to be paired (push.ts `grant: pair-<id>`) is no approval request: its page shows it.
        if (grant.startsWith("pair-")) return
        later.value = later.value.filterNot { it.substringAfter(':') == grant }.toSet(); front.value = grant
    }

    private fun finish(id: String, n: Note?) {
        if (n != null) {
            note.value = n
            result.value = id to n
            scope.launch { delay(if (n.ok) 1_400 else 3_500); if (result.value?.first == id) result.value = null }
        }
        if (front.value == id) front.value = null
        refresh()
    }

    // Decisions (the same for the popup and the pages)

    fun approve(item: Pending, code: String? = null, typed: Boolean = true, sender: String? = null) {
        val a = api ?: return
        if (busy.value != null) return
        busy.value = item.id
        scope.launch {
            try {
                val n = when (item) {
                    is Pending.Mac -> Approve.mac(a, item.g, window.value)
                    is Pending.Login -> Approve.login(a, app, item.g, item.page)
                    is Pending.Connector -> Approve.connector(a, app, item.g, item.page)
                    is Pending.Sms -> Approve.sms(a, item.r, SmsCode.clean(code.orEmpty()), typed, sender)
                }
                finish(item.id, n)
            } finally { busy.value = null }
        }
    }

    fun deny(item: Pending) {
        val a = api ?: return
        scope.launch { finish(item.id, Approve.deny(a, item.path)) }
    }

    fun retry(path: String) {
        val a = api ?: return
        scope.launch {
            Approve.retry(a, path).onSuccess { refresh() }.onFailure { note.value = Note(false, it.message ?: tr("Failed.")) }
        }
    }

    /** End now: a connector, a website login, or (signed) the computer's access. */
    fun end(path: String) {
        val a = api ?: return
        scope.launch {
            runCatching { a.call("$path/end", "POST", emptyMap()) }.onFailure { note.value = Note(false, it.message ?: tr("Failed.")) }
            refresh()
        }
    }

    fun endMac(g: MacGrant) {
        val a = api ?: return
        scope.launch {
            try {
                val text = Signed.revoke(g.id, g.mac)
                val signature = GuardKey.sign(text, tr("End the computer access now"), g.reason)
                a.call("/api/vault/mac/${g.id}/end", "POST", mapOf("text" to text, "signature" to signature), long = true)
            } catch (_: Cancelled) {
            } catch (e: Exception) { note.value = Note(false, e.message ?: tr("Failed.")) }
            refresh()
        }
    }

    // Protected connectors

    /** Sign in once at the provider; the refresh token stays here (behind the approval), Taskdesk gets provider + address. */
    fun addAccount(p: VaultProvider, write: Boolean, label: String) {
        val a = api ?: return
        busy.value = p.id
        scope.launch {
            try {
                val verifier = OAuth.verifier()
                val scope = p.signIn?.get(if (write) "write" else "read") ?: p.signInScope
                val code = OAuth.authorize(app, p, scope, verifier)
                val t = OAuth.token(p, mapOf("grant_type" to "authorization_code", "code" to code, "redirect_uri" to p.redirectUri, "code_verifier" to verifier, "scope" to scope))
                // A read-only account must stay read-only: the provider may hand out what the account granted before.
                if (!write && !OAuth.onlyReads(p.id, t.scope)) throw IllegalStateException(OAuth.moreThanRead(p))
                val refresh = t.refresh_token ?: throw IllegalStateException(tr("The provider gave no lasting sign-in (refresh token)."))
                val email = t.email ?: throw IllegalStateException(tr("The provider did not say which address this is."))
                val acc = json.decodeFromString(Added.serializer(), a.call("/api/vault/accounts", "POST", mapOf("provider" to p.id, "email" to email, "write" to write, "label" to label), long = true)).account
                Auth.confirm(tr("Keep the sign-in on this phone"), tr("{name}: tasks ask here before they use it", "name" to (acc.connector ?: acc.email)))
                SecretStore.save(app, acc.secretName, refresh)
                note.value = Note(true, tr("{name} is ready. Tasks ask here before they use it.", "name" to (acc.connector ?: acc.email)))
            } catch (_: Cancelled) {
                note.value = Note(false, tr("Not kept on this phone: remove the account and add it again."))
            } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            } catch (e: Exception) {
                note.value = Note(false, e.message ?: tr("Failed."))
            } finally { busy.value = null }
            load()
        }
    }

    @kotlinx.serialization.Serializable private data class Added(val account: VaultAccount)

    fun removeAccount(acc: VaultAccount) {
        val a = api ?: return
        SecretStore.delete(app, acc.secretName)
        scope.launch {
            runCatching { a.call("/api/vault/accounts/remove", "POST", mapOf("id" to acc.id)) }.onFailure { note.value = Note(false, it.message ?: tr("Failed.")) }
            load()
        }
    }

    fun hasSignIn(acc: VaultAccount) = SecretStore.has(app, acc.secretName)

    // Your computer: the Mac guard

    fun pairedHere(g: VaultMac) = g.paired && g.phone != null && g.phone == myGuardKey.value
    val loginsKeyToAdd: String? get() = pairedLoginsKey

    fun setMacAuto(on: Boolean) {
        val a = api ?: return
        val before = mac.value
        mac.value = before?.copy(auto = MacPage.Switch(on))
        scope.launch {
            runCatching { a.call("/api/mac/auto", "POST", mapOf("on" to on)) }.onFailure { mac.value = before; note.value = Note(false, it.message ?: tr("Failed.")) }
        }
    }

    /**
     * "I'm closing my computer" (server/closing.ts, POST /api/mac/closing): every task there moves to the server; the
     * answer says how many move and how many of them were working (the iPhone's Your computer page does the same).
     */
    fun closing() {
        val a = api ?: return
        if (busy.value == "closing") return
        busy.value = "closing"
        scope.launch {
            try {
                val r = json.parseToJsonElement(a.call("/api/mac/closing", "POST", emptyMap<String, Any?>(), long = true)).jsonObject
                val moving = r["moving"]?.jsonPrimitive?.intOrNull ?: 0
                val working = r["working"]?.jsonPrimitive?.intOrNull ?: 0
                note.value = Note(true, closingText(moving, working))
            } catch (e: Exception) {
                note.value = Note(false, e.message ?: tr("Failed."))
            } finally {
                if (busy.value == "closing") busy.value = null
            }
        }
    }

    /** A computer that asks to be paired: allow it (also a refused one) or refuse it (it stops asking). POST /api/mac/pairing. */
    fun pairing(id: String, allow: Boolean) = macCall("/api/mac/pairing", mapOf("allow" to allow, "mac" to id))

    /** A refused computer may ask again. */
    fun forgetRefused(id: String) = macCall("/api/mac/refused/forget", mapOf("mac" to id))

    private fun macCall(path: String, body: Map<String, Any>) {
        val a = api ?: return
        scope.launch {
            runCatching { a.call(path, "POST", body) }.onFailure { note.value = Note(false, it.message ?: tr("Failed.")) }
            mac.value = runCatching { json.decodeFromString(MacPage.serializer(), a.call("/api/mac")) }.getOrNull() ?: mac.value
        }
    }

    /** One pairing for everything (commit, then reveal; server/macguardsig.ts pairCode). */
    fun pair() {
        val a = api ?: return
        busy.value = "pair"
        confirmLogins.value = null
        scope.launch {
            try {
                val key = GuardKey.publicKey()
                myGuardKey.value = key
                val nonce = Crypto.nonce()
                val b = json.parseToJsonElement(a.call("/api/vault/mac/pair/begin", "POST", mapOf("commit" to Crypto.pairCommit(key, nonce)), long = true)).jsonObject
                val macNonce = b["macNonce"]?.jsonPrimitive?.contentOrNull
                if ((b["ok"] as? JsonPrimitive)?.booleanOrNull != true || macNonce == null) throw IllegalStateException(b["error"]?.jsonPrimitive?.contentOrNull ?: tr("The computer did not answer. Update Taskdesk on the computer."))
                val loginsKey = b["loginsKey"]?.jsonPrimitive?.contentOrNull
                pairedLoginsKey = null
                val code = Crypto.pairCode(key, loginsKey, nonce, macNonce)
                pairCode.value = code
                val o = json.parseToJsonElement(a.call("/api/vault/mac/pair", "POST", mapOf("publicKey" to key, "nonce" to nonce), long = true)).jsonObject
                pairCode.value = null
                if ((o["ok"] as? JsonPrimitive)?.booleanOrNull == true) {
                    if (loginsKey != null) {
                        confirmLogins.value = loginsKey to code
                        note.value = Note(true, tr("Your computer says yes. Confirm the code below."))
                    } else note.value = Note(true, tr("Computer guard is on, if your computer showed {code} and you clicked Trust. Your computer now asks here before it runs anything for the server.", "code" to code))
                } else note.value = Note(false, o["error"]?.jsonPrimitive?.contentOrNull ?: tr("The computer did not confirm."))
            } catch (e: Exception) {
                pairCode.value = null
                note.value = Note(false, e.message ?: tr("Failed."))
            } finally { busy.value = null }
            load()
        }
    }

    /** The person saw the same code on the computer (yes) or not (no). */
    fun confirmPairing(same: Boolean) {
        val c = confirmLogins.value ?: return
        confirmLogins.value = null
        if (!same) {
            note.value = Note(false, tr("Then something between your phone and your computer is wrong: nothing was sealed. Stop approvals on this phone below and turn them on again."))
            return
        }
        pairedLoginsKey = c.first
        triedAdd = true
        scope.launch { addMacLogins(c.first, c.second) }
    }

    /** One approval: signs the computer's logins key with the Mac guard key, opens this phone's copy of each on-request
     *  token and seals it to the computer's key right here. Only the new ciphertexts and the signature leave the phone. */
    suspend fun addMacLogins(macKey: String, code: String? = null) {
        val a = api ?: return
        val logins = page.value?.logins ?: return
        busy.value = "logins"
        try {
            val text = Signed.macKey(macKey)
            // The signature's own prompt is the approval; the logins key opens right after it (its short window).
            val signature = GuardKey.sign(text, tr("Approve website logins on your computer too"), code?.let { tr("Your computer (code {code}) approves with its fingerprint too", "code" to it) } ?: tr("Your paired computer approves with its fingerprint too"))
            val mine = LoginsKey.existing()?.let(Crypto::keyCode)
            val sealed = mutableMapOf<String, Any?>()
            for ((slug, box) in logins.macSeal.orEmpty()) {
                if (box == null || box.kid != mine) continue
                val token = LoginsKey.open(box, SealPurpose.RELEASE, logins.person, slug)
                sealed[slug] = Crypto.seal(token, macKey, SealPurpose.RELEASE, logins.person, slug).toMap()
            }
            // Linking: this phone's own vaults go to the computer too (its keep copies), so both show the same vaults.
            val keep = mutableMapOf<String, Any?>()
            for ((slug, box) in logins.macKeep.orEmpty()) {
                if (box == null || box.kid != mine) continue
                val token = LoginsKey.open(box, SealPurpose.KEEP, logins.person, slug)
                keep[slug] = Crypto.seal(token, macKey, SealPurpose.KEEP, logins.person, slug).toMap()
            }
            a.call("/api/vault/logins/mac/approve", "POST", mapOf("publicKey" to macKey, "text" to text, "signature" to signature, "sealed" to sealed, "keep" to keep))
            note.value = Note(true, tr("Website logins on request can now be approved on your computer too."))
        } catch (_: Cancelled) {
        } catch (e: Exception) {
            note.value = Note(false, e.message ?: tr("Failed."))
        } finally { busy.value = null }
        load()
    }

    /** Unpair (keep: the guard stays as set on the computer) or turn the guard off: signed here, so only this phone can. */
    fun unpair(g: VaultMac, keep: Boolean) {
        val a = api ?: return
        busy.value = "pair"
        scope.launch {
            try {
                var signed: Pair<String, String>? = null
                if (g.id != null && GuardKey.existingPublicKey() != null) {
                    val text = Signed.unpair(g.id, keep)
                    signed = text to GuardKey.sign(text, if (keep) tr("Stop approving your computer's requests on this phone") else tr("Turn the Computer guard off"), if (keep) tr("Your computer forgets this phone") else tr("The server may use your computer without asking again"))
                } else if (!keep) return@launch
                pairedLoginsKey = null
                confirmLogins.value = null
                pairCode.value = null
                var o: JsonObject = JsonObject(emptyMap())
                if (signed != null) o = json.parseToJsonElement(a.call("/api/vault/mac/unpair", "POST", mapOf("text" to signed.first, "signature" to signed.second, "queue" to keep), long = true)).jsonObject
                val ok = (o["ok"] as? JsonPrimitive)?.booleanOrNull == true
                if (!ok) runCatching { a.call("/api/vault/logins/mac/remove", "POST", emptyMap()) }
                note.value = when {
                    ok && (o["queued"] as? JsonPrimitive)?.booleanOrNull == true -> Note(true, tr("Stopped here. Your computer forgets this phone as soon as it is online again."))
                    ok -> Note(true, if (keep) (if (g.on == true) tr("This phone no longer approves. Your Computer guard stays as it is: requests now ask on the computer.") else tr("This phone no longer approves. Your Computer guard stays as it is: off.")) else tr("Computer guard is off."))
                    signed == null -> Note(true, tr("Stopped here."))
                    else -> Note(false, tr("Stopped here, but your computer did not take it ({error}). On the computer: Taskdesk ⇧D › Computer guard › Forget the phone. Turning it on again here also replaces it.", "error" to (o["error"]?.jsonPrimitive?.contentOrNull ?: tr("no answer"))))
                }
            } catch (_: Cancelled) {
            } catch (e: Exception) {
                note.value = Note(false, e.message ?: tr("Failed."))
            } finally { busy.value = null }
            load()
        }
    }

    // Website logins

    /** Makes this phone's logins key and sends its public half, signed with the Mac guard key. */
    fun setUpLogins(replace: Boolean) {
        val a = api ?: return
        val logins = page.value?.logins ?: return
        busy.value = "key"
        scope.launch {
            try {
                if (!LoginsKey.supported) throw IllegalStateException(tr("Website logins on request need Android 12 or newer."))
                GuardKey.publicKey()
                val pub = (if (replace) null else LoginsKey.existing()) ?: LoginsKey.make()
                val text = Signed.loginsKey(pub)
                val signature = GuardKey.sign(text, tr("Set up website logins on this phone"), tr("Only this phone opens your protected vaults"))
                a.call("/api/vault/logins/key", "POST", mapOf("publicKey" to pub, "text" to text, "signature" to signature, "replace" to replace))
                runCatching { Passwords.refresh(app, a) }
                note.value = Note(true, if (logins.paired == true) tr("Key {code} is set. Your computer gives this phone its vaults by itself within a few minutes.", "code" to Crypto.keyCode(pub)) else tr("Key {code} is set. Now add a vault.", "code" to Crypto.keyCode(pub)))
            } catch (_: Cancelled) {
            } catch (e: Exception) {
                note.value = Note(false, e.message ?: tr("Failed."))
            } finally { busy.value = null }
            load()
        }
    }

    fun syncLists() {
        val a = api ?: return
        val logins = page.value?.logins ?: return
        busy.value = "lists"
        scope.launch {
            try { note.value = Approve.syncLists(a, app, logins, null) } catch (_: Cancelled) {
            } catch (e: Exception) { note.value = Note(false, e.message ?: tr("Failed.")) } finally { busy.value = null }
            load()
        }
    }

    fun removeVault(v: LoginVaultInfo) {
        val a = api ?: return
        val person = page.value?.logins?.person.orEmpty()
        scope.launch {
            runCatching { a.call("/api/vault/logins/remove", "POST", mapOf("vault" to v.slug)) }
                .onSuccess { KnownLists.drop(app, person, v.slug); note.value = Note(true, tr("{name} is removed.", "name" to v.name)) }
                .onFailure { note.value = Note(false, it.message ?: tr("Failed.")) }
            load()
        }
    }

    /** The vault a service-account token reads (exactly one), checked with the SDK here. */
    suspend fun checkToken(token: String): String {
        val vs = OnePassword.vaults(app, token.trim()).mapNotNull { it["title"]?.jsonPrimitive?.contentOrNull }
        if (vs.size != 1) throw IllegalStateException(if (vs.isEmpty()) tr("This token reads no vault.") else tr("This token reads {n} vaults. Make a service account for one vault only.", "n" to vs.size))
        if (page.value?.logins?.vaults.orEmpty().any { it.slug == Slug.of(vs[0]) }) throw IllegalStateException(tr("{name} is set up already.", "name" to vs[0]))
        return vs[0]
    }

    /** Adds a vault on this phone (no computer paired): the token sealed to this phone's key; for a free vault also a
     *  second, read-only token the server keeps. */
    suspend fun addVault(name: String, token: String, free: Boolean, readOnly: String): Note {
        val a = api ?: throw IllegalStateException(tr("Not paired."))
        val logins = page.value?.logins ?: throw IllegalStateException(tr("No website logins on this Taskdesk."))
        val mine = LoginsKey.existing() ?: throw IllegalStateException(tr("Set up website logins on this phone first."))
        val t = token.trim()
        val slug = Slug.of(name)
        val sealed = Crypto.seal(t, mine, SealPurpose.KEEP, logins.person, slug)
        // Its token stays here for reading and changes: never handed to Taskdesk (the free tier sends a read-only one).
        ItemVaults.add(app, logins.person, listOf(slug))
        val body = mutableMapOf<String, Any?>("name" to name, "account" to accountOf(t), "tier" to if (free) "free" else "item", "sealed" to sealed.toMap())
        if (free) body["token"] = readOnly.trim()
        a.call("/api/vault/logins/vault", "POST", body, long = true)
        var text = tr("{name} is added.", "name" to name)
        if (!free) {
            val (n, failed) = Approve.sendList(a, app, logins.person, slug, name, t)
            text = if (failed == null) tr("{name} is added: {n} logins.", "name" to name, "n" to n) else tr("{name} is added: {n} logins, some not read yet.", "name" to name, "n" to n)
        }
        load()
        return Note(true, text)
    }

    /** The sign-in address inside a service-account token (ops_ + base64 JSON). */
    fun accountOf(token: String): String = runCatching {
        val b = token.removePrefix("ops_").replace('-', '+').replace('_', '/')
        val o = json.parseToJsonElement(String(java.util.Base64.getDecoder().decode(b.padEnd((b.length + 3) / 4 * 4, '=')))).jsonObject
        o["signInAddress"]?.jsonPrimitive?.contentOrNull.orEmpty()
    }.getOrDefault("")

    /** Unpair this phone from Taskdesk: every protected secret and key goes (the Mac guard key too). */
    // Taskdesk's own vaults (vault/Passwords.kt, docs/passwords.md "On the phone")

    /** The vaults and their items again (the Passwords pages, and the copy autofill fills from). */
    fun loadPasswords(quiet: Boolean = true) {
        val a = api ?: return
        scope.launch { runCatching { Passwords.refresh(app, a) }.onFailure { if (!quiet) note.value = Note(false, it.message ?: tr("Failed.")) } }
    }

    /** Opens a vault on the Passwords page (the person's approval), held while the page is open. */
    fun openPasswords(v: PwVault) {
        if (busy.value != null) return
        busy.value = "pw:" + v.slug
        scope.launch {
            try { Passwords.unlock(listOf(v.slug), tr("Open {name}", "name" to v.name), tr("Taskdesk passwords on this phone")) }
            catch (_: Cancelled) {}
            catch (e: Exception) { note.value = Note(false, e.message ?: tr("Failed.")) }
            finally { busy.value = null }
        }
    }

    /**
     * Saves a new login or a change (the vault is open: its key reads the old values, so only changed fields go,
     * each sealed here). `done(true)` when it is saved.
     */
    fun savePassword(v: PwVault, item: PwItem?, title: String, url: String, values: Map<String, String>, done: (Boolean) -> Unit) {
        val a = api ?: return
        if (busy.value != null) return
        busy.value = "pwsave:" + v.slug
        scope.launch {
            try {
                val person = Passwords.list.value?.person ?: throw IllegalStateException(tr("The vaults are not loaded yet."))
                val key = Passwords.key(v.slug) ?: throw IllegalStateException(tr("Open the vault first."))
                val id = item?.id ?: PwSave.newId()
                val was = if (item != null) PwEdit.values(PwKeys.secrets(key, v.publicKey, item)) else emptyMap()
                val body = PwEdit.body(v.slug, id, item, PwEdit.title(title, url, values["username"].orEmpty()), url, was, values) { f, plain ->
                    PwKeys.sealField(v.publicKey, person, v.slug, id, f, plain).toMap()
                }
                a.call("/api/vault/passwords/item", "POST", body)
                runCatching { Passwords.refresh(app, a) }
                note.value = Note(true, if (item == null) tr("Login saved.") else tr("Saved."))
                done(true)
            } catch (e: Exception) { note.value = Note(false, e.message ?: tr("Failed.")); done(false) }
            finally { busy.value = null }
        }
    }

    /** Deletes an item (the server keeps it in the vault's archive). */
    fun deletePassword(v: PwVault, item: PwItem) {
        val a = api ?: return
        if (busy.value != null) return
        busy.value = "pwdel:" + v.slug
        scope.launch {
            try {
                a.call("/api/vault/passwords/delete", "POST", mapOf("vault" to v.slug, "id" to item.id))
                runCatching { Passwords.refresh(app, a) }
                note.value = Note(true, tr("{name} deleted.", "name" to item.title.ifEmpty { tr("The item") }))
            } catch (e: Exception) { note.value = Note(false, e.message ?: tr("Failed.")) }
            finally { busy.value = null }
        }
    }

    /** A vault's new level (less protection hands the vault's key over once, after the approval). */
    fun setPasswordLevel(v: PwVault, to: String) {
        val a = api ?: return
        if (busy.value != null) return
        busy.value = "pwlevel:" + v.slug
        scope.launch {
            try {
                Passwords.setLevel(a, v, to)
                note.value = Note(true, "${v.name}: ${PwLevel.label(to)}.")
                runCatching { Passwords.refresh(app, a) }
            } catch (_: Cancelled) {
            } catch (e: Exception) { note.value = Note(false, e.message ?: tr("Failed.")) }
            finally { busy.value = null }
        }
    }

    fun forgetAll() {
        Passwords.forget(app)
        SecretStore.clear(app)
        KnownLists.clear(app)
        ItemVaults.clear(app)
        prefs.edit().clear().apply()
        page.value = null
        mac.value = null
    }
}

/** What "I'm closing my computer" started, in the words of the iPhone's Your computer page (MacView.swift `closing`). */
fun closingText(moving: Int, working: Int): String =
    if (moving == 0) tr("No task runs on your computer: close it whenever you like.")
    else if (working > 0) (if (moving == 1) tr("Moving 1 task to the server: working ones finish their step, push and go on there (up to a minute).") else tr("Moving {n} tasks to the server: working ones finish their step, push and go on there (up to a minute).", "n" to moving))
    else if (moving == 1) tr("Moving 1 task to the server.") else tr("Moving {n} tasks to the server.", "n" to moving)
