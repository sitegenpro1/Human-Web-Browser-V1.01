package expo.modules.webviewdata

import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewDatabase
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/**
 * Cookie snapshot for a single origin.
 *
 * `cookie` is the raw Cookie header Android returns for [url], e.g.
 * "NID=abc; SID=def". Attribute-less on purpose: WebView exposes no public API
 * to read Domain/Path/Expires back out again.
 */
class CookieSnapshot : Record {
  @Field
  var url: String = ""

  @Field
  var cookie: String = ""
}

/**
 * Direct control over the single Android WebView profile this app owns.
 *
 * Android gives every WebView in a process ONE data directory. There is no
 * per-tab partition and no per-WebView storage. That is why the app needs an
 * explicit barrier: snapshot what the normal profile owns, let a private
 * session run against the same profile, then put the profile back exactly as
 * it was.
 */
class WebViewDataModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WebViewData")

    /**
     * Full "clear browsing data": cookies, local/session storage + IndexedDB,
     * saved form data, HTTP auth credentials and the on-disk HTTP cache.
     */
    AsyncFunction("clearBrowsingData") {
      runCatching {
        val cookies = CookieManager.getInstance()
        cookies.removeAllCookies(null)
        cookies.flush()
      }

      runCatching {
        WebStorage.getInstance().deleteAllData()
      }

      val context = appContext.reactContext
      runCatching {
        if (context != null) {
          val db = WebViewDatabase.getInstance(context)
          db.clearFormData()
          db.clearHttpAuthUsernamePassword()
        }
      }

      // The HTTP resource cache is app-wide and only reachable through a
      // WebView instance. Build a throwaway one on the main thread, using the
      // Activity as context — WebView throws on an application context.
      runCatching {
        val activity = appContext.currentActivity
        if (activity != null) {
          Handler(Looper.getMainLooper()).post {
            runCatching {
              val throwaway = WebView(activity)
              throwaway.clearCache(true)
              throwaway.destroy()
            }
          }
        }
      }

      Unit
    }

    /** Reads the current Cookie header for each origin. */
    AsyncFunction("captureCookies") { urls: List<String> ->
      val cookies = CookieManager.getInstance()
      urls.map { url ->
        CookieSnapshot().apply {
          this.url = url
          this.cookie = runCatching { cookies.getCookie(url) }.getOrNull().orEmpty()
        }
      }
    }

    /**
     * Restores `snapshot` for every origin in `urls`.
     *
     * - cookie present in the snapshot, missing or changed now -> rewritten to
     *   the snapshotted value
     * - cookie absent from the snapshot but present now          -> expired
     *
     * Only origins in `urls` are touched, so unrelated logins in the normal
     * profile are byte-for-byte what they were before the private session.
     */
    AsyncFunction("syncCookies") { urls: List<String>, snapshot: List<CookieSnapshot> ->
      val cookies = CookieManager.getInstance()
      val byUrl = snapshot.associateBy { it.url }

      urls.forEach { url ->
        val original = parseCookieHeader(byUrl[url]?.cookie.orEmpty())
        val current = parseCookieHeader(runCatching { cookies.getCookie(url) }.getOrNull().orEmpty())

        original.forEach { (name, value) ->
          if (current[name] != value) {
            runCatching { cookies.setCookie(url, buildCookie(name, value)) }
          }
        }

        (current.keys - original.keys).forEach { added ->
          expireOne(cookies, url, added)
        }
      }

      runCatching { cookies.flush() }
      Unit
    }

    /** Expires every cookie for the given origins, without touching anything else. */
    AsyncFunction("expireCookies") { urls: List<String> ->
      val cookies = CookieManager.getInstance()

      urls.forEach { url ->
        val names = parseCookieHeader(runCatching { cookies.getCookie(url) }.getOrNull().orEmpty()).keys
        names.forEach { name -> expireOne(cookies, url, name) }
      }

      runCatching { cookies.flush() }
      Unit
    }

    /** Flushes the cookie jar to disk. */
    AsyncFunction("flushCookies") {
      runCatching { CookieManager.getInstance().flush() }
      Unit
    }

    /**
     * Deletes localStorage / sessionStorage / IndexedDB for exactly these
     * origins. Used at the end of a private session so the sites the user
     * touched privately lose their DOM state, while every other origin keeps
     * its storage untouched.
     *
     * This is the scoped alternative to `WebStorage.deleteAllData()`, which
     * would wipe the normal profile's storage for every site at once.
     */
    AsyncFunction("deleteOrigins") { origins: List<String> ->
      val storage = WebStorage.getInstance()
      origins.forEach { origin ->
        val bare = origin.removeSuffix("/")
        runCatching { storage.deleteOrigin(bare) }
      }
      Unit
    }
  }

  private fun buildCookie(name: String, value: String): String =
    "$name=$value; Path=/; Max-Age=34560000"

  private fun expireOne(cookies: CookieManager, url: String, name: String) {
    val dead = "$name=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/"
    runCatching { cookies.setCookie(url, dead) }
    runCatching { cookies.setCookie(url, "$dead; Secure") }
  }

  private fun parseCookieHeader(header: String): Map<String, String> {
    if (header.isBlank()) return emptyMap()
    val out = LinkedHashMap<String, String>()
    header.split(';').forEach { part ->
      val trimmed = part.trim()
      if (trimmed.isEmpty()) return@forEach
      val eq = trimmed.indexOf('=')
      if (eq <= 0) return@forEach
      out[trimmed.substring(0, eq).trim()] = trimmed.substring(eq + 1)
    }
    return out
  }
}
