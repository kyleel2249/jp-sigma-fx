"""In-memory stand-in for the MetaTrader5 module, used only by the tests."""
from types import SimpleNamespace as NS

NOW = 1_800_000_000.0
OFFSET = 7200


class Clock:
    def __init__(self):
        self.t = NOW

    def __call__(self):
        return self.t

    def sleep(self, seconds):
        self.t += seconds


class FakeMT5:
    ACCOUNT_TRADE_MODE_DEMO, ACCOUNT_TRADE_MODE_REAL = 0, 2
    ACCOUNT_MARGIN_MODE_RETAIL_HEDGING = 2
    TIMEFRAME_M1, TIMEFRAME_M5, TIMEFRAME_M15, TIMEFRAME_H1, TIMEFRAME_H4 = 1, 5, 15, 16385, 16388
    ORDER_TYPE_BUY, ORDER_TYPE_SELL = 0, 1
    POSITION_TYPE_BUY, POSITION_TYPE_SELL = 0, 1
    ORDER_FILLING_FOK, ORDER_FILLING_IOC, ORDER_FILLING_RETURN = 0, 1, 2
    ORDER_TIME_GTC = 0
    TRADE_ACTION_DEAL, TRADE_ACTION_SLTP = 1, 6
    DEAL_TYPE_BUY, DEAL_TYPE_SELL, DEAL_TYPE_BALANCE = 0, 1, 2
    DEAL_ENTRY_IN, DEAL_ENTRY_OUT = 0, 1

    def __init__(self, clock, trade_mode=0):
        self.clock = clock
        self.sent, self.positions, self.deals = [], [], []
        self.terminal = NS(connected=True, trade_allowed=True)
        self.account = NS(login=123456, server="Broker-Demo", company="Broker", currency="USD",
                          trade_mode=trade_mode, balance=10_000.0, equity=10_000.0, profit=0.0, margin=0.0,
                          margin_free=10_000.0, leverage=100, trade_allowed=True, trade_expert=True,
                          margin_mode=2)
        self.info = NS(name="EURUSD", description="Euro vs US Dollar", visible=True, digits=5, point=0.00001,
                       trade_tick_size=0.00001, trade_tick_value=1.0, trade_stops_level=10, volume_min=0.01,
                       volume_step=0.01, volume_max=100.0, filling_mode=1)
        self.bid, self.ask = 1.10000, 1.10010
        self.ticking, self.tick_lag = True, 0.0
        self.send_result = "done"
        self.drop_stop = False

    def initialize(self, *a, **k):
        return True

    def shutdown(self):
        pass

    def last_error(self):
        return (-1, "fake")

    def terminal_info(self):
        return self.terminal

    def account_info(self):
        return self.account

    def symbol_select(self, name, enable):
        return name == "EURUSD"

    def symbol_info(self, name):
        return self.info if name == "EURUSD" else None

    def symbols_get(self):
        return (self.info,)

    def symbol_info_tick(self, name):
        if self.ticking:
            self.clock.t += 0.001
            at = self.clock.t
        else:
            at = NOW - self.tick_lag
        return NS(bid=self.bid, ask=self.ask, time=int(at + OFFSET), time_msc=int((at + OFFSET) * 1000))

    def copy_rates_from_pos(self, symbol, timeframe, start, count):
        base = int((NOW + OFFSET) // 60 * 60)
        return [{"time": base - 60 * (count - 1 - i), "open": 1.1, "high": 1.101, "low": 1.099,
                 "close": 1.1005, "tick_volume": 10} for i in range(count)]

    def order_calc_profit(self, order_type, symbol, volume, open_price, close_price):
        sign = 1 if order_type == self.ORDER_TYPE_BUY else -1
        return sign * (close_price - open_price) * 100_000 * volume

    def order_calc_margin(self, order_type, symbol, volume, price):
        return price * 1000 * volume

    def order_check(self, request):
        return NS(retcode=0, comment="Done")

    def order_send(self, request):
        self.sent.append(dict(request))
        if self.send_result == "none":
            return None
        if self.send_result == "reject":
            return NS(retcode=10019, comment="No money", order=0, deal=0, price=0.0, volume=0.0)
        if request["action"] == self.TRADE_ACTION_SLTP:
            p = self.positions_get(ticket=request["position"])[0]
            p.sl, p.tp = request["sl"], request["tp"]
        elif "position" in request:
            self.positions = [p for p in self.positions if p.ticket != request["position"]]
        else:
            self.open_position(request)
        return NS(retcode=10009, comment="Done", order=len(self.sent), deal=len(self.sent),
                  price=request.get("price", 0.0), volume=request.get("volume", 0.0))

    def open_position(self, r):
        self.positions.append(NS(
            ticket=1000 + len(self.sent), symbol=r["symbol"], type=r["type"], volume=r["volume"],
            price_open=r["price"], price_current=r["price"], sl=0.0 if self.drop_stop else r["sl"],
            tp=r["tp"], profit=0.0, time=int(NOW + OFFSET), magic=r["magic"], comment=r["comment"]))

    def positions_get(self, symbol=None, ticket=None):
        return tuple(p for p in self.positions
                     if (symbol is None or p.symbol == symbol) and (ticket is None or p.ticket == ticket))

    def history_deals_get(self, start, end):
        return tuple(self.deals)
