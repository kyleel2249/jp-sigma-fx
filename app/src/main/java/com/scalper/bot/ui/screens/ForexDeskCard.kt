package com.scalper.bot.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.AppGraph
import com.scalper.bot.trading.CurrencyStrength
import com.scalper.bot.trading.ExchangePolicy
import com.scalper.bot.trading.FxMarketHours
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.CancellationException
import java.util.Locale

/** FX market status and currency strength. It informs only; it never places an order. */
@Composable
fun ForexDeskCard() {
    // Selected pairs only: perpetuals from Pairs to trade plus the selected Forex CFDs. No fixed list.
    val deskPairs = (com.scalper.bot.trading.PairStore.selection.all + com.scalper.bot.trading.ForexPairStore.selection.all).distinct()
    val pair: String? = deskPairs.firstOrNull()
    var strength by remember { mutableStateOf<List<Pair<String, Double>>>(emptyList()) }
    var strengthNote by remember { mutableStateOf("Loading currency strength...") }

    LaunchedEffect(pair) {
        if (pair == null) {
            strength = emptyList()
            strengthNote = "No pair is selected, so nothing is analysed. Select a pair to use the desk."
            return@LaunchedEffect
        }
        try {
            strength = CurrencyStrength.ranked(AppGraph.hub.marketContext(pair, ExchangePolicy.LABEL).correlatedMarkets)
            strengthNote = if (strength.isEmpty()) "Currency strength needs the backend and its Twelve Data key." else "Daily moves of the major pairs."
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            strengthNote = "Market data unavailable: ${e.message ?: e.javaClass.simpleName}"
        }
    }

    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("FOREX DESK", color = BullCyan, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Text(FxMarketHours.refusal(System.currentTimeMillis()) ?: "FX market open.", color = TextSecondary, fontSize = 10.sp)

            Text("Currency strength", color = TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            strength.forEach { (currency, value) ->
                Text("$currency  ${"%+.2f%%".format(Locale.US, value)}", color = TextPrimary, fontSize = 11.sp)
            }
            Text(strengthNote, color = TextSecondary, fontSize = 10.sp)
        }
    }
}
