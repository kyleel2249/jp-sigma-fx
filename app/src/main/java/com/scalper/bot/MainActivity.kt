package com.scalper.bot

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ShowChart
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.ui.screens.AdvancedIntelligenceScreen
import com.scalper.bot.ui.screens.DeskScreen
import com.scalper.bot.ui.screens.AgentsScreen
import com.scalper.bot.ui.screens.AssetsScreen
import com.scalper.bot.ui.screens.ExecutionStatusBar
import com.scalper.bot.ui.screens.HomeScreen
import com.scalper.bot.ui.screens.LegacyAppNotice
import com.scalper.bot.ui.screens.MarketScreen
import com.scalper.bot.ui.screens.SessionReportPopup
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.ui.screens.TradeScreen
import com.scalper.bot.ui.screens.TradingFloor
import com.scalper.bot.ui.theme.*

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        AppGraph.init(applicationContext)
        // Needed for the "session report ready" notification on Android 13 and later.
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
        }
        setContent {
            ScalperBotTheme {
                MainAppScaffold()
                SessionReportPopup()
            }
        }
    }
}

@Composable
fun MainAppScaffold() {
    var selectedTab by remember { mutableIntStateOf(0) }
    var activeBotSymbol by remember { mutableStateOf(com.scalper.bot.trading.TradingUniverse.defaultSymbols.first()) }
    var activeBotBroker by remember { mutableStateOf(ExchangePolicy.LABEL) }
    // Live Floor is pinned above the Trade and Agents tabs. Collapsed on Trade so the order form keeps its room.
    var floorExpandedHome by remember { mutableStateOf(false) }
    var floorExpandedTrade by remember { mutableStateOf(false) }
    var floorExpandedAgents by remember { mutableStateOf(true) }
    val tabs = listOf("Home", "Market", "Trade", "Agents", "Assets", "Intel", "Desk")

    Scaffold(
        containerColor = BgBlack,
        bottomBar = {
            NavigationBar(containerColor = BgBlack, tonalElevation = 0.dp) {
                tabs.forEachIndexed { index, title ->
                    val icon = when (index) {
                        0 -> Icons.Default.Home
                        1 -> Icons.AutoMirrored.Filled.ShowChart
                        2 -> Icons.Default.Bolt
                        3 -> Icons.Default.Psychology
                        4 -> Icons.Default.AccountBalanceWallet
                        5 -> Icons.Default.Insights
                        else -> Icons.Default.Groups
                    }
                    NavigationBarItem(
                        selected = selectedTab == index,
                        onClick = { selectedTab = index },
                        icon = { Icon(icon, contentDescription = title) },
                        label = { Text(title, fontSize = 11.sp) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = Color.White,
                            selectedTextColor = Color.White,
                            unselectedIconColor = TextSecondary,
                            unselectedTextColor = TextSecondary,
                            indicatorColor = Color.Transparent
                        )
                    )
                }
            }
        }
    ) { innerPadding ->
        Column(modifier = Modifier.padding(innerPadding).fillMaxSize().background(BgBlack)) {
            // Backend health, active execution route and any trading suspension, visible on every tab.
            ExecutionStatusBar(modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            // Two installs could both place orders, so a leftover copy under the old app ID is flagged on every tab.
            LegacyAppNotice(modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            if (selectedTab == 0 || selectedTab == 2 || selectedTab == 3) {
                TradingFloor(
                    expanded = when (selectedTab) { 0 -> floorExpandedHome; 2 -> floorExpandedTrade; else -> floorExpandedAgents },
                    onToggle = {
                        when (selectedTab) {
                            0 -> floorExpandedHome = !floorExpandedHome
                            2 -> floorExpandedTrade = !floorExpandedTrade
                            else -> floorExpandedAgents = !floorExpandedAgents
                        }
                    },
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                )
            }
            Box(modifier = Modifier.weight(1f).fillMaxWidth().background(BgBlack)) {
                when (selectedTab) {
                    0 -> HomeScreen(onConnectClick = { selectedTab = 4 })
                    1 -> MarketScreen(
                        onDeployToBot = { symbol, broker, _ ->
                            activeBotSymbol = symbol
                            activeBotBroker = ExchangePolicy.LABEL // trading is Bitget only, whichever venue was being viewed
                            selectedTab = 2
                        }
                    )
                    2 -> TradeScreen(
                        initialSymbol = activeBotSymbol,
                        initialBroker = activeBotBroker
                    )
                    3 -> AgentsScreen()
                    4 -> AssetsScreen(onOpenTradeTab = { selectedTab = 2 })
                    5 -> AdvancedIntelligenceScreen()
                    6 -> DeskScreen()
                }
            }
        }
    }
}
