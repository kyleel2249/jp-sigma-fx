package com.scalper.bot

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.ui.screens.AgentsScreen
import com.scalper.bot.ui.screens.AssetsScreen
import com.scalper.bot.ui.screens.HomeScreen
import com.scalper.bot.ui.screens.MarketScreen
import com.scalper.bot.ui.screens.TradeScreen
import com.scalper.bot.ui.theme.*

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AppGraph.init(applicationContext)
        setContent {
            ScalperBotTheme {
                MainAppScaffold()
            }
        }
    }
}

@Composable
fun MainAppScaffold() {
    var selectedTab by remember { mutableIntStateOf(0) }
    var activeBotSymbol by remember { mutableStateOf("BTCUSDT") }
    var activeBotBroker by remember { mutableStateOf("Bybit") }
    val tabs = listOf("Home", "Market", "Trade", "Agents", "Assets")

    Scaffold(
        containerColor = BgBlack,
        bottomBar = {
            NavigationBar(containerColor = BgBlack, tonalElevation = 0.dp) {
                tabs.forEachIndexed { index, title ->
                    val icon = when (index) {
                        0 -> Icons.Default.Home
                        1 -> Icons.Default.ShowChart
                        2 -> Icons.Default.Bolt
                        3 -> Icons.Default.Psychology
                        else -> Icons.Default.AccountBalanceWallet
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
        Box(modifier = Modifier.padding(innerPadding).fillMaxSize().background(BgBlack)) {
            when (selectedTab) {
                0 -> HomeScreen(onConnectClick = { selectedTab = 4 })
                1 -> MarketScreen(
                    onDeployToBot = { symbol, broker, _ ->
                        activeBotSymbol = symbol
                        activeBotBroker = broker
                        selectedTab = 2
                    }
                )
                2 -> TradeScreen(
                    initialSymbol = activeBotSymbol,
                    initialBroker = activeBotBroker
                )
                3 -> AgentsScreen()
                4 -> AssetsScreen(onOpenTradeTab = { selectedTab = 2 })
            }
        }
    }
}
