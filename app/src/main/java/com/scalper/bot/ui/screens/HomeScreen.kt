package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.ui.theme.*

@Composable
fun HomeScreen(onConnectClick: () -> Unit = {}) {
    var hideBalance by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(BgBlack)
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Surface(
                    color = CardDark,
                    shape = RoundedCornerShape(20.dp),
                    modifier = Modifier.weight(1f).height(38.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.padding(horizontal = 12.dp)
                    ) {
                        Icon(Icons.Default.Search, contentDescription = null, tint = TextSecondary, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("XAUUSD / BTCUSDT", color = TextSecondary, fontSize = 13.sp)
                    }
                }
                Spacer(Modifier.width(12.dp))
                Surface(color = CardDark, shape = RoundedCornerShape(16.dp)) {
                    Text(
                        "MT5 • Bybit • Bitget",
                        color = BullCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)
                    )
                }
            }
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Total asset value", color = TextSecondary, fontSize = 13.sp)
                        IconButton(onClick = { hideBalance = !hideBalance }, modifier = Modifier.size(24.dp)) {
                            Icon(
                                if (hideBalance) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                                contentDescription = "Toggle Balance",
                                tint = TextSecondary,
                                modifier = Modifier.size(16.dp)
                            )
                        }
                    }
                    Row(verticalAlignment = Alignment.Bottom) {
                        Text(
                            text = if (hideBalance) "****" else "14,820.50",
                            color = TextPrimary,
                            fontSize = 28.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Spacer(Modifier.width(6.dp))
                        Text("USDT", color = TextPrimary, fontSize = 13.sp, modifier = Modifier.padding(bottom = 4.dp))
                    }
                }
                Button(
                    onClick = onConnectClick,
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = BgBlack),
                    shape = RoundedCornerShape(20.dp)
                ) {
                    Text("Connect API", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TickerCard("BTC", "Perp", "94,357.0", "+1.10%", true, Modifier.weight(1f))
                    TickerCard("US100", "Index", "21,147.4", "-0.66%", false, Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TickerCard("EURUSD", "Forex", "1.0842", "+0.27%", true, Modifier.weight(1f))
                    TickerCard("XAUUSD", "Metal", "2,656.87", "-0.10%", false, Modifier.weight(1f))
                }
            }
        }

        item {
            Text("Active Scalping Pairs", color = TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                WatchlistRow("XAUUSD", "MT5", "2,656.87", "$2,656.87", "+0.45%", true)
                WatchlistRow("BTCUSDT", "Bybit Perp", "94,357.0", "$94,357.0", "+1.10%", true)
                WatchlistRow("ETHUSDT", "Bitget Perp", "3,312.40", "$3,312.40", "-0.82%", false)
            }
        }
    }
}

@Composable
private fun TickerCard(symbol: String, tag: String, price: String, change: String, isPositive: Boolean, modifier: Modifier) {
    Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = modifier) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(symbol, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                Spacer(Modifier.width(6.dp))
                Text(tag, color = TextSecondary, fontSize = 12.sp)
            }
            Spacer(Modifier.height(10.dp))
            Row(verticalAlignment = Alignment.Bottom) {
                Text(price, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.width(6.dp))
                Text(
                    change,
                    color = if (isPositive) BullCyan else BearRed,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
private fun WatchlistRow(pair: String, badge: String, price: String, subPrice: String, change: String, isPositive: Boolean) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(pair, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Spacer(Modifier.width(6.dp))
                Surface(color = SurfacePill, shape = RoundedCornerShape(4.dp)) {
                    Text(badge, color = TextSecondary, fontSize = 10.sp, modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp))
                }
            }
            Text("Vol 233.01K", color = TextSecondary, fontSize = 12.sp)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(horizontalAlignment = Alignment.End) {
                Text(price, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                Text(subPrice, color = TextSecondary, fontSize = 11.sp)
            }
            Spacer(Modifier.width(12.dp))
            Surface(
                color = if (isPositive) BullCyan else BearRed,
                shape = RoundedCornerShape(6.dp),
                modifier = Modifier.width(72.dp).height(32.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(change, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
    }
}
