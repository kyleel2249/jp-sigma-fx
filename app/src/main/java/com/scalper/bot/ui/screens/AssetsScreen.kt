package com.scalper.bot.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.scalper.bot.AppGraph
import com.scalper.bot.data.AppUpdateManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.scalper.bot.ui.theme.*

private data class AssetHolding(
    val symbol: String,
    val name: String,
    val venueTag: String,
    val balance: Double,
    val usdValue: Double,
    val pnlPct: String,
    val isPositive: Boolean
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AssetsScreen(
    onOpenTradeTab: () -> Unit = {}
) {
    val subTabs = listOf("Overview", "Spot", "Futures", "Onchain", "Earn")
    var selectedSubTab by remember { mutableStateOf("Overview") }
    var showUpgradeBanner by remember { mutableStateOf(true) }
    var hideBalances by remember { mutableStateOf(true) }
    var expandBreakdown by remember { mutableStateOf(false) }
    var activeSection by remember { mutableStateOf("Assets") }
    var showApiSheet by remember { mutableStateOf(false) }
    var activeModalAction by remember { mutableStateOf<String?>(null) }
    var amountInput by remember { mutableStateOf("10.00") }
    var updateStatus by remember { mutableStateOf<String?>(null) }
    var updateInProgress by remember { mutableStateOf(false) }
    val appContext = LocalContext.current
    val updateScope = rememberCoroutineScope()

    val holdings = remember {
        mutableStateListOf(
            AssetHolding("USDT", "Tether • Bybit & Bitget", "Perps/Spot", 9670.50, 9670.50, "+1.84%", true),
            AssetHolding("USD", "MT5 Margin Account", "MT5 CFD", 5150.00, 5150.00, "+0.62%", true),
            AssetHolding("BTC", "Bitcoin • Bybit", "Perp/Spot", 0.025, 2358.92, "+2.15%", true),
            AssetHolding("XAU", "Gold Bullion • MT5", "Metal", 1.20, 3188.24, "-0.10%", false)
        )
    }

    val totalUsd = remember(holdings.size) { holdings.sumOf { it.usdValue } }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(BgBlack)
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    items(subTabs) { tab ->
                        val active = selectedSubTab == tab
                        Text(
                            text = tab,
                            color = if (active) TextPrimary else TextSecondary,
                            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                            fontSize = 15.sp,
                            modifier = Modifier.clickable { selectedSubTab = tab }
                        )
                    }
                }

                IconButton(onClick = { showApiSheet = true }, modifier = Modifier.size(32.dp)) {
                    Icon(Icons.Default.Key, contentDescription = "API Vault", tint = BullCyan, modifier = Modifier.size(18.dp))
                }
            }
        }

        if (showUpgradeBanner) {
            item {
                Surface(
                    color = CardDark,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.weight(1f)
                        ) {
                            Icon(
                                Icons.Outlined.Info,
                                contentDescription = null,
                                tint = TextPrimary,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = "Sync Bitget, Bybit & MT5 balances for one-click scalping from $1.",
                                color = TextPrimary,
                                fontSize = 12.sp,
                                lineHeight = 16.sp
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        Icon(
                            Icons.Default.Close,
                            contentDescription = "Dismiss",
                            tint = TextSecondary,
                            modifier = Modifier
                                .size(16.dp)
                                .clickable { showUpgradeBanner = false }
                        )
                    }
                }
            }
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Total balance", color = TextSecondary, fontSize = 13.sp)
                        Spacer(Modifier.width(6.dp))
                        Icon(
                            imageVector = if (hideBalances) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                            contentDescription = "Toggle Balance Visibility",
                            tint = TextSecondary,
                            modifier = Modifier
                                .size(16.dp)
                                .clickable { hideBalances = !hideBalances }
                        )
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon(
                            Icons.Default.Analytics,
                            contentDescription = "PnL Analytics",
                            tint = TextPrimary,
                            modifier = Modifier.size(18.dp).clickable { expandBreakdown = !expandBreakdown }
                        )
                        Icon(
                            Icons.Default.History,
                            contentDescription = "Execution History",
                            tint = TextPrimary,
                            modifier = Modifier.size(18.dp).clickable { showApiSheet = true }
                        )
                    }
                }

                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        text = if (hideBalances) "****" else String.format("%,.2f", totalUsd),
                        color = TextPrimary,
                        fontSize = 30.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = "USDT ▾",
                        color = TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(bottom = 5.dp)
                    )
                }

                Text(
                    text = if (hideBalances) "****" else "≈ $${String.format("%,.2f", totalUsd)} USD (Bitget • Bybit • MT5)",
                    color = TextSecondary,
                    fontSize = 12.sp
                )

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { expandBreakdown = !expandBreakdown }
                        .padding(vertical = 2.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = if (expandBreakdown) Icons.Default.KeyboardArrowUp else Icons.Default.KeyboardArrowDown,
                        contentDescription = "Expand Breakdown",
                        tint = TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                }

                if (expandBreakdown) {
                    Surface(color = CardDark, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            VenueRow("Bitget Futures & Spot", if (hideBalances) "****" else "4,820.50 USDT", true)
                            VenueRow("Bybit Unified Trading", if (hideBalances) "****" else "7,208.16 USDT", true)
                            VenueRow("MT5 Broker Terminal", if (hideBalances) "****" else "8,338.24 USD", true)
                        }
                    }
                }
            }
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Button(
                    onClick = { activeModalAction = "Add funds" },
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = BgBlack),
                    shape = RoundedCornerShape(22.dp),
                    modifier = Modifier.weight(1f).height(42.dp)
                ) {
                    Text("Add funds", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }

                Button(
                    onClick = { activeModalAction = "Withdraw" },
                    colors = ButtonDefaults.buttonColors(containerColor = SurfacePill, contentColor = TextPrimary),
                    shape = RoundedCornerShape(22.dp),
                    modifier = Modifier.weight(1f).height(42.dp)
                ) {
                    Text("Withdraw", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                }

                Button(
                    onClick = { activeModalAction = "Transfer" },
                    colors = ButtonDefaults.buttonColors(containerColor = SurfacePill, contentColor = TextPrimary),
                    shape = RoundedCornerShape(22.dp),
                    modifier = Modifier.weight(1f).height(42.dp)
                ) {
                    Text("Transfer", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                }
            }
        }

        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) {
                    listOf("Assets", "Accounts").forEach { tab ->
                        val active = activeSection == tab
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.clickable { activeSection = tab }
                        ) {
                            Text(
                                text = tab,
                                color = if (active) TextPrimary else TextSecondary,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                                fontSize = 16.sp
                            )
                            Spacer(Modifier.height(4.dp))
                            Box(
                                Modifier
                                    .width(20.dp)
                                    .height(3.dp)
                                    .background(if (active) TextPrimary else Color.Transparent, RoundedCornerShape(2.dp))
                            )
                        }
                    }
                }

                Icon(
                    Icons.Outlined.Info,
                    contentDescription = "Account Info",
                    tint = TextSecondary,
                    modifier = Modifier.size(16.dp).clickable { showApiSheet = true }
                )
            }
        }

        if (activeSection == "Assets") {
            items(holdings) { asset ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onOpenTradeTab() }
                        .padding(vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(34.dp)
                                .background(SurfacePill, CircleShape),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = asset.symbol.take(1),
                                color = BullCyan,
                                fontWeight = FontWeight.Bold,
                                fontSize = 14.sp
                            )
                        }
                        Spacer(Modifier.width(10.dp))
                        Column {
                            Text(asset.symbol, color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                            Text(asset.name, color = TextSecondary, fontSize = 12.sp)
                        }
                    }

                    Column(horizontalAlignment = Alignment.End) {
                        Text(
                            text = if (hideBalances) "****" else String.format("%.4f", asset.balance),
                            color = TextPrimary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 15.sp
                        )
                        Text(
                            text = if (hideBalances) "****" else "${asset.pnlPct} (${asset.venueTag})",
                            color = if (hideBalances) TextSecondary else if (asset.isPositive) BullCyan else BearRed,
                            fontSize = 11.sp
                        )
                    }
                }
            }
        } else {
            item {
                Surface(color = CardDark, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        VenueRow("Bitget Futures", if (hideBalances) "****" else "4,820.50 USDT", true)
                        VenueRow("Bybit Unified", if (hideBalances) "****" else "7,208.16 USDT", true)
                        VenueRow("MT5 Terminal", if (hideBalances) "****" else "8,338.24 USD", true)
                    }
                }
            }
        }

        item {
            Text(
                text = "Your asset safety, our responsibility",
                color = TextPrimary,
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                modifier = Modifier.padding(top = 6.dp)
            )
        }

        item {
            Surface(color = CardDark, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "Encrypted Local Key Vault & Capital Guard protects your bot keys and risk limits.",
                            color = TextPrimary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium
                        )
                        Text(
                            text = "Configure API Keys",
                            color = BullCyan,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable { showApiSheet = true }
                        )
                    }
                    Spacer(Modifier.width(12.dp))
                    Icon(Icons.Default.Security, contentDescription = null, tint = SurfacePill, modifier = Modifier.size(42.dp))
                }
            }
        }

        item {
            Surface(color = CardDark, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.padding(14.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "Proof of Reserves & Venue Sync",
                            color = TextPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold
                        )
                        Text(
                            text = "Verify exchange API permissions (Trade + Read, no withdrawal required).",
                            color = TextSecondary,
                            fontSize = 12.sp,
                            modifier = Modifier.clickable { showApiSheet = true }
                        )
                    }
                    Spacer(Modifier.width(12.dp))
                    Icon(Icons.Default.AccountBalance, contentDescription = null, tint = SurfacePill, modifier = Modifier.size(38.dp))
                }
            }
        }

        item {
            Surface(color = CardDark, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.SystemUpdate, contentDescription = null, tint = BullCyan)
                        Spacer(Modifier.width(8.dp))
                        Text("App updates", color = TextPrimary, fontWeight = FontWeight.SemiBold)
                    }
                    Text(
                        "Check GitHub for the latest signed JP SIGMA FX release, verify its SHA-256 digest, then open Android's installer.",
                        color = TextSecondary,
                        fontSize = 12.sp
                    )
                    Button(
                        enabled = !updateInProgress,
                        onClick = {
                            if (!AppUpdateManager.requestInstallPermission(appContext)) {
                                updateStatus = "Allow Scalper Bot to install unknown apps in Android settings, return here, then tap Update App again."
                            } else {
                                updateScope.launch {
                                    updateInProgress = true
                                    updateStatus = "Checking for the latest release…"
                                    try {
                                        val apk = withContext(Dispatchers.IO) { AppUpdateManager.downloadLatest(appContext) }
                                        updateStatus = "Update downloaded and integrity-checked. Opening Android installer…"
                                        AppUpdateManager.install(appContext, apk)
                                    } catch (e: Exception) {
                                        updateStatus = e.message ?: "Update failed. Please try again later."
                                    } finally {
                                        updateInProgress = false
                                    }
                                }
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = BullCyan, contentColor = BgBlack),
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        if (updateInProgress) {
                            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = BgBlack)
                            Spacer(Modifier.width(8.dp))
                        }
                        Text(if (updateInProgress) "Checking…" else "Update App", fontWeight = FontWeight.Bold)
                    }
                    updateStatus?.let { Text(it, color = TextSecondary, fontSize = 11.sp) }
                }
            }
        }

        item { Spacer(Modifier.height(16.dp)) }
    }

    if (activeModalAction != null) {
        AlertDialog(
            onDismissRequest = { activeModalAction = null },
            containerColor = CardDark,
            title = { Text(activeModalAction!!, color = TextPrimary, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Allocate or transfer capital (minimum $1.00 for bot scalping):", color = TextSecondary, fontSize = 12.sp)
                    OutlinedTextField(
                        value = amountInput,
                        onValueChange = { amountInput = it },
                        label = { Text("Amount (USDT / USD)", color = TextSecondary, fontSize = 11.sp) },
                        singleLine = true,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = BgBlack,
                            unfocusedContainerColor = BgBlack,
                            focusedBorderColor = BullCyan,
                            unfocusedBorderColor = SurfacePill,
                            focusedTextColor = TextPrimary,
                            unfocusedTextColor = TextPrimary
                        )
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val amt = (amountInput.toDoubleOrNull() ?: 0.0).coerceAtLeast(1.0)
                        val existing = holdings.first()
                        holdings[0] = existing.copy(
                            balance = existing.balance + if (activeModalAction == "Withdraw") -amt else amt,
                            usdValue = (existing.usdValue + if (activeModalAction == "Withdraw") -amt else amt).coerceAtLeast(1.0)
                        )
                        activeModalAction = null
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = BullCyan, contentColor = BgBlack)
                ) {
                    Text("Confirm", fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { activeModalAction = null }) {
                    Text("Cancel", color = TextSecondary)
                }
            }
        )
    }

    if (showApiSheet) {
        var selectedVenue by remember { mutableStateOf("Bitget") }
        var keyText by remember { mutableStateOf("") }
        var secretText by remember { mutableStateOf("") }
        var extraText by remember { mutableStateOf("") }
        var savedNotice by remember { mutableStateOf<String?>(null) }

        ModalBottomSheet(
            onDismissRequest = { showApiSheet = false },
            containerColor = CardDark
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Text("Exchange & MT5 API Vault", color = TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("Bitget", "Bybit", "MT5").forEach { venue ->
                        val sel = selectedVenue == venue
                        Surface(
                            color = if (sel) BullCyan else SurfacePill,
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.clickable {
                                selectedVenue = venue
                                savedNotice = null
                            }
                        ) {
                            Text(
                                text = venue,
                                color = if (sel) BgBlack else TextPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                            )
                        }
                    }
                }

                VaultField(
                    value = keyText,
                    onValueChange = { keyText = it },
                    label = if (selectedVenue == "MT5") "MT5 Login ID" else "$selectedVenue API Key",
                    hidden = false
                )
                VaultField(
                    value = secretText,
                    onValueChange = { secretText = it },
                    label = if (selectedVenue == "MT5") "MT5 Password / Token" else "$selectedVenue API Secret",
                    hidden = true
                )
                if (selectedVenue != "Bybit") {
                    VaultField(
                        value = extraText,
                        onValueChange = { extraText = it },
                        label = if (selectedVenue == "Bitget") "Bitget Passphrase" else "MT5 Bridge Endpoint (ws://...)",
                        hidden = selectedVenue == "Bitget"
                    )
                }

                Button(
                    onClick = {
                        val store = AppGraph.secureStore
                        val ok = store?.save(selectedVenue, keyText, secretText, extraText) ?: false
                        savedNotice = when {
                            ok -> "$selectedVenue credentials saved and verified in Android Keystore (${store?.maskedKey(selectedVenue)})."
                            store == null -> "Secure vault is not initialized. Close and reopen the app, then try again."
                            else -> store.lastError ?: "Credentials could not be saved. Please check the required fields and try again."
                        }
                        if (ok) { keyText = ""; secretText = ""; extraText = "" }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = BgBlack),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth().height(42.dp)
                ) {
                    Text("Save Credentials", fontWeight = FontWeight.Bold)
                }

                val store = AppGraph.secureStore
                if (store?.has(selectedVenue) == true) {
                    Text(
                        "Saved on this device: ${store.maskedKey(selectedVenue)}",
                        color = BullCyan,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }
                savedNotice?.let {
                    Text(
                        it,
                        color = if (it.contains("saved and verified")) BullCyan else BearRed,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold
                    )
                }

                Spacer(Modifier.height(24.dp))
            }
        }
    }
}

@Composable
private fun VenueRow(title: String, value: String, connected: Boolean) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(if (connected) BullCyan else BearRed, CircleShape))
            Spacer(Modifier.width(8.dp))
            Text(title, color = TextSecondary, fontSize = 13.sp)
        }
        Text(value, color = TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
    }
}

@Composable
private fun VaultField(value: String, onValueChange: (String) -> Unit, label: String, hidden: Boolean) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label, color = TextSecondary, fontSize = 11.sp) },
        singleLine = true,
        visualTransformation = if (hidden) PasswordVisualTransformation() else VisualTransformation.None,
        shape = RoundedCornerShape(10.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedContainerColor = BgBlack,
            unfocusedContainerColor = BgBlack,
            focusedBorderColor = BullCyan,
            unfocusedBorderColor = SurfacePill,
            focusedTextColor = TextPrimary,
            unfocusedTextColor = TextPrimary
        ),
        modifier = Modifier.fillMaxWidth()
    )
}
