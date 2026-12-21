package expo.modules.hwbanalytics

import android.content.Context
import android.content.SharedPreferences
import com.google.firebase.FirebaseApp
import com.google.firebase.analytics.FirebaseAnalytics

/**
 * The one decision that has to be made before Firebase's first session.
 *
 * Why this exists at all:
 * Firebase records `first_open` inside the very first session it creates, and
 * only if collection is enabled at that instant. `first_open` is reserved: an
 * app cannot log it. Resolving the policy in JS is too late — by then the SDK
 * exists and its first session has started.
 *
 * So the manifest declares collection enabled, and this policy is applied at
 * process start, before Firebase initialises, from the decision the JS layer
 * persisted plus the device region:
 *
 *   - explicit "denied"  -> disabled. An opt-out is honoured before anything runs.
 *   - explicit "granted" -> enabled, in any region.
 *   - no decision + consent region / unknown region -> disabled. No consent
 *     region is collected from before consent, and the inline notice is unchanged.
 *   - no decision + any other region -> enabled, so `first_open` is recorded for
 *     that fresh installation as a genuine automatic Firebase event.
 *
 * A fresh install in a consent region therefore never records `first_open` (it
 * must not), and a fresh install elsewhere records it in the first session.
 */
object StartupPolicy {

    /** Must match the key lib/analytics.ts persists. */
    const val PREFS_NAME = "hwb_analytics_native_v1"
    const val KEY_DECISION = "decision"
    const val KEY_REGION = "region"

    /**
     * Jurisdictions where prior consent is required before non-essential
     * analytics. Byte-for-byte mirror of OPT_IN_REGIONS in lib/analyticsConsent.ts;
     * lib/__tests__/startupPolicy.test.mjs fails if the two lists diverge.
     *
     * EEA (EU 27 + IS/LI/NO), the UK and Switzerland, plus territories that
     * apply GDPR to their residents.
     */
    val OPT_IN_REGIONS: Set<String> = setOf(
        // EU 27
        "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR",
        "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK",
        "SI", "ES", "SE",
        // EEA beyond the EU
        "IS", "LI", "NO",
        // United Kingdom (locale may yield GB; UK kept defensively)
        "GB", "UK",
        // Switzerland
        "CH",
        // Territories that apply GDPR to their residents
        "GI", "RE", "GP", "MQ", "GF", "YT", "MF", "BL", "PM", "AX", "SJ",
    )

    /**
     * ISO-3166 alpha-2 codes the policy will act on. Anything outside this set
     * (a placeholder like "ZZ", a region we do not know) is treated as UNKNOWN
     * and requires consent. "Two letters" is not the same as "a real region".
     */
    val KNOWN_REGIONS: Set<String> = setOf(
        "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU",
        "AW", "AX", "AZ", "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL",
        "BM", "BN", "BO", "BQ", "BR", "BS", "BT", "BV", "BW", "BY", "BZ", "CA", "CC",
        "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN", "CO", "CR", "CU", "CV",
        "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE", "EG",
        "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD",
        "GE", "GF", "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT",
        "GU", "GW", "GY", "HK", "HM", "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM",
        "IN", "IO", "IQ", "IR", "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH",
        "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC", "LI", "LK",
        "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH",
        "MK", "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW",
        "MX", "MY", "MZ", "NA", "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR",
        "NU", "NZ", "OM", "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM", "PN", "PR",
        "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW", "SA", "SB", "SC",
        "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS",
        "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL",
        "TM", "TN", "TO", "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UK", "UM", "US",
        "UY", "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU", "WF", "WS", "XK", "YE",
        "YT", "ZA", "ZM", "ZW",
    )

    /**
     * Mirrors resolvePolicy() in lib/analyticsConsent.ts. Pure: no Android
     * dependencies, so the table is unit-tested on the JVM.
     *
     * @param decision stored "granted" / "denied", or null when the user has
     *   never made a choice. Anything else is treated as null.
     * @param region ISO-3166 alpha-2 region, or null when unknown.
     */
    fun resolve(decision: String?, region: String?): Boolean {
        if (decision == "denied") return false
        if (decision == "granted") return true
        val key = region?.trim()?.uppercase()
        // Unknown is never "probably fine": a missing, malformed or unrecognised
        // region requires consent.
        if (key.isNullOrEmpty() || key.length != 2 || !KNOWN_REGIONS.contains(key)) return false
        return !OPT_IN_REGIONS.contains(key)
    }

    /**
     * Region of the device, from the locale, the same way the JS layer reads it
     * (first 2-letter subtag after the language). Null means unknown, which the
     * policy treats as requiring consent.
     */
    fun regionFromLocale(tag: String?): String? {
        if (tag.isNullOrBlank()) return null
        val parts = tag.split('-', '_').filter { it.isNotEmpty() }
        for (index in 1 until parts.size) {
            val part = parts[index]
            if (part.length == 2 && part.all { it.isLetter() }) return part.uppercase()
        }
        return null
    }

    /** Decision stored by the JS layer, or null when it has never been written. */
    fun storedDecision(prefs: SharedPreferences): String? {
        val value = try {
            prefs.getString(KEY_DECISION, null)
        } catch (e: Throwable) {
            null
        }
        return if (value == "granted" || value == "denied") value else null
    }

    /** Region stored by the JS layer, or null. */
    fun storedRegion(prefs: SharedPreferences): String? {
        return try {
            prefs.getString(KEY_REGION, null)
        } catch (e: Throwable) {
            null
        }
    }

    /**
     * Stored decision wins; otherwise the stored region, else the device locale.
     * The JS layer persists the resolved region, so from the second launch
     * onwards both layers read the identical value even if the locale changes.
     */
    fun decide(prefs: SharedPreferences, localeTag: String?): Boolean {
        val region = storedRegion(prefs) ?: regionFromLocale(localeTag)
        return resolve(storedDecision(prefs), region)
    }

    /** Locale used by [apply] when no region has been persisted yet. */
    fun deviceLocaleTag(): String? = try {
        java.util.Locale.getDefault().toLanguageTag()
    } catch (e: Throwable) {
        null
    }

    /**
     * Applies the policy to the SDK before Firebase's first session exists.
     *
     * The explicit getInstance() call is deliberate: it initialises FirebaseApp
     * and the Analytics instance inside this provider, on the main thread, while
     * this provider still has the highest initOrder. Firebase's own provider
     * then finds both already initialised and creates no session of its own.
     * Every failure path is swallowed — analytics must never stop the app.
     */
    fun apply(context: Context) {
        try {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val enabled = decide(prefs, deviceLocaleTag())
            val app = FirebaseApp.initializeApp(context) ?: return
            val firebase = FirebaseAnalytics.getInstance(app)
            firebase.setAnalyticsCollectionEnabled(enabled)
        } catch (e: Throwable) {
            /* no Firebase config, or the SDK failed to init: stay off */
        }
    }
}
