package com.assetmanagement.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountBalanceWallet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.errorText
import com.assetmanagement.app.ui.IconTile
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.PrimaryButton
import kotlinx.coroutines.launch

/** Same owner account as the web (/login). There is no sign-up: the account is made in Supabase. */
@Composable
fun LoginScreen(onSignedIn: () -> Unit) {
    val app = AssetApp.instance
    var email by remember { mutableStateOf(app.auth.email.orEmpty()) }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val fieldColors = OutlinedTextFieldDefaults.colors(focusedBorderColor = Palette.Brand, focusedLabelColor = Palette.Brand)

    Column(
        Modifier.fillMaxSize().statusBarsPadding().imePadding().padding(24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        IconTile(Icons.Outlined.AccountBalanceWallet, background = Palette.Accent, tint = Palette.Brand, size = 52)
        Spacer(Modifier.height(16.dp))
        Text("자산 관리", fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Text("웹과 같은 계정으로 로그인하세요.", color = Palette.Text2, fontSize = 14.sp)
        Spacer(Modifier.height(28.dp))
        OutlinedTextField(
            email, { email = it }, label = { Text("이메일") }, singleLine = true, colors = fieldColors,
            shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        )
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(
            password, { password = it }, label = { Text("비밀번호") }, singleLine = true, colors = fieldColors,
            shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth(),
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
        )
        if (!app.api.configured) {
            Spacer(Modifier.height(10.dp))
            Text("서버 주소가 설정되지 않았어요. android/local.properties를 확인해 주세요.", color = Palette.Negative, fontSize = 13.sp)
        }
        error?.let { Spacer(Modifier.height(10.dp)); Text(it, color = Palette.Negative, fontSize = 13.sp) }
        Spacer(Modifier.height(20.dp))
        PrimaryButton("로그인", enabled = email.isNotBlank() && password.isNotEmpty() && app.api.configured, loading = busy) {
            busy = true; error = null
            scope.launch {
                try {
                    app.api.signIn(email.trim(), password)
                    onSignedIn()
                } catch (e: Exception) {
                    error = errorText(e)
                } finally {
                    busy = false
                }
            }
        }
    }
}
