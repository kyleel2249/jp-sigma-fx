package com.scalper.bot.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.data.ForexCfdInstrument
import com.scalper.bot.data.ForexCfdRepository
import com.scalper.bot.data.ForexCfdSnapshot
import com.scalper.bot.trading.ForexPairSelection
import com.scalper.bot.trading.ForexPairStore
import com.scalper.bot.trading.DepartmentStore
import com.scalper.bot.ui.theme.BullCyan
import com.scalper.bot.ui.theme.CardDark
import com.scalper.bot.ui.theme.SurfacePill
import com.scalper.bot.ui.theme.TextPrimary
import com.scalper.bot.ui.theme.TextSecondary
import kotlinx.coroutines.delay
import java.util.Locale

@Composable
fun BitgetForexCard() {
    var expanded by rememberSaveable { mutableStateOf(true) }
    var query by rememberSaveable { mutableStateOf("") }
    var snapshot by remember { mutableStateOf<ForexCfdSnapshot?>(null) }
    var status by remember { mutableStateOf("Connecting to Bitget CFD market data...") }
    val selection=ForexPairStore.selection
    LaunchedEffect(Unit) {
        ForexPairStore.sync()
        while(true) {
            try {
                val fresh=ForexCfdRepository.snapshot()
                snapshot=fresh
                status=if(fresh.quotes.isNotEmpty()) "Live Bitget CFD quotes • updated ${java.text.SimpleDateFormat("HH:mm:ss",Locale.getDefault()).format(java.util.Date(fresh.fetchedAt))}" else "Forex catalogue loaded; Bitget CFD quotes are unavailable."
            } catch(e:Exception) {
                status=e.message?.take(110) ?: "Bitget Forex market data unavailable."
            }
            delay(5_000)
        }
    }
    fun toggle(list:List<String>,symbol:String)=if(symbol in list) list-symbol else list+symbol
    Surface(color=CardDark,shape=RoundedCornerShape(12.dp),modifier=Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                Text("FOREX • BITGET CFD",color=Color(0xFFF0B90B),fontSize=12.sp,fontWeight=FontWeight.Bold,modifier=Modifier.weight(1f))
                TextButton(onClick={expanded=!expanded}) { Text(if(expanded) "Hide" else "Show") }
            }
            Text(status,color=if(snapshot?.quotes?.isNotEmpty()==true) BullCyan else TextSecondary,fontSize=10.sp)
            Text("Scalp: ${selection.scalping.size}/20 selected (scan cap ${DepartmentStore.config.maxScalping}) • Day: ${selection.day.size}/20 selected (scan cap ${DepartmentStore.config.maxDay}).",color=TextSecondary,fontSize=10.sp)
            if(ForexPairStore.serverStatus.isNotBlank()) Text(ForexPairStore.serverStatus,color=TextSecondary,fontSize=10.sp)
            if(!expanded) return@Column
            OutlinedTextField(value=query,onValueChange={query=it},label={Text("Search forex pair")},singleLine=true,modifier=Modifier.fillMaxWidth())
            val instruments=snapshot?.instruments.orEmpty().filter { query.isBlank() || query.trim().uppercase() in it.symbol || query.trim().uppercase() in it.category }
            if(instruments.isEmpty()) Text("No live Bitget forex instruments returned. Check CFD API permissions and account access.",color=TextSecondary,fontSize=11.sp)
            instruments.forEach { instrument ->
                ForexInstrumentRow(instrument,snapshot,selection,
                    onScalp={ForexPairStore.update(ForexPairSelection(toggle(selection.scalping,instrument.symbol),selection.day))},
                    onDay={ForexPairStore.update(ForexPairSelection(selection.scalping,toggle(selection.day,instrument.symbol)))})
            }
        }
    }
}
@Composable
private fun ForexInstrumentRow(instrument:ForexCfdInstrument,snapshot:ForexCfdSnapshot?,selection:ForexPairSelection,onScalp:()->Unit,onDay:()->Unit) {
    val quote=snapshot?.quotes?.get(instrument.symbol)?.takeIf { System.currentTimeMillis()-it.quoteTime<=15_000L }
    Column(Modifier.fillMaxWidth().padding(vertical=4.dp)) {
        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(instrument.category,color=TextPrimary,fontSize=12.sp,fontWeight=FontWeight.Bold)
                Text(if(quote!=null) "Bid ${format(quote.bid,instrument.digits)}  Ask ${format(quote.ask,instrument.digits)}" else "Waiting for quote...",color=TextSecondary,fontSize=10.sp)
            }
            Column(horizontalAlignment=Alignment.End) {
                Text(quote?.let{format(it.mid,instrument.digits)} ?: "—",color=if(quote!=null) BullCyan else TextSecondary,fontSize=12.sp,fontWeight=FontWeight.Bold)
                Text(quote?.let{"Spread ${format(it.spread,instrument.digits)}"} ?: "No quote",color=TextSecondary,fontSize=9.sp)
            }
        }
        Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
            ForexChip("Scalp",instrument.symbol in selection.scalping,onScalp)
            ForexChip("Day",instrument.symbol in selection.day,onDay)
            Text(instrument.tradeTime ?: "Market hours vary",color=TextSecondary,fontSize=9.sp,modifier=Modifier.padding(top=8.dp))
        }
    }
}
@Composable
private fun ForexChip(label:String,selected:Boolean,onClick:()->Unit) {
    Surface(color=SurfacePill,shape=RoundedCornerShape(6.dp),modifier=Modifier.clickable { onClick() }) {
        Text((if(selected) "✓ " else "")+label,color=if(selected) BullCyan else TextSecondary,fontSize=10.sp,fontWeight=FontWeight.Bold,modifier=Modifier.padding(horizontal=10.dp,vertical=7.dp))
    }
}
private fun format(value:Double,digits:Int)=String.format(Locale.US,"%.${digits.coerceIn(2,8)}f",value)
