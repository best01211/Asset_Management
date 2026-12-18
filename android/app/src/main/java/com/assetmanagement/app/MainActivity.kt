package com.assetmanagement.app

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.assetmanagement.app.capture.ListenerHealthWorker
import com.assetmanagement.app.capture.SyncWorker
import com.assetmanagement.app.summary.DailySummaryWorker
import com.assetmanagement.app.ui.AssetTheme
import com.assetmanagement.app.ui.Palette
import com.assetmanagement.app.ui.screens.AssetsScreen
import com.assetmanagement.app.ui.screens.AssistantScreen
import com.assetmanagement.app.ui.screens.BudgetScreen
import com.assetmanagement.app.ui.screens.CaptureSettingsScreen
import com.assetmanagement.app.ui.screens.ClosingScreen
import com.assetmanagement.app.ui.screens.GoalsScreen
import com.assetmanagement.app.ui.screens.IncomeScreen
import com.assetmanagement.app.ui.screens.InvestmentsScreen
import com.assetmanagement.app.ui.screens.RecurringScreen
import com.assetmanagement.app.ui.screens.StatementsScreen
import com.assetmanagement.app.ui.screens.HomeScreen
import com.assetmanagement.app.ui.screens.LoginScreen
import com.assetmanagement.app.ui.screens.MoreScreen
import com.assetmanagement.app.ui.screens.QuickEntryScreen
import com.assetmanagement.app.ui.screens.RecommendScreen
import com.assetmanagement.app.ui.screens.TransactionsScreen
import com.assetmanagement.app.ui.screens.WebScreen
import java.net.URLEncoder

class MainActivity : ComponentActivity() {
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val startTab = intent.getStringExtra(EXTRA_TAB)
        setContent {
            AssetTheme {
                var signedIn by remember { mutableStateOf(AssetApp.instance.auth.signedIn) }
                Box(Modifier.fillMaxSize().background(Palette.Background)) {
                    if (!signedIn) {
                        LoginScreen(onSignedIn = {
                            signedIn = true
                            val app = AssetApp.instance
                            DailySummaryWorker.schedule(this@MainActivity, app.settings.summaryHour, app.settings.summaryMinute)
                            SyncWorker.enqueue(this@MainActivity)
                            ListenerHealthWorker.schedule(this@MainActivity)
                            app.checkListener()
                            if (Build.VERSION.SDK_INT >= 33) askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                        })
                    } else {
                        AppShell(startTab, onSignedOut = { signedIn = false })
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (AssetApp.instance.auth.signedIn) AssetApp.instance.checkListener()
    }

    companion object {
        const val EXTRA_TAB = "tab"
        const val TAB_CAPTURE = "capture"
    }
}

object Routes {
    const val HOME = "home"
    const val TRANSACTIONS = "transactions"
    const val ENTRY = "entry?tab={tab}"
    fun entry(tab: Int = 0) = "entry?tab=$tab"
    const val ASSETS = "assets"
    const val BUDGET = "budget"
    const val INCOME = "income"
    const val RECURRING = "recurring"
    const val INVESTMENTS = "investments"
    const val GOALS = "goals"
    const val CLOSING = "closing"
    const val STATEMENTS = "statements"
    const val ASSISTANT = "assistant"

    /** Web paths that have an app screen; links to them open the screen instead of the in-app web. */
    val native = mapOf(
        "/assets" to ASSETS, "/account-balances" to ASSETS, "/budgets" to BUDGET, "/income" to INCOME,
        "/recurring-payments" to RECURRING, "/investments" to INVESTMENTS, "/goals" to GOALS,
        "/monthly-reports" to CLOSING, "/card-statements" to STATEMENTS, "/card-installments" to STATEMENTS,
        "/assistant" to ASSISTANT, "/transactions" to TRANSACTIONS,
    )
    const val RECOMMEND = "recommend"
    const val MORE = "more"
    const val CAPTURE = "capture"
    const val WEB = "web?path={path}&title={title}"
    fun web(path: String, title: String) =
        "web?path=" + URLEncoder.encode(path, "UTF-8") + "&title=" + URLEncoder.encode(title, "UTF-8")
}

@Composable
private fun AppShell(startTab: String?, onSignedOut: () -> Unit) {
    val nav = rememberNavController()
    val entry by nav.currentBackStackEntryAsState()
    val route = entry?.destination?.route
    var pendingCount by remember { mutableIntStateOf(0) }
    val showTabs = route in listOf(Routes.HOME, Routes.TRANSACTIONS, Routes.RECOMMEND, Routes.MORE)
    val openWeb: (String, String) -> Unit = { path, title ->
        when (val screen = Routes.native[path.substringBefore('?')]) {
            null -> nav.navigate(Routes.web(path, title))
            Routes.TRANSACTIONS -> nav.tab(Routes.TRANSACTIONS)
            else -> nav.navigate(screen)
        }
    }
    val back: () -> Unit = { nav.popBackStack() }

    LaunchedEffect(Unit) { if (startTab == MainActivity.TAB_CAPTURE) nav.navigate(Routes.CAPTURE) { launchSingleTop = true } }
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth().statusBarsPadding()) {
            NavHost(nav, startDestination = if (startTab == "transactions") Routes.TRANSACTIONS else Routes.HOME) {
                composable(Routes.HOME) {
                    HomeScreen(
                        onReview = { nav.tab(Routes.TRANSACTIONS) },
                        onWeb = openWeb,
                        onCapture = { nav.navigate(Routes.CAPTURE) },
                        onPendingCount = { pendingCount = it },
                    )
                }
                composable(Routes.TRANSACTIONS) { TransactionsScreen(onWeb = openWeb, onPendingCount = { pendingCount = it }) }
                composable(Routes.ENTRY, arguments = listOf(navArgument("tab") { type = NavType.IntType; defaultValue = 0 })) { e ->
                    QuickEntryScreen(onClose = back, initialTab = e.arguments?.getInt("tab") ?: 0)
                }
                composable(Routes.ASSETS) {
                    AssetsScreen(back, onTransfer = { nav.navigate(Routes.entry(2)) }, onInvestments = { nav.navigate(Routes.INVESTMENTS) })
                }
                composable(Routes.BUDGET) { BudgetScreen(back) }
                composable(Routes.INCOME) { IncomeScreen(back, onAdd = { nav.navigate(Routes.entry(1)) }) }
                composable(Routes.RECURRING) { RecurringScreen(back) }
                composable(Routes.INVESTMENTS) { InvestmentsScreen(back) }
                composable(Routes.GOALS) { GoalsScreen(back) }
                composable(Routes.CLOSING) { ClosingScreen(back) }
                composable(Routes.STATEMENTS) { StatementsScreen(back) }
                composable(Routes.ASSISTANT) { AssistantScreen(back) }
                composable(Routes.RECOMMEND) { RecommendScreen(onWeb = openWeb) }
                composable(Routes.MORE) {
                    MoreScreen(onOpen = { nav.navigate(it) }, onCapture = { nav.navigate(Routes.CAPTURE) }, onSignedOut = onSignedOut)
                }
                composable(Routes.CAPTURE) { CaptureSettingsScreen(onBack = { nav.popBackStack() }) }
                composable(
                    Routes.WEB,
                    arguments = listOf(
                        navArgument("path") { type = NavType.StringType; defaultValue = "/" },
                        navArgument("title") { type = NavType.StringType; defaultValue = "" },
                    ),
                ) { back ->
                    WebScreen(
                        path = back.arguments?.getString("path") ?: "/",
                        title = back.arguments?.getString("title") ?: "",
                        onBack = { nav.popBackStack() },
                    )
                }
            }
        }
        if (showTabs) TabBar(route, pendingCount, onSelect = { nav.tab(it) }, onAdd = { nav.navigate(Routes.entry()) })
    }
}

private fun NavHostController.tab(route: String) = navigate(route) {
    popUpTo(Routes.HOME) { saveState = true }
    launchSingleTop = true
    restoreState = true
}

@Composable
private fun TabBar(route: String?, pendingCount: Int, onSelect: (String) -> Unit, onAdd: () -> Unit) {
    Column(Modifier.background(Palette.Surface).navigationBarsPadding()) {
        HorizontalDivider(color = Palette.Border)
        Row(Modifier.fillMaxWidth().height(64.dp), verticalAlignment = Alignment.CenterVertically) {
            TabItem("홈", Icons.Outlined.Home, route == Routes.HOME) { onSelect(Routes.HOME) }
            TabItem("거래", Icons.AutoMirrored.Outlined.ReceiptLong, route == Routes.TRANSACTIONS, badge = pendingCount) { onSelect(Routes.TRANSACTIONS) }
            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                Box(
                    Modifier.offset(y = (-10).dp).size(52.dp).shadow(8.dp, RoundedCornerShape(18.dp), spotColor = Palette.Brand)
                        .clip(RoundedCornerShape(18.dp)).background(Palette.Brand).clickable(onClick = onAdd),
                    contentAlignment = Alignment.Center,
                ) { Icon(Icons.Filled.Add, "거래 입력", tint = Color.White, modifier = Modifier.size(28.dp)) }
            }
            TabItem("카드 추천", Icons.Outlined.CreditCard, route == Routes.RECOMMEND) { onSelect(Routes.RECOMMEND) }
            TabItem("전체", Icons.Outlined.Menu, route == Routes.MORE) { onSelect(Routes.MORE) }
        }
    }
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.TabItem(
    label: String, icon: ImageVector, selected: Boolean, badge: Int = 0, onClick: () -> Unit,
) {
    val color = if (selected) Palette.Brand else Palette.Text3
    Column(
        Modifier.weight(1f).clickable(onClick = onClick).padding(vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
    ) {
        BadgedBox(badge = {
            if (badge > 0) Badge(containerColor = Palette.Negative) { Text(if (badge > 99) "99+" else badge.toString(), fontSize = 10.sp) }
        }) { Icon(icon, label, tint = color, modifier = Modifier.size(24.dp)) }
        Spacer(Modifier.height(3.dp))
        Text(label, color = color, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
    }
}
