package expo.modules.hwbanalytics

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

/**
 * Runs the analytics startup policy before Firebase's first session exists.
 *
 * Android creates every ContentProvider during Application.onCreate(), in
 * authority order. This authority ("com.expo...") sorts before Firebase's
 * ("com.google..."), so [onCreate] runs first. That ordering is the whole point:
 * by the time Firebase's own provider initialises the SDK, collection has
 * already been turned on or off for this install, and the first session is
 * created in the correct state.
 *
 * With the manifest default `true`, `first_open` is recorded for a fresh
 * installation only when the policy allows it; for a consent region or an
 * opted-out user this provider disables collection before the SDK can create
 * that first session, so no `first_open` and no session is ever recorded.
 */
class AnalyticsStartupProvider : ContentProvider() {

    override fun onCreate(): Boolean {
        val context = context ?: return false
        StartupPolicy.apply(context)
        return true
    }

    // A data-less provider: nothing is queried or written through it.
    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0
}
