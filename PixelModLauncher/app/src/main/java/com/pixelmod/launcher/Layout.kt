package com.pixelmod.launcher

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** One spot on the home screen or dock: a single app, or a folder when [name] is set. */
data class Item(val id: String, val name: String?, val apps: List<String>) {
    val isFolder get() = name != null
    companion object { fun app(key: String) = Item(key, null, listOf(key)) }
}

/** The arrangement. Every operation returns a new copy, so a cancelled drag changes nothing. */
data class Layout(val home: List<Item> = emptyList(), val dock: List<Item> = emptyList(), val hidden: Set<String> = emptySet()) {
    fun find(id: String) = dock.find { it.id == id } ?: home.find { it.id == id }
    private fun without(id: String) = copy(home = home.filter { it.id != id }, dock = dock.filter { it.id != id })
    private fun replace(id: String, item: Item) =
        copy(home = home.map { if (it.id == id) item else it }, dock = dock.map { if (it.id == id) item else it })
    private fun List<Item>.insert(index: Int, items: List<Item>) =
        toMutableList().also { it.addAll(index.coerceIn(0, size), items) }

    fun move(id: String, toDock: Boolean, index: Int, dockMax: Int): Layout {
        val item = find(id) ?: return this
        if (toDock && dock.none { it.id == id } && dock.size >= dockMax) return this
        val rest = without(id)
        return if (toDock) rest.copy(dock = rest.dock.insert(index, listOf(item)))
        else rest.copy(home = rest.home.insert(index, listOf(item)))
    }

    /** Drops [source] onto [target], making or growing a folder. Folders cannot be nested. */
    fun combine(source: String, target: String, newId: String): Layout {
        val from = find(source) ?: return this
        val to = find(target) ?: return this
        if (source == target || from.isFolder) return this
        val folder = if (to.isFolder) to.copy(apps = to.apps + from.apps) else Item(newId, "Folder", to.apps + from.apps)
        return without(source).replace(target, folder)
    }

    fun remove(id: String): Layout {
        val item = find(id) ?: return this
        return without(id).copy(hidden = hidden + item.apps)
    }

    fun add(key: String): Layout =
        if ((home + dock).any { key in it.apps }) copy(hidden = hidden - key)
        else copy(home = home + Item.app(key), hidden = hidden - key)

    fun rename(id: String, name: String) = find(id)?.takeIf { it.isFolder }?.let { replace(id, it.copy(name = name)) } ?: this

    fun takeOut(folderId: String, key: String): Layout {
        val folder = find(folderId)?.takeIf { it.isFolder && key in it.apps } ?: return this
        val left = folder.apps - key
        val shrunk = replace(folderId, if (left.size == 1) Item.app(left[0]) else folder.copy(apps = left))
        val at = shrunk.home.indexOfFirst { it.id == (if (left.size == 1) left[0] else folderId) }
        return shrunk.copy(home = shrunk.home.insert(if (at < 0) shrunk.home.size else at + 1, listOf(Item.app(key))))
    }

    fun dissolve(folderId: String): Layout {
        val folder = find(folderId)?.takeIf { it.isFolder } ?: return this
        val at = home.indexOfFirst { it.id == folderId }
        val rest = without(folderId)
        return rest.copy(home = rest.home.insert(if (at < 0) rest.home.size else at, folder.apps.map { Item.app(it) }))
    }

    /** Drops uninstalled apps and appends newly installed ones. */
    fun reconcile(installed: List<String>): Layout {
        val present = installed.toSet()
        val seen = HashSet<String>()
        fun clean(items: List<Item>) = items.mapNotNull { item ->
            val apps = item.apps.filter { it in present && seen.add(it) }
            when {
                apps.isEmpty() -> null
                apps.size == 1 -> Item.app(apps[0])
                else -> item.copy(apps = apps)
            }
        }
        val d = clean(dock)
        val h = clean(home)
        return Layout(h + installed.filter { it !in seen && it !in hidden }.map { Item.app(it) }, d, hidden)
    }
}

class LayoutStore(context: Context) {
    private val file = File(context.filesDir, "layout.json")

    private fun items(a: JSONArray) = List(a.length()) { i ->
        val o = a.getJSONObject(i)
        val apps = o.getJSONArray("apps")
        Item(o.getString("id"), if (o.has("name")) o.getString("name") else null, List(apps.length()) { apps.getString(it) })
    }

    private fun json(items: List<Item>) = JSONArray(items.map {
        JSONObject().put("id", it.id).putOpt("name", it.name).put("apps", JSONArray(it.apps))
    })

    /** Null on first run or if the file is damaged. */
    fun load(): Layout? = runCatching {
        val j = JSONObject(file.readText())
        val hidden = j.getJSONArray("hidden")
        Layout(items(j.getJSONArray("home")), items(j.getJSONArray("dock")), List(hidden.length()) { hidden.getString(it) }.toSet())
    }.getOrNull()

    fun save(layout: Layout) {
        runCatching {
            val tmp = File(file.path + ".tmp")
            tmp.writeText(JSONObject().put("home", json(layout.home)).put("dock", json(layout.dock))
                .put("hidden", JSONArray(layout.hidden.toList())).toString())
            tmp.renameTo(file)
        }
    }
}
