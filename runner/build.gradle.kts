plugins {
    id("org.jetbrains.kotlin.jvm")
    application
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>().configureEach {
    kotlinOptions.jvmTarget = "17"
}

// The runner compiles the app's own pure strategy sources, so server signals cannot drift from the app's.
sourceSets {
    main {
        kotlin.srcDir("../app/src/main/java")
        kotlin.include(
            "com/scalper/bot/runner/**",
            "com/scalper/bot/engine/AgentSquadModels.kt",
            "com/scalper/bot/trading/AgentVoting.kt",
            "com/scalper/bot/engine/AlphaAgentEngine.kt",
            "com/scalper/bot/desk/intel/Auction.kt",
            "com/scalper/bot/trading/AuctionMarketStrategyEngine.kt",
            "com/scalper/bot/trading/BacktestEvidence.kt",
            "com/scalper/bot/trading/BreakRetestStrategy.kt",
            "com/scalper/bot/desk/intel/Context.kt",
            "com/scalper/bot/trading/DepartmentSignals.kt",
            "com/scalper/bot/trading/EntryPolicy.kt",
            "com/scalper/bot/trading/ForexEntryFilters.kt",
            "com/scalper/bot/trading/ForexMultiTimeframeBreakRetest.kt",
            "com/scalper/bot/trading/ForexM15Quality.kt",
            "com/scalper/bot/trading/ForexScalpStrategy.kt",
            "com/scalper/bot/trading/FxBreakoutRetest.kt",
            "com/scalper/bot/trading/IctFibonacciConfluence.kt",
            "com/scalper/bot/trading/MtfSetup.kt",
            "com/scalper/bot/trading/ForexDayTradingCouncil.kt",
            "com/scalper/bot/trading/DayCouncil.kt",
            "com/scalper/bot/trading/DayCouncilMinutes.kt",
            "com/scalper/bot/trading/ContextAgentVotes.kt",
            "com/scalper/bot/trading/CurrencyStrength.kt",
            "com/scalper/bot/trading/Evidence.kt",
            "com/scalper/bot/trading/StrategyValidation.kt",
            "com/scalper/bot/trading/StrategyGovernance.kt",
            "com/scalper/bot/trading/Departments.kt",
            "com/scalper/bot/trading/TradingUniverse.kt",
            "com/scalper/bot/trading/DeptBacktester.kt",
            "com/scalper/bot/desk/intel/Depth.kt",
            "com/scalper/bot/strategy/Indicators.kt",
            "com/scalper/bot/desk/Institutional.kt",
            "com/scalper/bot/trading/InstitutionalCandleIntelligence.kt",
            "com/scalper/bot/trading/IntelligentTrailingStop.kt",
            "com/scalper/bot/desk/intel/Liquidity.kt",
            "com/scalper/bot/engine/LiveCandleAnalyzer.kt",
            "com/scalper/bot/desk/intel/OrderFlow.kt",
            "com/scalper/bot/trading/PersonaStrategies.kt",
            "com/scalper/bot/trading/ProfitLockExit.kt",
            "com/scalper/bot/desk/Regime.kt",
            "com/scalper/bot/trading/RiskTools.kt",
            "com/scalper/bot/trading/Scorecard.kt",
            "com/scalper/bot/strategy/Series.kt",
            "com/scalper/bot/trading/MagicLinesStrategy.kt",
            "com/scalper/bot/trading/SessionCycleStrategy.kt",
            "com/scalper/bot/trading/SessionOrderFlowIntelligence.kt",
            "com/scalper/bot/trading/SessionSchedule.kt",
            "com/scalper/bot/trading/FxTools.kt",
            "com/scalper/bot/desk/Signals.kt",
            "com/scalper/bot/engine/SpecializedBotEngine.kt",
            "com/scalper/bot/engine/SpecializedBots.kt",
            "com/scalper/bot/trading/StrategyIndicatorLibrary.kt",
            "com/scalper/bot/trading/TrendAnalysisEngine.kt",
            "com/scalper/bot/trading/TakeProfitLadder.kt",
            "com/scalper/bot/engine/StrategyModels.kt",
            "com/scalper/bot/desk/intel/Structure.kt",
            "com/scalper/bot/trading/TradeTape.kt",
            "com/scalper/bot/trading/OrderFlowData.kt",
            "com/scalper/bot/trading/OrderFlowHub.kt",
            "com/scalper/bot/trading/InstitutionalFootprintEngine.kt",
            "com/scalper/bot/trading/OrderFlowSniper.kt",
            "com/scalper/bot/data/ForexMarketUniverse.kt",
            "com/scalper/bot/data/Instrument.kt",
            "com/scalper/bot/data/MarketParsers.kt",
            "com/scalper/bot/data/DirectMarketData.kt",
        )
    }
}

dependencies {
    implementation("org.json:json:20240303")
}

application {
    mainClass.set("com.scalper.bot.runner.DeptRunnerKt")
}
