package com.assetmanagement.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.assetmanagement.app.data.errorText

sealed interface Load<out T> {
    data object Loading : Load<Nothing>
    data class Ok<T>(val value: T) : Load<T>
    data class Failed(val message: String) : Load<Nothing>
}

class Loader<T>(val state: Load<T>, val reload: () -> Unit)

/** Runs [block] once (and again on reload) and keeps the last result for the screen. */
@Composable
fun <T> rememberLoader(vararg keys: Any?, block: suspend () -> T): Loader<T> {
    var version by remember { mutableIntStateOf(0) }
    var state by remember { mutableStateOf<Load<T>>(Load.Loading) }
    LaunchedEffect(version, *keys) {
        if (state !is Load.Ok) state = Load.Loading
        state = try { Load.Ok(block()) } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            Load.Failed(errorText(error))
        }
    }
    return Loader(state) { version++ }
}
